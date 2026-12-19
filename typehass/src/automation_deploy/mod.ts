/**
 * Automation deploy: everything between the Automation repository and the
 * Automation project on Home Assistant.
 *
 * Construct it with `createAutomationDeploy(config, ha)`, then `start()` the
 * polling loop or call `deployNow()`. Home Assistant is reached only through
 * the `HomeAssistantPort` you pass in.
 *
 * This file is the module's public interface. It wires the parts together
 * and owns when work runs: one task at a time, on the polling timer, on
 * deploy requests and on type regenerations. The layout:
 *
 * - `types.ts`: the public types, re-exported here.
 * - `deploy.ts`, `publish.ts`, `seed.ts`: the module's three tasks.
 * - `git/`: the Add-on's copy of the Automation repository, signature rules,
 *   keys, the Add-on's own commits and the record of the last deploy.
 * - `project/`: staging a commit and writing the Automation project.
 * - `reporting/`: the deploy sensor, notifications and their texts.
 * - `system/`: running subprocesses and small filesystem helpers.
 * - `daemon.ts`, `home_assistant.ts`: the Add-on's wiring and its adapter
 *   for the Home Assistant port; not used by this file.
 */
import { errorMessage } from "../addon.ts";
import { createLogger } from "../lib/ha_logger.ts";
import { createAddonCommitter } from "./git/addon_commits.ts";
import { createDeployer, type Trigger } from "./deploy.ts";
import { openDeployedCommitRecord } from "./git/deployed_commit.ts";
import {
  ADDON_TRANSPORT_KEY,
  classicalKeysIn,
  CREATE_POST_QUANTUM_KEY,
  ensureKeys,
  keyOf,
  readPublicKey,
  signersFilesIn,
  writeSignersFiles,
} from "./git/keys.ts";
import { classicalSignersMessage, notConfiguredMessage } from "./reporting/messages.ts";
import { publishManagedPaths } from "./publish.ts";
import { createReporter } from "./reporting/reporter.ts";
import { openRepository } from "./git/repository.ts";
import { createVerifier } from "./git/signatures.ts";
import type {
  AutomationDeploy,
  AutomationDeployConfig,
  DeployRequest,
  HomeAssistantPort,
  LoadResult,
} from "./types.ts";

export { ADDON_SIGNING_KEY, ADDON_TRANSPORT_KEY, type AddonKey } from "./git/keys.ts";
export type {
  AutomationDeploy,
  AutomationDeployConfig,
  DeployNotification,
  DeployRequest,
  DeployState,
  DeployStateUpdate,
  HomeAssistantPort,
  LoadResult,
} from "./types.ts";

export function createAutomationDeploy(
  config: AutomationDeployConfig,
  ha: HomeAssistantPort,
): AutomationDeploy {
  const logger = config.logger ?? createLogger("automation-deploy");
  const repositoryUrl = config.repositoryUrl?.trim() || undefined;
  // A Classical key in the list is a configuration error (ADR 0002).
  const classicalKeys = classicalKeysIn(config.allowedSigners);
  const configured = repositoryUrl !== undefined &&
    classicalKeys.length === 0 &&
    config.allowedSigners.some((key) => keyOf(key) !== undefined);

  const repository = openRepository({
    dataDir: config.dataDir,
    branch: config.branch,
  });
  const signersFiles = signersFilesIn(config.dataDir);
  const deployedCommit = openDeployedCommitRecord(repository, config.dataDir);
  const reporter = createReporter(ha);
  const committer = createAddonCommitter({
    repository,
    dataDir: config.dataDir,
    logger,
  });
  const sources = {
    sdkSourceDir: config.sdkSourceDir,
    generatedTypesFile: config.generatedTypesFile,
  };
  const deployer = repositoryUrl === undefined ? undefined : createDeployer({
    url: repositoryUrl,
    branch: config.branch,
    projectDir: config.projectDir,
    dataDir: config.dataDir,
    denoDir: config.denoDir,
    sources,
    repository,
    verifier: createVerifier(repository, signersFiles),
    committer,
    deployedCommit,
    reporter,
    ha,
    logger,
  });

  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> = Promise.resolve();
  let subscribed = false;

  /** Make sure the keys, the local repository and the signers files exist. */
  async function prepare(): Promise<void> {
    await Deno.mkdir(config.dataDir, { recursive: true });
    await ensureKeys(config.dataDir, logger);
    await repository.init();
    await writeSignersFiles(signersFiles, config.allowedSigners, config.dataDir);
  }

  async function reportNotConfigured(): Promise<void> {
    await prepare();
    const transportKey = await readPublicKey(config.dataDir, ADDON_TRANSPORT_KEY);
    if (classicalKeys.length > 0) {
      const mustBePostQuantum = "Allowed signers must be post-quantum";
      const keys = classicalKeys.join(", ");
      logger.error(
        `${mustBePostQuantum}; no automations run. Replace these Classical keys under allowed_signers with a key made by \`${CREATE_POST_QUANTUM_KEY}\`: ${keys}`,
      );
      return await reporter.report(
        { state: "not_configured", detail: `${mustBePostQuantum}; these are not: ${keys}.` },
        classicalSignersMessage({ keys: classicalKeys, transportKey }),
      );
    }
    const missing = repositoryUrl === undefined
      ? "No Automation repository is configured"
      : "No allowed signers are listed";
    logger.warn(
      `${missing}; no automations run. List a post-quantum signing key (ssh-mldsa44-ed25519, made by \`${CREATE_POST_QUANTUM_KEY}\`) under allowed_signers, and add this public key to the Automation repository as a deploy key with write access: ${transportKey}`,
    );
    await reporter.report(
      { state: "not_configured", detail: `${missing}.` },
      notConfiguredMessage(missing, transportKey),
    );
  }

  async function fetchAndDeploy(
    request: DeployRequest,
    trigger: Trigger,
  ): Promise<void> {
    if (!configured || deployer === undefined) {
      return await reportNotConfigured();
    }
    await prepare();
    await deployer.fetchAndDeploy(request, trigger);
  }

  async function publishIfConfigured(): Promise<void> {
    if (!configured || repositoryUrl === undefined) return;
    await prepare();
    await publishManagedPaths({
      url: repositoryUrl,
      branch: config.branch,
      dataDir: config.dataDir,
      sources,
      committer,
      logger,
    });
  }

  /** Run `task` after every queued one, so git work never overlaps. */
  function enqueue(task: () => Promise<void>): Promise<void> {
    const next = running.then(task);
    running = next.catch(() => {});
    return next;
  }

  /** Run one fetch-and-deploy, never two at once. */
  function deployNow(request: DeployRequest = {}): Promise<void> {
    return enqueue(() => fetchAndDeploy(request, "request"));
  }

  /** Log a failed background deploy; nothing else would see it. */
  function logFailure(deploy: Promise<void>): Promise<void> {
    return deploy.catch((error) => logger.error("Automation deploy failed", errorMessage(error)));
  }

  function poll(): Promise<void> {
    return logFailure(enqueue(() => fetchAndDeploy({}, "poll")));
  }

  function publish(): Promise<void> {
    return enqueue(publishIfConfigured).catch((error) =>
      logger.error(
        "Publishing the SDK and generated types failed",
        errorMessage(error),
      )
    );
  }

  async function reportLoadResult(result: LoadResult): Promise<void> {
    // Nothing may run while not configured; keep the setup notification.
    if (!configured) return;
    const deployed = await deployedCommit.read();
    const commit = deployed ?? "the Automation project";
    if (result.ok) {
      reporter.clearLoadFailure();
      return await reporter.reportOk(deployed, `Loaded ${commit}`);
    }

    const error = errorMessage(result.error);
    logger.error(`Failed to load ${commit}`, error);
    await reporter.reportLoadFailed(deployed, error);
  }

  return {
    configured,
    async start() {
      if (timer !== undefined) return;
      const startup = Promise.all([publish(), poll()]);
      if (configured) {
        if (!subscribed) {
          subscribed = true;
          ha.onDeployRequest((eventData) => {
            if (timer === undefined) return Promise.resolve();
            logger.info("Deploy requested from Home Assistant");
            return logFailure(deployNow(toDeployRequest(eventData)));
          });
          config.onTypesRegenerated?.(() => timer === undefined ? Promise.resolve() : publish());
        }
        timer = setInterval(poll, config.pollIntervalSeconds * 1000);
      }
      await startup;
    },
    async stop() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      await running;
    },
    deployNow,
    reportLoadResult,
  };
}

/**
 * The deploy request in a `typehass_deploy` event's data. Only a literal
 * `true` accepts a history rewrite; anything else is ignored.
 */
function toDeployRequest(eventData: unknown): DeployRequest {
  const data = typeof eventData === "object" && eventData !== null ? eventData as Record<string, unknown> : {};
  return data.accept_history_rewrite === true ? { acceptHistoryRewrite: true } : {};
}

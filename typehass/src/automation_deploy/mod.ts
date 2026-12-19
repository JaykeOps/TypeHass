import { errorMessage } from "../addon.ts";
import { createLogger } from "../lib/ha_logger.ts";
import { createAddonCommitter } from "./git/addon_commits.ts";
import { createDeployer, type Trigger } from "./deploy.ts";
import {
  configureEncryption,
  CREATE_REPOSITORY_ENCRYPTION_KEY,
  decodeRepositoryEncryptionKey,
  EXPORT_REPOSITORY_ENCRYPTION_KEY,
} from "./git/encryption.ts";
import { openDeployedCommitRecord } from "./git/deployed_commit.ts";
import {
  ADDON_TRANSPORT_KEY,
  CREATE_POST_QUANTUM_KEY,
  ensureKeys,
  keyOf,
  logPublicKeys,
  nonPostQuantumKeysIn,
  readPublicKey,
  signersFilesIn,
  writeSignersFiles,
} from "./git/keys.ts";
import {
  nonPostQuantumSignersMessage,
  notConfiguredMessage,
  repositoryEncryptionKeyMessage,
} from "./reporting/messages.ts";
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
  const nonPostQuantumKeys = nonPostQuantumKeysIn(config.allowedSigners);
  const repositoryEncryptionKey = decodeRepositoryEncryptionKey(config.repositoryEncryptionKey);
  const hasSigners = config.allowedSigners.some((key) => keyOf(key) !== undefined);
  const configured = repositoryUrl !== undefined &&
    nonPostQuantumKeys.length === 0 &&
    hasSigners &&
    repositoryEncryptionKey !== undefined;

  const repository = openRepository({
    dataDir: config.dataDir,
    branch: config.branch,
  });
  const signersFiles = signersFilesIn(config.dataDir);
  const deployedCommit = openDeployedCommitRecord(repository, config.dataDir, repositoryUrl);
  const reporter = createReporter(ha);
  const committer = createAddonCommitter({
    repository,
    dataDir: config.dataDir,
    logger,
  });
  const verifier = createVerifier(repository, signersFiles);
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
    verifier,
    committer,
    deployedCommit,
    reporter,
    ha,
    logger,
  });

  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> = Promise.resolve();
  let subscribed = false;

  async function prepareKeys(): Promise<void> {
    await Deno.mkdir(config.dataDir, { recursive: true });
    await ensureKeys(config.dataDir);
  }

  async function prepare(): Promise<void> {
    await prepareKeys();
    await repository.init();
    if (repositoryEncryptionKey) await configureEncryption(repository, config.dataDir, repositoryEncryptionKey);
    await writeSignersFiles(signersFiles, config.allowedSigners, config.dataDir);
  }

  async function reportNotConfigured(): Promise<void> {
    await prepare();
    const transportKey = await readPublicKey(config.dataDir, ADDON_TRANSPORT_KEY);
    if (nonPostQuantumKeys.length > 0) {
      const mustBePostQuantum = "Allowed signers must be post-quantum";
      const keys = nonPostQuantumKeys.join(", ");
      logger.error(
        `${mustBePostQuantum}; no automations run. Replace these non-post-quantum keys under allowed_signers with a key made by \`${CREATE_POST_QUANTUM_KEY}\`: ${keys}`,
      );
      return await reporter.report(
        { state: "not_configured", detail: `${mustBePostQuantum}; these are not: ${keys}.` },
        nonPostQuantumSignersMessage({ keys: nonPostQuantumKeys, transportKey }),
      );
    }
    if (repositoryUrl !== undefined && hasSigners) {
      const problem = config.repositoryEncryptionKey?.trim()
        ? "The Repository encryption key is not a git-crypt key"
        : "No Repository encryption key is set";
      logger.warn(
        `${problem}; nothing is seeded and no automations run. Create one with \`${CREATE_REPOSITORY_ENCRYPTION_KEY}\`, and paste the output of \`${EXPORT_REPOSITORY_ENCRYPTION_KEY}\` into repository_encryption_key.`,
      );
      return await reporter.report(
        { state: "not_configured", detail: `${problem}.` },
        repositoryEncryptionKeyMessage(problem),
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
      repository,
      verifier,
      deployedCommit,
      committer,
      logger,
    });
  }

  function enqueue(task: () => Promise<void>): Promise<void> {
    const next = running.then(task);
    running = next.catch(() => {});
    return next;
  }

  function logKeys(): Promise<void> {
    return enqueue(async () => {
      await prepareKeys();
      await logPublicKeys(config.dataDir, logger);
    }).catch((error) => logger.error("Couldn't read the Add-on's keys", errorMessage(error)));
  }

  function deployNow(request: DeployRequest = {}): Promise<void> {
    return enqueue(() => fetchAndDeploy(request, "request"));
  }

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
      const startup = Promise.all([logKeys(), publish(), poll()]);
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

function toDeployRequest(eventData: unknown): DeployRequest {
  const data = typeof eventData === "object" && eventData !== null ? eventData as Record<string, unknown> : {};
  return data.accept_history_rewrite === true ? { acceptHistoryRewrite: true } : {};
}

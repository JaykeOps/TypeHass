import { errorMessage } from "../addon.ts";
import type { Logger } from "../lib/ha_logger.ts";
import { type AddonCommitter, UnencryptedPushRefused } from "./git/addon_commits.ts";
import type { DeployedCommitRecord } from "./git/deployed_commit.ts";
import { findEditsOnHomeAssistant, findFilesReplaced } from "./project/discarded_edits.ts";
import { removeIfPresent } from "./system/fs.ts";
import type { ManagedSources } from "./project/managed_paths.ts";
import {
  checkFailedMessage,
  discardedEditsMessage,
  fetchFailedMessage,
  historyRewrittenMessage,
  unencryptedCommitMessage,
  unencryptedSeedMessage,
  unsignedCommitMessage,
  unstageableMessage,
} from "./reporting/messages.ts";
import { mirror } from "./project/mirror.ts";
import type { Reporter } from "./reporting/reporter.ts";
import type { Repository } from "./git/repository.ts";
import { seed } from "./seed.ts";
import type { Verifier } from "./git/signatures.ts";
import { findTipRefusal } from "./git/verified_tip.ts";
import { check, stage } from "./project/staging.ts";
import type { DeployRequest, DeployState, DeployStateUpdate, HomeAssistantPort } from "./types.ts";

export type Trigger = "poll" | "request";

export type Deployer = {
  fetchAndDeploy(request: DeployRequest, trigger: Trigger): Promise<void>;
};

export function createDeployer(options: {
  url: string;
  branch: string;
  projectDir: string;
  dataDir: string;
  denoDir: string;
  sources: ManagedSources;
  repository: Repository;
  verifier: Verifier;
  committer: AddonCommitter;
  deployedCommit: DeployedCommitRecord;
  reporter: Reporter;
  ha: HomeAssistantPort;
  logger: Logger;
}): Deployer {
  const { url, branch, repository, reporter, logger } = options;
  const stagingDir = `${options.dataDir}/staging`;

  let fetchFailed = false;
  let refusal:
    | { tip: string; update: DeployStateUpdate; message: string }
    | undefined;

  async function fetchBranch(
    deployed: string | undefined,
  ): Promise<{ tip: string; seeded: boolean }> {
    const branches = await repository.listBranches(url);
    if (branches.includes(branch)) {
      return { tip: await repository.fetchTip(url), seeded: false };
    }
    if (branches.length === 0 && await isNewRepository(deployed)) {
      return await seed({
        url,
        branch,
        projectDir: options.projectDir,
        dataDir: options.dataDir,
        repository,
        committer: options.committer,
        deployedCommit: options.deployedCommit,
        logger,
      });
    }
    throw new Error(
      `Branch ${branch} doesn't exist in the Automation repository`,
    );
  }

  async function isNewRepository(deployed: string | undefined): Promise<boolean> {
    if (deployed === undefined) return true;
    const deployedFrom = await options.deployedCommit.readRepositoryUrl();
    return deployedFrom !== undefined && deployedFrom !== url;
  }

  async function fetchAndDeploy(
    request: DeployRequest,
    trigger: Trigger,
  ): Promise<void> {
    const deployed = await options.deployedCommit.read();
    let fetched: { tip: string; seeded: boolean };
    try {
      fetched = await fetchBranch(deployed);
    } catch (error) {
      if (error instanceof UnencryptedPushRefused) {
        const detail = `Refused to push the seed: ${error.unencrypted.detail}`;
        logger.warn(detail);
        return await reporter.report(
          { state: "unencrypted_commit", deployedCommit: deployed, detail },
          unencryptedSeedMessage(error.unencrypted),
        );
      }
      const detail = `Couldn't fetch the Automation repository: ${errorMessage(error)}`;
      logger.warn(detail);
      fetchFailed = true;
      await reporter.report(
        { state: "fetch_failed", deployedCommit: deployed, detail },
        fetchFailedMessage(branch, errorMessage(error)),
      );
      return;
    }
    const { tip, seeded } = fetched;
    const recovered = fetchFailed;
    fetchFailed = false;

    if (seeded) {
      return await reporter.reportOk(
        tip,
        `Seeded the Automation repository with ${tip}`,
      );
    }
    if (tip === deployed) {
      if (recovered || refusal !== undefined) {
        refusal = undefined;
        await reporter.reportOk(deployed, `Deployed ${deployed}`);
      }
      return;
    }
    if (trigger === "poll" && refusal?.tip === tip) {
      if (!reporter.isShowing(refusal.update)) {
        await reporter.report(refusal.update, refusal.message);
      }
      return;
    }
    refusal = undefined;
    await deployTip(request, deployed, tip);
  }

  async function deployTip(
    request: DeployRequest,
    deployed: string | undefined,
    tip: string,
  ): Promise<void> {
    async function refuse(
      state: DeployState,
      detail: string,
      message: string,
    ): Promise<void> {
      logger.warn(`Refused ${tip}: ${detail}`);
      refusal = {
        tip,
        update: {
          state,
          deployedCommit: deployed,
          candidateCommit: tip,
          detail,
        },
        message,
      };
      await reporter.report(refusal.update, message);
    }

    let baseline = deployed;
    const deployedKnown = deployed !== undefined &&
      await repository.hasCommit(deployed);
    if (
      deployed &&
      !(deployedKnown && await repository.isAncestor(deployed, tip))
    ) {
      if (!request.acceptHistoryRewrite) {
        return await refuse(
          "history_rewritten",
          deployedKnown
            ? `The last deployed commit ${deployed} is not an ancestor of ${tip}`
            : `The last deployed commit ${deployed} is missing from the Add-on's copy of the Automation repository, so ${tip} can't be verified from it`,
          historyRewrittenMessage({ tip, branch, deployed }),
        );
      }
      logger.info(`Rewritten history accepted; verifying ${tip} from scratch`);
      baseline = undefined;
    }

    const refused = await findTipRefusal(repository, options.verifier, baseline, tip);
    if (refused) {
      const fromLastDeploy = baseline !== undefined;
      return await refuse(
        refused.state,
        refused.detail,
        refused.state === "unsigned_commit"
          ? unsignedCommitMessage({ tip, reason: refused.detail, fromLastDeploy })
          : unencryptedCommitMessage({ tip, detail: refused.detail, fromLastDeploy }),
      );
    }

    if (
      baseline && await options.verifier.onlyAddonCommitsSince(baseline, tip)
    ) {
      await options.deployedCommit.record(tip);
      logger.debug(`Only Add-on commits up to ${tip}; nothing to deploy`);
      return;
    }

    const unstageable = await stage({
      repository,
      stagingDir,
      tip,
      sources: options.sources,
    });
    if (unstageable) {
      return await refuse(
        "check_failed",
        `Commit ${tip} can't be deployed: ${unstageable}`,
        unstageableMessage(tip, unstageable),
      );
    }
    const result = await check(stagingDir, options.denoDir);
    if (!result.ok) {
      logger.warn(`deno check output for ${tip}`, result.output);
      return await refuse(
        "check_failed",
        `deno check failed for ${tip}`,
        checkFailedMessage(tip, result.output),
      );
    }

    const discarded = deployed && deployedKnown
      ? await findEditsOnHomeAssistant(
        repository,
        options.projectDir,
        deployed,
      )
      : await findFilesReplaced(stagingDir, options.projectDir);
    await mirror(stagingDir, options.projectDir);
    await removeIfPresent(stagingDir);
    if (discarded.length > 0) {
      logger.warn(
        `Discarded edits made on Home Assistant: ${discarded.map((edit) => edit.path).join(", ")}`,
      );
      await options.ha.raiseDiscardedEditsNotification({
        message: discardedEditsMessage({
          edits: discarded,
          tip,
          withoutBaseline: !deployedKnown,
        }),
      });
    }
    await options.deployedCommit.record(tip);
    logger.info(`Deployed ${tip}; restarting`);
    reporter.clearLoadFailure();
    await reporter.reportOk(tip, `Deployed ${tip}`);
    await options.ha.restart();
  }

  return { fetchAndDeploy };
}

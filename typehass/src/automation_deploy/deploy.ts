/**
 * The Automation deploy pipeline: fetch the branch, verify the commits since
 * the last deploy, stage and type-check the tip, then make the Automation
 * project match it and restart. Any refusal leaves the previous deploy
 * running.
 */
import { errorMessage } from "../addon.ts";
import type { Logger } from "../lib/ha_logger.ts";
import type { AddonCommitter } from "./git/addon_commits.ts";
import type { DeployedCommitRecord } from "./git/deployed_commit.ts";
import {
  findEditsOnHomeAssistant,
  findFilesReplaced,
} from "./project/discarded_edits.ts";
import { removeIfPresent } from "./system/fs.ts";
import type { ManagedSources } from "./project/managed_paths.ts";
import {
  checkFailedMessage,
  discardedEditsMessage,
  fetchFailedMessage,
  historyRewrittenMessage,
  unsignedCommitMessage,
  unstageableMessage,
} from "./reporting/messages.ts";
import { mirror } from "./project/mirror.ts";
import type { Reporter } from "./reporting/reporter.ts";
import type { Repository } from "./git/repository.ts";
import { seed } from "./seed.ts";
import type { Verifier } from "./git/signatures.ts";
import { check, stage } from "./project/staging.ts";
import type {
  DeployRequest,
  DeployState,
  DeployStateUpdate,
  HomeAssistantPort,
} from "./types.ts";

/** What started a fetch-and-deploy: the polling loop, or a deploy request. */
export type Trigger = "poll" | "request";

export type Deployer = {
  /**
   * Fetch the branch and deploy its tip if it's new and passes every check.
   * A poll skips a tip it already refused; a deploy request processes it
   * again.
   */
  fetchAndDeploy(request: DeployRequest, trigger: Trigger): Promise<void>;
};

export function createDeployer(options: {
  url: string;
  branch: string;
  projectDir: string;
  /** The Add-on's private data directory, for staging. */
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

  /** Whether the last fetch failed, so the next good one reports `ok`. */
  let fetchFailed = false;
  /**
   * The last tip refused, with its state and notification. Polls don't
   * process it again until the tip changes; a deploy request does.
   */
  let refusal:
    | { tip: string; update: DeployStateUpdate; message: string }
    | undefined;

  /**
   * The branch tip, fetched, and whether it is a seed made just now. Seeds
   * only an Automation repository with no branches at all, and only while
   * nothing was ever deployed; any other missing branch is an error.
   */
  async function fetchBranch(
    deployed: string | undefined,
  ): Promise<{ tip: string; seeded: boolean }> {
    const branches = await repository.listBranches(url);
    if (branches.includes(branch)) {
      return { tip: await repository.fetchTip(url), seeded: false };
    }
    if (branches.length === 0 && deployed === undefined) {
      return await seed({
        url,
        branch,
        projectDir: options.projectDir,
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

  async function fetchAndDeploy(
    request: DeployRequest,
    trigger: Trigger,
  ): Promise<void> {
    const deployed = await options.deployedCommit.read();
    let fetched: { tip: string; seeded: boolean };
    try {
      fetched = await fetchBranch(deployed);
    } catch (error) {
      const detail = `Couldn't fetch the Automation repository: ${
        errorMessage(error)
      }`;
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
      // Nothing new. Clear what a failed fetch or a refused tip left showing.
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

  /** Verify, check and deploy `tip`, which isn't the deployed commit. */
  async function deployTip(
    request: DeployRequest,
    deployed: string | undefined,
    tip: string,
  ): Promise<void> {
    /** Refuse `tip`: the previous deploy keeps running. */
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

    // What the tip is verified from: the last deploy, unless there is none or
    // the history since was rewritten and the rewrite accepted.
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

    const unsigned = await options.verifier.findUnsignedCommit(baseline, tip);
    if (unsigned) {
      return await refuse(
        "unsigned_commit",
        unsigned,
        unsignedCommitMessage({
          tip,
          reason: unsigned,
          fromLastDeploy: baseline !== undefined,
        }),
      );
    }

    // Only the Add-on's own commits since the deploy: the user's code is
    // what's already running, so move the baseline without a restart.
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

    // Without a deploy to compare with, every file the deploy overwrites or
    // deletes counts as discarded.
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
        `Discarded edits made on Home Assistant: ${
          discarded.map((edit) => edit.path).join(", ")
        }`,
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
    // The restart loads the new commit; an earlier load failure is moot.
    reporter.clearLoadFailure();
    await reporter.reportOk(tip, `Deployed ${tip}`);
    await options.ha.restart();
  }

  return { fetchAndDeploy };
}

import type { Logger } from "../lib/ha_logger.ts";
import type { AddonCommitter } from "./git/addon_commits.ts";
import type { DeployedCommitRecord } from "./git/deployed_commit.ts";
import type { Repository } from "./git/repository.ts";
import type { Verifier } from "./git/signatures.ts";
import { findTipRefusal } from "./git/verified_tip.ts";
import { exists, removeIfPresent } from "./system/fs.ts";
import { MANAGED_PATHS, type ManagedSources, writeManagedPaths } from "./project/managed_paths.ts";
import { GENERATED_TYPES_PATH, padToSizeBucket } from "./project/padded_types.ts";

type PublishOptions = {
  url: string;
  branch: string;
  dataDir: string;
  sources: ManagedSources;
  repository: Repository;
  verifier: Verifier;
  deployedCommit: DeployedCommitRecord;
  committer: AddonCommitter;
  logger: Logger;
};

export async function publishManagedPaths(options: PublishOptions): Promise<void> {
  const { committer, logger } = options;
  const sourceDir = `${options.dataDir}/publish`;
  await removeIfPresent(sourceDir);
  await Deno.mkdir(sourceDir, { recursive: true });
  try {
    await writeManagedPaths(sourceDir, options.sources);
    await padGeneratedTypes(sourceDir);
    let branchMissing = false;
    let skipped: { tip: string; reason: string } | undefined;
    const commit = await committer.commitAndPush(options.url, async (parent) => {
      branchMissing = parent === undefined;
      skipped = undefined;
      if (parent === undefined) return undefined;
      const reason = await findUnverifiedReason(options, parent);
      if (reason) {
        skipped = { tip: parent, reason };
        return undefined;
      }
      return await committer.commit({
        parent,
        sourceDir,
        paths: MANAGED_PATHS,
        message: "chore(typehass): publish the SDK and generated types",
      });
    });
    if (branchMissing) {
      logger.info(
        `Branch ${options.branch} doesn't exist yet; nothing to publish to`,
      );
    } else if (skipped) {
      logger.warn(
        `Skipped publishing the SDK and generated types on ${skipped.tip}, which doesn't verify: ${skipped.reason}`,
      );
    } else if (commit) {
      logger.info(`Published the SDK and generated types as ${commit}`);
    }
  } finally {
    await removeIfPresent(sourceDir);
  }
}

async function findUnverifiedReason(options: PublishOptions, tip: string): Promise<string | undefined> {
  const { repository } = options;
  const deployed = await options.deployedCommit.read();
  if (deployed && !(await repository.hasCommit(deployed) && await repository.isAncestor(deployed, tip))) {
    return `The last deployed commit ${deployed} is not an ancestor of ${tip}`;
  }
  return (await findTipRefusal(repository, options.verifier, deployed, tip))?.detail;
}

async function padGeneratedTypes(sourceDir: string): Promise<void> {
  const generatedTypes = `${sourceDir}/${GENERATED_TYPES_PATH}`;
  if (await exists(generatedTypes)) await padToSizeBucket(generatedTypes);
}

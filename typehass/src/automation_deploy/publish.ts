/** Publishing the Add-on's SDK, generated types and tsconfig.json. */
import type { Logger } from "../lib/ha_logger.ts";
import type { AddonCommitter } from "./git/addon_commits.ts";
import { removeIfPresent } from "./system/fs.ts";
import {
  MANAGED_PATHS,
  type ManagedSources,
  writeManagedPaths,
} from "./project/managed_paths.ts";

/**
 * When the Add-on-managed paths differ from the branch tip, commit only
 * those paths, signed by the Add-on, and push. Never deploys anything.
 * Does nothing while the branch doesn't exist.
 */
export async function publishManagedPaths(options: {
  url: string;
  branch: string;
  /** The Add-on's private data directory, for the files to commit. */
  dataDir: string;
  sources: ManagedSources;
  committer: AddonCommitter;
  logger: Logger;
}): Promise<void> {
  const { committer, logger } = options;
  const sourceDir = `${options.dataDir}/publish`;
  await removeIfPresent(sourceDir);
  await Deno.mkdir(sourceDir, { recursive: true });
  try {
    await writeManagedPaths(sourceDir, options.sources);
    let branchMissing = false;
    const commit = await committer.commitAndPush(options.url, (parent) => {
      branchMissing = parent === undefined;
      return parent === undefined
        ? Promise.resolve(undefined)
        : committer.commit({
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
    } else if (commit) {
      logger.info(`Published the SDK and generated types as ${commit}`);
    }
  } finally {
    await removeIfPresent(sourceDir);
  }
}

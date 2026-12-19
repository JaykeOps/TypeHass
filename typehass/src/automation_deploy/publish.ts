import type { Logger } from "../lib/ha_logger.ts";
import type { AddonCommitter } from "./git/addon_commits.ts";
import { exists, removeIfPresent } from "./system/fs.ts";
import { MANAGED_PATHS, type ManagedSources, writeManagedPaths } from "./project/managed_paths.ts";
import { padToSizeBucket } from "./project/padded_types.ts";

export async function publishManagedPaths(options: {
  url: string;
  branch: string;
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
    await padGeneratedTypes(sourceDir);
    let branchMissing = false;
    const commit = await committer.commitAndPush(options.url, (parent) => {
      branchMissing = parent === undefined;
      return parent === undefined ? Promise.resolve(undefined) : committer.commit({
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

async function padGeneratedTypes(sourceDir: string): Promise<void> {
  const generatedTypes = `${sourceDir}/sdk/generated/mod.ts`;
  if (await exists(generatedTypes)) await padToSizeBucket(generatedTypes);
}

import type { Logger } from "../lib/ha_logger.ts";
import type { AddonCommitter } from "./git/addon_commits.ts";
import type { DeployedCommitRecord } from "./git/deployed_commit.ts";
import type { Repository } from "./git/repository.ts";
import { GENERATED_TYPES_PATH, padToSizeBucket } from "./project/padded_types.ts";
import { removeIfPresent } from "./system/fs.ts";

export async function seed(options: {
  url: string;
  branch: string;
  projectDir: string;
  dataDir: string;
  repository: Repository;
  committer: AddonCommitter;
  deployedCommit: DeployedCommitRecord;
  logger: Logger;
}): Promise<{ tip: string; seeded: boolean }> {
  const { url, repository, committer } = options;
  const paddedDir = `${options.dataDir}/seed`;
  await removeIfPresent(paddedDir);
  let commit: string | undefined;
  try {
    const overlay = await padGeneratedTypes(options.projectDir, paddedDir);
    commit = await committer.commitAndPush(
      url,
      (parent) =>
        parent === undefined
          ? committer.commit({
            parent: undefined,
            sourceDir: options.projectDir,
            overlay,
            message: "chore(typehass): seed the Automation repository from Home Assistant",
          })
          : Promise.resolve(undefined),
    );
  } finally {
    await removeIfPresent(paddedDir);
  }
  if (commit === undefined) {
    return { tip: await repository.fetchTip(url), seeded: false };
  }
  await options.deployedCommit.record(commit);
  options.logger.info(
    `Seeded branch ${options.branch} with the Automation project as ${commit}`,
  );
  await repository.fetchTip(url);
  return { tip: commit, seeded: true };
}

async function padGeneratedTypes(
  projectDir: string,
  paddedDir: string,
): Promise<{ sourceDir: string; paths: string[] }> {
  const types = `${projectDir}/${GENERATED_TYPES_PATH}`;
  const stat = await Deno.lstat(types).catch(() => undefined);
  if (!stat?.isFile) return { sourceDir: paddedDir, paths: [] };
  const padded = `${paddedDir}/${GENERATED_TYPES_PATH}`;
  await Deno.mkdir(padded.slice(0, padded.lastIndexOf("/")), { recursive: true });
  await Deno.copyFile(types, padded);
  await padToSizeBucket(padded);
  return { sourceDir: paddedDir, paths: [GENERATED_TYPES_PATH] };
}

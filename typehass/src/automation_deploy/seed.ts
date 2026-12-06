/** Seeding an empty Automation repository from Home Assistant. */
import type { Logger } from "../lib/ha_logger.ts";
import type { AddonCommitter } from "./git/addon_commits.ts";
import type { DeployedCommitRecord } from "./git/deployed_commit.ts";
import type { Repository } from "./git/repository.ts";

/**
 * Seed the branch of the empty Automation repository: commit the Automation
 * project as it is on Home Assistant, managed paths included, as a root
 * commit signed by the Add-on, push it and record it as deployed. It's
 * already what runs, so nothing is verified, checked or restarted. If
 * someone else creates the branch first, that tip is returned unseeded and
 * deploys under the normal rules. Returns the branch tip and whether it is
 * the seed.
 */
export async function seed(options: {
  url: string;
  branch: string;
  projectDir: string;
  repository: Repository;
  committer: AddonCommitter;
  deployedCommit: DeployedCommitRecord;
  logger: Logger;
}): Promise<{ tip: string; seeded: boolean }> {
  const { url, repository, committer } = options;
  const commit = await committer.commitAndPush(
    url,
    (parent) =>
      parent === undefined
        ? committer.commit({
          parent: undefined,
          sourceDir: options.projectDir,
          message:
            "chore(typehass): seed the Automation repository from Home Assistant",
        })
        : Promise.resolve(undefined),
  );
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

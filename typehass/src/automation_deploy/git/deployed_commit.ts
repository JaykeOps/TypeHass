/** The record of the last deployed commit, in the Add-on's private data. */
import { readExistingJsonConfig } from "../../sdk_sync/mod.ts";
import { writeJson } from "../system/fs.ts";
import type { Repository } from "./repository.ts";

/** Keeps the last deployed commit reachable in the Add-on's local repository. */
const DEPLOYED_REF = "refs/typehass/deployed";

export type DeployedCommitRecord = {
  /** The last deployed commit, if anything was ever deployed. */
  read(): Promise<string | undefined>;
  /**
   * Record `commit` as deployed, and keep it reachable in the Add-on's local
   * repository so `git gc` never prunes it while it's the baseline.
   */
  record(commit: string): Promise<void>;
};

export function openDeployedCommitRecord(
  repository: Repository,
  dataDir: string,
): DeployedCommitRecord {
  const stateFile = `${dataDir}/deploy.json`;
  return {
    async read() {
      const state = await readExistingJsonConfig(stateFile);
      return typeof state.deployedCommit === "string"
        ? state.deployedCommit
        : undefined;
    },
    async record(commit) {
      await repository.setRef(DEPLOYED_REF, commit);
      await writeJson(stateFile, { deployedCommit: commit });
    },
  };
}

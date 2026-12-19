import { readExistingJsonConfig } from "../../sdk_sync/mod.ts";
import { writeJson } from "../system/fs.ts";
import type { Repository } from "./repository.ts";

const DEPLOYED_REF = "refs/typehass/deployed";

export type DeployedCommitRecord = {
  read(): Promise<string | undefined>;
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
      return typeof state.deployedCommit === "string" ? state.deployedCommit : undefined;
    },
    async record(commit) {
      await repository.setRef(DEPLOYED_REF, commit);
      await writeJson(stateFile, { deployedCommit: commit });
    },
  };
}

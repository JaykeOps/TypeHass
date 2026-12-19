import { readExistingJsonConfig } from "../../sdk_sync/mod.ts";
import { writeJson } from "../system/fs.ts";
import type { Repository } from "./repository.ts";

const DEPLOYED_REF = "refs/typehass/deployed";

export type DeployedCommitRecord = {
  read(): Promise<string | undefined>;
  readRepositoryUrl(): Promise<string | undefined>;
  record(commit: string): Promise<void>;
};

export function openDeployedCommitRecord(
  repository: Repository,
  dataDir: string,
  repositoryUrl: string | undefined,
): DeployedCommitRecord {
  const stateFile = `${dataDir}/deploy.json`;
  const readString = async (key: string) => {
    const value = (await readExistingJsonConfig(stateFile))[key];
    return typeof value === "string" ? value : undefined;
  };
  return {
    read: () => readString("deployedCommit"),
    readRepositoryUrl: () => readString("repositoryUrl"),
    async record(commit) {
      await repository.setRef(DEPLOYED_REF, commit);
      await writeJson(stateFile, { deployedCommit: commit, repositoryUrl });
    },
  };
}

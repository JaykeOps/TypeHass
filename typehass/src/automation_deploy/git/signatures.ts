import type { SignersFiles } from "./keys.ts";
import { isManaged } from "../project/managed_paths.ts";
import type { Repository } from "./repository.ts";

type CommitSignature = {
  sha: string;
  verified: boolean;
  signer: string;
  parents: string[];
};

export type Verifier = {
  findUnsignedCommit(
    baseline: string | undefined,
    tip: string,
  ): Promise<string | undefined>;
  onlyAddonCommitsSince(deployed: string, tip: string): Promise<boolean>;
};

export function createVerifier(
  repository: Repository,
  signersFiles: SignersFiles,
): Verifier {
  async function readSignatures(
    signers: keyof SignersFiles,
    ...revs: string[]
  ): Promise<CommitSignature[]> {
    const log = await repository.git(
      "-c",
      `gpg.ssh.allowedSignersFile=${signersFiles[signers]}`,
      "log",
      "--format=%H%x1f%G?%x1f%GK%x1f%P",
      ...revs,
    );
    return log.split("\n").filter(Boolean).map((line) => {
      const [sha, status, signer = "", parents = ""] = line.split("\x1f");
      return {
        sha,
        verified: status === "G",
        signer,
        parents: parents.split(" ").filter(Boolean),
      };
    });
  }

  async function readAddonCommit(
    sha: string,
  ): Promise<{ managedOnly: boolean; parents: string[] }> {
    const [commit] = await readSignatures("addon", "-1", sha);
    if (!commit.verified) {
      return { managedOnly: false, parents: commit.parents };
    }
    return {
      managedOnly: (await repository.changedPaths(sha)).every(isManaged),
      parents: commit.parents,
    };
  }

  async function isAddonCommit(sha: string): Promise<boolean> {
    const { managedOnly, parents } = await readAddonCommit(sha);
    return managedOnly && parents.length === 1;
  }

  async function firstNonAddonCommit(
    tip: string,
  ): Promise<string | undefined> {
    for (let sha = tip;;) {
      const { managedOnly, parents } = await readAddonCommit(sha);
      if (!managedOnly || parents.length > 1) return sha;
      if (parents.length === 0) return undefined;
      sha = parents[0];
    }
  }

  return {
    async findUnsignedCommit(baseline, tip) {
      if (baseline) {
        for (
          const commit of await readSignatures(
            "allowed",
            `${baseline}..${tip}`,
          )
        ) {
          if (commit.verified || await isAddonCommit(commit.sha)) continue;
          return unsignedDetail(commit);
        }
        return undefined;
      }

      const first = await firstNonAddonCommit(tip);
      if (first === undefined) {
        return `There is no commit signed by an allowed key beneath ${tip}, only the Add-on's own commits`;
      }
      const [commit] = await readSignatures("allowed", "-1", first);
      return commit.verified ? undefined : unsignedDetail(commit);
    },
    async onlyAddonCommitsSince(deployed, tip) {
      for (const sha of await repository.commitsBetween(deployed, tip)) {
        if (!(await isAddonCommit(sha))) return false;
      }
      return true;
    },
  };
}

function unsignedDetail(commit: CommitSignature): string {
  return `Commit ${commit.sha} is ${
    commit.signer ? `signed by ${commit.signer}, which is not an allowed key` : "not signed"
  }`;
}

/**
 * Which commits may be deployed: the signature rules of ADR 0002.
 *
 * A commit counts when it carries a good signature by an allowed key, or
 * when it is one of the Add-on's own commits: signed by the Add-on's key,
 * exactly one parent (never a merge), and changing nothing outside the
 * Add-on-managed paths. Such a commit can't change user code.
 */
import type { SignersFiles } from "./keys.ts";
import { isManaged } from "../project/managed_paths.ts";
import type { Repository } from "./repository.ts";

/** A commit's signature, verified against one allowed-signers file. */
type CommitSignature = {
  sha: string;
  /** Whether it carries a good signature by one of the listed keys. */
  verified: boolean;
  /** The key that signed it, if it is signed at all. */
  signer: string;
  parents: string[];
};

export type Verifier = {
  /**
   * Why `tip` may not be deployed for want of signatures, if it may not.
   *
   * With a `baseline` (the last deployed commit, an ancestor of `tip`), every
   * commit after it, merge commits included, must be signed by an allowed
   * key or be an Add-on commit.
   *
   * Without one, the first-deploy rule applies: walk back from `tip` over
   * Add-on commits, and the first commit that isn't one must be signed by an
   * allowed key. The history beneath it is not verified.
   */
  findUnsignedCommit(
    baseline: string | undefined,
    tip: string,
  ): Promise<string | undefined>;
  /** Whether every commit after `deployed` up to `tip` is an Add-on commit. */
  onlyAddonCommitsSince(deployed: string, tip: string): Promise<boolean>;
};

export function createVerifier(
  repository: Repository,
  signersFiles: SignersFiles,
): Verifier {
  /**
   * The signature of every commit that the `git log` arguments `revs`
   * select, verified against the allowed signers or the Add-on's own key.
   */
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

  /**
   * `sha`'s parents, and whether it is signed by the Add-on's key and changes
   * only Add-on-managed paths.
   */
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

  /**
   * `tip`, or the nearest commit beneath it that isn't an Add-on commit.
   * Add-on commits have exactly one parent, so the walk is a straight line.
   * Undefined when the walk ends at an Add-on-signed root commit that
   * changes only managed paths: there is no user commit beneath.
   */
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

/** Why `commit` doesn't count as signed. */
function unsignedDetail(commit: CommitSignature): string {
  return `Commit ${commit.sha} is ${
    commit.signer
      ? `signed by ${commit.signer}, which is not an allowed key`
      : "not signed"
  }`;
}

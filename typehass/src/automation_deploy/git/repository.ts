/**
 * The Add-on's local, bare copy of the Automation repository, and the git
 * plumbing every other part of the module goes through. git runs with no
 * global or system config, never prompts, and reaches the Automation
 * repository over SSH with the Add-on transport key.
 */
import { run } from "../system/command.ts";
import { exists } from "../system/fs.ts";
import { ADDON_TRANSPORT_KEY, addonKeyFile } from "./keys.ts";

/** A file in a commit's tree. */
export type TreeEntry = { mode: string; hash: string; path: string };

export type Repository = {
  /** The bare repository's directory. */
  readonly dir: string;
  /** The environment every git command here runs with. */
  readonly env: Record<string, string>;
  /** Run git in the bare repository and return its trimmed stdout. */
  git(...args: string[]): Promise<string>;
  /** Create the bare repository if it doesn't exist yet. */
  init(): Promise<void>;
  /** The names of every branch in the Automation repository at `url`. */
  listBranches(url: string): Promise<string[]>;
  /** Fetch the branch and return its tip. */
  fetchTip(url: string): Promise<string>;
  /** Fetch the branch and return its tip; undefined if it doesn't exist. */
  fetchTipIfPresent(url: string): Promise<string | undefined>;
  /** Push `commit` to the branch. Fails unless it fast-forwards. */
  push(url: string, commit: string): Promise<void>;
  /** Point `ref` at `commit`, which keeps it from being pruned. */
  setRef(ref: string, commit: string): Promise<void>;
  /** Whether the repository holds commit `sha`. */
  hasCommit(sha: string): Promise<boolean>;
  /** Whether `ancestor` is reachable from `commit`. */
  isAncestor(ancestor: string, commit: string): Promise<boolean>;
  /** The commits after `from` up to `to`. */
  commitsBetween(from: string, to: string): Promise<string[]>;
  /**
   * The paths commit `sha` changes against its first parent, or everything
   * it holds for a root commit. Renames count as a delete and an add.
   */
  changedPaths(sha: string): Promise<string[]>;
  /** The tree of commit `sha`. */
  treeOf(sha: string): Promise<string>;
  /** Every file in commit `sha`. */
  listTree(sha: string): Promise<TreeEntry[]>;
  /** The content of `path` in commit `sha`; throws if it has none. */
  showFile(sha: string, path: string): Promise<string>;
  /** The git blob hash of each file in `paths`, in order. */
  hashFiles(paths: string[]): Promise<string[]>;
  /** Write every file of commit `sha` into `dir`. Runs no hooks. */
  checkoutInto(dir: string, sha: string): Promise<void>;
};

export function openRepository(options: {
  /** The Add-on's private data directory; the repository lives in it. */
  dataDir: string;
  branch: string;
}): Repository {
  const dir = `${options.dataDir}/repository.git`;
  const trackingRef = `refs/remotes/origin/${options.branch}`;
  const env = {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: [
      "ssh",
      `-i ${addonKeyFile(options.dataDir, ADDON_TRANSPORT_KEY)}`,
      "-o IdentitiesOnly=yes",
      "-o StrictHostKeyChecking=accept-new",
      `-o UserKnownHostsFile=${options.dataDir}/known_hosts`,
    ].join(" "),
  };

  function git(...args: string[]): Promise<string> {
    return run("git", ["-C", dir, ...args], { env });
  }

  async function succeeds(...args: string[]): Promise<boolean> {
    try {
      await git(...args);
      return true;
    } catch {
      return false;
    }
  }

  async function listBranches(url: string): Promise<string[]> {
    const heads = await git("ls-remote", "--heads", url);
    return heads.split("\n").filter(Boolean).map((line) => splitOnce(line, "\t")[1].replace(/^refs\/heads\//, ""));
  }

  async function fetchTip(url: string): Promise<string> {
    await git(
      "fetch",
      "-q",
      "--no-tags",
      url,
      `+refs/heads/${options.branch}:${trackingRef}`,
    );
    return await git("rev-parse", "--verify", `${trackingRef}^{commit}`);
  }

  return {
    dir,
    env,
    git,
    async init() {
      if (!(await exists(dir))) {
        await run("git", ["init", "-q", "--bare", dir], { env });
      }
    },
    listBranches,
    fetchTip,
    async fetchTipIfPresent(url) {
      return (await listBranches(url)).includes(options.branch) ? await fetchTip(url) : undefined;
    },
    async push(url, commit) {
      await git("push", "-q", url, `${commit}:refs/heads/${options.branch}`);
    },
    async setRef(ref, commit) {
      await git("update-ref", ref, commit);
    },
    hasCommit: (sha) => succeeds("cat-file", "-e", `${sha}^{commit}`),
    isAncestor: (ancestor, commit) => succeeds("merge-base", "--is-ancestor", ancestor, commit),
    async commitsBetween(from, to) {
      return (await git("rev-list", `${from}..${to}`)).split("\n")
        .filter(Boolean);
    },
    async changedPaths(sha) {
      const paths = await git(
        "diff-tree",
        "-r",
        "-z",
        "--root",
        "--no-commit-id",
        "--name-only",
        "--no-renames",
        sha,
      );
      return paths.split("\0").filter(Boolean);
    },
    treeOf: (sha) => git("rev-parse", `${sha}^{tree}`),
    async listTree(sha) {
      const listing = await git("ls-tree", "-r", "-z", sha);
      return listing.split("\0").filter(Boolean).map((entry) => {
        const [meta, path] = splitOnce(entry, "\t");
        const [mode, , hash] = meta.split(" ");
        return { mode, hash, path };
      });
    },
    showFile: (sha, path) => git("show", `${sha}:${path}`),
    async hashFiles(paths) {
      if (paths.length === 0) return [];
      const hashes = await run("git", [
        "-C",
        dir,
        "hash-object",
        "--no-filters",
        "--stdin-paths",
      ], { env, stdin: paths.map((path) => `${path}\n`).join("") });
      return hashes.split("\n");
    },
    async checkoutInto(target, sha) {
      await git(
        `--work-tree=${target}`,
        "checkout",
        "-q",
        "-f",
        sha,
        "--",
        ".",
      );
    },
  };
}

function splitOnce(text: string, separator: string): [string, string] {
  const at = text.indexOf(separator);
  return [text.slice(0, at), text.slice(at + separator.length)];
}

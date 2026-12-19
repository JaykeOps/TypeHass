import { run } from "../system/command.ts";
import { exists } from "../system/fs.ts";
import { ADDON_TRANSPORT_KEY, addonKeyFile } from "./keys.ts";

export type TreeEntry = { mode: string; hash: string; path: string };

export type Repository = {
  readonly dir: string;
  readonly env: Record<string, string>;
  git(...args: string[]): Promise<string>;
  init(): Promise<void>;
  listBranches(url: string): Promise<string[]>;
  fetchTip(url: string): Promise<string>;
  fetchTipIfPresent(url: string): Promise<string | undefined>;
  push(url: string, commit: string): Promise<void>;
  setRef(ref: string, commit: string): Promise<void>;
  hasCommit(sha: string): Promise<boolean>;
  isAncestor(ancestor: string, commit: string): Promise<boolean>;
  commitsBetween(from: string, to: string): Promise<string[]>;
  changedPaths(sha: string): Promise<string[]>;
  treeOf(sha: string): Promise<string>;
  listTree(sha: string): Promise<TreeEntry[]>;
  showFile(sha: string, path: string): Promise<string>;
  hashFiles(workTree: string, paths: string[]): Promise<string[]>;
  checkoutInto(dir: string, sha: string): Promise<void>;
};

export function openRepository(options: {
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
    showFile: (sha, path) => git("cat-file", "--filters", `${sha}:${path}`),
    async hashFiles(workTree, paths) {
      if (paths.length === 0) return [];
      const hashes = await run("git", [
        `--git-dir=${dir}`,
        `--work-tree=${workTree}`,
        "hash-object",
        "--stdin-paths",
      ], { env, cwd: workTree, stdin: paths.map((path) => `${path}\n`).join("") });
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

import { run, runForBytes } from "../system/command.ts";
import { exists } from "../system/fs.ts";
import { ADDON_TRANSPORT_KEY, addonKeyFile } from "./keys.ts";

export type TreeEntry = { mode: string; hash: string; path: string };

export type TreeChange = TreeEntry & { deleted: boolean };

export type CommitChanges = { sha: string; parents: string[]; changes: TreeChange[] };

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
  history(baseline: string | undefined, tip: string): Promise<CommitChanges[]>;
  readBlobs(hashes: string[]): Promise<Uint8Array[]>;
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
    async history(baseline, tip) {
      const revisions = await git(
        "rev-list",
        "--reverse",
        "--topo-order",
        "--parents",
        baseline ? `${baseline}..${tip}` : tip,
      );
      const commits = revisions.split("\n").filter(Boolean).map((line): CommitChanges => {
        const [sha, ...parents] = line.split(" ");
        return { sha, parents, changes: [] };
      });
      if (commits.length === 0) return [];
      const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
      const diffs = await run("git", ["-C", dir, "diff-tree", "--stdin", "-z", "-r", "--root", "-m", "--no-renames"], {
        env,
        stdin: commits.map((commit) => `${commit.sha}\n`).join(""),
      });
      const tokens = diffs.split("\0");
      let current: CommitChanges | undefined;
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (token === "") continue;
        if (!token.startsWith(":")) {
          current = bySha.get(token.split(" ")[0]);
          continue;
        }
        const [, mode, , hash, status] = token.slice(1).split(" ");
        current?.changes.push({ mode, hash, path: tokens[++i], deleted: status === "D" });
      }
      return commits;
    },
    async readBlobs(hashes) {
      if (hashes.length === 0) return [];
      const output = await runForBytes("git", ["-C", dir, "cat-file", "--batch"], {
        env,
        stdin: hashes.map((hash) => `${hash}\n`).join(""),
      });
      const blobs: Uint8Array[] = [];
      let offset = 0;
      for (const hash of hashes) {
        const headerEnd = output.indexOf(0x0a, offset);
        const [, type, size] = new TextDecoder().decode(output.subarray(offset, headerEnd)).split(" ");
        if (type !== "blob") throw new Error(`${hash} is not a blob`);
        const start = headerEnd + 1;
        blobs.push(output.subarray(start, start + Number(size)));
        offset = start + Number(size) + 1;
      }
      return blobs;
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

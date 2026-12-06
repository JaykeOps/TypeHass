/**
 * Automation deploy: everything between the Automation repository and the
 * Automation project on Home Assistant.
 *
 * Construct it with `createAutomationDeploy(config, ha)`, then `start()` the
 * polling loop or call `deployNow()`. Home Assistant is reached only through
 * the `HomeAssistantPort` you pass in.
 */
import { errorMessage } from "../addon.ts";
import { createLogger, type Logger } from "../lib/ha_logger.ts";
import {
  buildTsConfig,
  copySdk,
  mergeTypehassImports,
  readExistingJsonConfig,
} from "../sdk_sync/mod.ts";

/** The state of `sensor.typehass_automation_deploy`. */
export type DeployState =
  | "ok"
  | "check_failed"
  | "load_failed"
  | "unsigned_commit"
  | "history_rewritten"
  | "fetch_failed"
  | "not_configured";

export type DeployStateUpdate = {
  state: DeployState;
  /** The commit running on Home Assistant, if any. */
  deployedCommit?: string;
  /** The commit that was tried, when it differs from the deployed one. */
  candidateCommit?: string;
  detail: string;
};

/** A notification; the Home Assistant port gives each kind its title. */
export type DeployNotification = {
  /** Markdown. */
  message: string;
};

/** Everything the Automation deploy module needs from Home Assistant. */
export interface HomeAssistantPort {
  /** Restart the Add-on through the Supervisor. */
  restart(): Promise<void>;
  /** Set `sensor.typehass_automation_deploy`. */
  setDeployState(update: DeployStateUpdate): Promise<void>;
  /** Raise (or replace) the deploy notification. */
  raiseNotification(notification: DeployNotification): Promise<void>;
  /** Dismiss the deploy notification, if any. */
  clearNotification(): Promise<void>;
  /**
   * Raise (or replace) the notification listing edits made on Home Assistant
   * that a deploy discarded. It is separate from the deploy notification, so
   * a successful deploy or load never clears it.
   */
  raiseDiscardedEditsNotification(
    notification: DeployNotification,
  ): Promise<void>;
  /**
   * Call `handler` with the event data of every `typehass_deploy` event
   * fired in Home Assistant. The data is untrusted: anyone who can fire an
   * event in Home Assistant controls it.
   */
  onDeployRequest(handler: (eventData: unknown) => Promise<void>): void;
}

/** What a deploy request asks for, beyond fetching and deploying the tip. */
export type DeployRequest = {
  /**
   * Deploy even though the branch history was rewritten since the last
   * deploy (`{"accept_history_rewrite": true}` in the event data).
   */
  acceptHistoryRewrite?: boolean;
};

export type AutomationDeployConfig = {
  /**
   * SSH URL of the Automation repository (`file://` works in tests). Without
   * it, or without allowed signers, the module is not configured: it deploys
   * nothing and raises a setup notification instead.
   */
  repositoryUrl?: string;
  branch: string;
  /** SSH public key lines (`ssh-ed25519 AAAA... comment`). */
  allowedSigners: string[];
  pollIntervalSeconds: number;
  /** The Automation project on Home Assistant, e.g. `/config/typehass`. */
  projectDir: string;
  /** The Add-on's private data directory for the clone, staging and state. */
  dataDir: string;
  /**
   * The DENO_DIR the Add-on runs with. Deploys type-check with it, so the
   * dependencies a commit declares are cached where the Add-on finds them.
   */
  denoDir: string;
  /** The Add-on's SSH private key. Generated on first use if missing. */
  keyFile: string;
  /** The SDK source in the image, e.g. `/app/src/lib`. */
  sdkSourceDir: string;
  /** The generated types written by typegen. */
  generatedTypesFile: string;
  /**
   * Subscribe to typegen's regenerations of `generatedTypesFile`. Once
   * started, the module publishes the types on every one.
   */
  onTypesRegenerated?: (listener: () => Promise<void>) => void;
  logger?: Logger;
};

export interface AutomationDeploy {
  /**
   * Whether a repository and at least one allowed signer are configured.
   * When false, no automations may run.
   */
  readonly configured: boolean;
  /**
   * Publish the Add-on's SDK, generated types and tsconfig.json to the
   * Automation repository, then fetch and deploy. After that, fetch on every
   * polling interval and on every deploy request from Home Assistant, and
   * publish whenever the types are regenerated. Resolves once the startup
   * publish and fetch have finished; their failures are reported and
   * logged, never thrown.
   */
  start(): Promise<void>;
  /** Stop polling and deploy requests; wait for a running deploy to finish. */
  stop(): Promise<void>;
  /**
   * Fetch and deploy the branch tip now, even one that was refused before.
   * If the Automation repository has no branches at all and nothing was ever
   * deployed, seed the branch with the Automation project instead; a missing
   * branch otherwise is `fetch_failed`.
   */
  deployNow(request?: DeployRequest): Promise<void>;
  /** Report how loading the deployed Automation project went. */
  reportLoadResult(result: LoadResult): Promise<void>;
}

/** The outcome of loading the Automation project at startup. */
export type LoadResult = { ok: true } | { ok: false; error: unknown };

/** Paths in the Automation project that the Add-on writes and owns. */
const MANAGED_PATHS = ["sdk", "tsconfig.json"];
/** The author and committer of the Add-on's own commits. */
const ADDON_IDENTITY = {
  name: "TypeHass",
  email: "typehass@users.noreply.invalid",
};
/** How often a commit-and-push retries after losing a race with a push. */
const PUSH_ATTEMPTS = 5;
const ENTRYPOINT = "main.ts";
const DENO_JSON = "deno.json";
/** Keeps the last deployed commit reachable in the Add-on's local repository. */
const DEPLOYED_REF = "refs/typehass/deployed";

/** A commit's signature, verified against one allowed-signers file. */
type CommitSignature = {
  sha: string;
  /** Whether it carries a good signature by one of the listed keys. */
  verified: boolean;
  /** The key that signed it, if it is signed at all. */
  signer: string;
  parents: string[];
};

/** Why commit `commit` doesn't count as signed. */
function unsignedDetail(commit: CommitSignature): string {
  return `Commit ${commit.sha} is ${
    commit.signer
      ? `signed by ${commit.signer}, which is not an allowed key`
      : "not signed"
  }`;
}

/** A file in the Automation project changed on Home Assistant since a deploy. */
type DiscardedEdit = {
  /** Relative to the Automation project. */
  path: string;
  /**
   * `edited`, `added` or `deleted` on Home Assistant since the last deploy;
   * with no deploy to compare with, `overwritten` or `deleted` by this one.
   */
  change: "edited" | "added" | "deleted" | "overwritten";
};

export function createAutomationDeploy(
  config: AutomationDeployConfig,
  ha: HomeAssistantPort,
): AutomationDeploy {
  const logger = config.logger ?? createLogger("automation-deploy");
  const repoDir = `${config.dataDir}/repository.git`;
  const stagingDir = `${config.dataDir}/staging`;
  const stateFile = `${config.dataDir}/deploy.json`;
  const trackingRef = `refs/remotes/origin/${config.branch}`;
  /** git allowed-signers files, rewritten on every `prepare()`. */
  const signersFiles = {
    allowed: `${config.dataDir}/allowed_signers`,
    addon: `${config.dataDir}/addon_signers`,
  };

  const repositoryUrl = config.repositoryUrl?.trim() || undefined;
  const configured = repositoryUrl !== undefined &&
    config.allowedSigners.some((key) => keyOf(key) !== undefined);

  let timer: number | undefined;
  let running: Promise<void> = Promise.resolve();
  let subscribed = false;
  /** Whether the last fetch failed, so the next good one reports `ok`. */
  let fetchFailed = false;
  /**
   * Why the running Automation project failed to load, if it did. A fetch
   * that recovers with nothing new clears only `fetch_failed`, not this.
   */
  let loadFailure: string | undefined;
  /** The deploy state last reported, to tell whether a refusal still shows. */
  let shownState: DeployStateUpdate | undefined;
  /**
   * The last tip refused, with its state and notification. Polls don't
   * process it again until the tip changes; a deploy request does.
   */
  let refusal:
    | { tip: string; update: DeployStateUpdate; message: string }
    | undefined;

  const gitEnv = {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: [
      "ssh",
      `-i ${config.keyFile}`,
      "-o IdentitiesOnly=yes",
      "-o StrictHostKeyChecking=accept-new",
      `-o UserKnownHostsFile=${config.dataDir}/known_hosts`,
    ].join(" "),
  };

  function git(...args: string[]): Promise<string> {
    return run("git", ["-C", repoDir, ...args], { env: gitEnv });
  }

  async function prepare(): Promise<void> {
    await Deno.mkdir(config.dataDir, { recursive: true });
    if (!(await exists(config.keyFile))) {
      await generateKey(config.keyFile);
      logger.info(
        `Generated the Add-on's SSH key. Add this public key to the Automation repository as a deploy key with write access: ${await readPublicKey(
          config.keyFile,
        )}`,
      );
    }
    if (!(await exists(repoDir))) {
      await run("git", ["init", "-q", "--bare", repoDir], { env: gitEnv });
    }
    const ownKey = keyOf(await readPublicKey(config.keyFile));
    await Deno.writeTextFile(
      signersFiles.allowed,
      allowedSignersFile(config.allowedSigners, ownKey),
    );
    await Deno.writeTextFile(signersFiles.addon, `typehass ${ownKey}\n`);
  }

  async function fetchTip(url: string): Promise<string> {
    await git(
      "fetch",
      "-q",
      "--no-tags",
      url,
      `+refs/heads/${config.branch}:${trackingRef}`,
    );
    return await git("rev-parse", "--verify", `${trackingRef}^{commit}`);
  }

  /**
   * The signature of every commit that the `git log` arguments `revs`
   * select, verified against the allowed signers or the Add-on's own key.
   */
  async function readSignatures(
    signers: keyof typeof signersFiles,
    ...revs: string[]
  ): Promise<CommitSignature[]> {
    const log = await git(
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
   * Why `tip` may not be deployed for want of signatures, if it may not.
   *
   * With a `baseline` (the last deployed commit, an ancestor of `tip`), every
   * commit after it, merge commits included, must be signed by an allowed key
   * or be an Add-on commit (see `isAddonCommit`).
   *
   * Without one, the first-deploy rule applies: walk back from `tip` over
   * Add-on commits, and the first commit that isn't one must be signed by an
   * allowed key. The history beneath it is not verified.
   */
  async function findUnsignedCommit(
    baseline: string | undefined,
    tip: string,
  ): Promise<string | undefined> {
    if (baseline) {
      for (
        const commit of await readSignatures("allowed", `${baseline}..${tip}`)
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

  /**
   * Whether `sha` is one of the Add-on's own commits: signed by the Add-on's
   * key, exactly one parent (never a merge), and changing nothing outside
   * the Add-on-managed paths. Such a commit can't change user code.
   */
  async function isAddonCommit(sha: string): Promise<boolean> {
    const { managedOnly, parents } = await readAddonCommit(sha);
    return managedOnly && parents.length === 1;
  }

  /**
   * `sha`'s parents, and whether it is signed by the Add-on's key and changes
   * only Add-on-managed paths (against its first parent, or everything it
   * holds for a root commit).
   */
  async function readAddonCommit(
    sha: string,
  ): Promise<{ managedOnly: boolean; parents: string[] }> {
    const [commit] = await readSignatures("addon", "-1", sha);
    if (!commit.verified) {
      return { managedOnly: false, parents: commit.parents };
    }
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
    return {
      managedOnly: paths.split("\0").filter(Boolean).every(isManaged),
      parents: commit.parents,
    };
  }

  /** Whether every commit after `deployed` up to `tip` is an Add-on commit. */
  async function onlyAddonCommitsSince(
    deployed: string,
    tip: string,
  ): Promise<boolean> {
    const commits = await git("rev-list", `${deployed}..${tip}`);
    for (const sha of commits.split("\n").filter(Boolean)) {
      if (!(await isAddonCommit(sha))) return false;
    }
    return true;
  }

  /**
   * Replace the Add-on-managed paths in `dir` with the Add-on's own: the SDK
   * from the image, the generated types from typegen, and tsconfig.json.
   */
  async function writeManagedPaths(dir: string): Promise<void> {
    for (const path of MANAGED_PATHS) {
      await Deno.remove(`${dir}/${path}`, { recursive: true }).catch(
        ignoreNotFound,
      );
    }
    await copySdk(config.sdkSourceDir, `${dir}/sdk`);
    if (await exists(config.generatedTypesFile)) {
      await Deno.mkdir(`${dir}/sdk/generated`, { recursive: true });
      await Deno.copyFile(
        config.generatedTypesFile,
        `${dir}/sdk/generated/mod.ts`,
      );
    }
    await writeJson(`${dir}/tsconfig.json`, buildTsConfig({}));
  }

  /** The names of every branch in the Automation repository. */
  async function listBranches(url: string): Promise<string[]> {
    const heads = await git("ls-remote", "--heads", url);
    return heads.split("\n").filter(Boolean).map((line) =>
      splitOnce(line, "\t")[1].replace(/^refs\/heads\//, "")
    );
  }

  /** The branch tip, fetched; undefined if the branch doesn't exist. */
  async function fetchTipIfPresent(
    url: string,
  ): Promise<string | undefined> {
    return (await listBranches(url)).includes(config.branch)
      ? await fetchTip(url)
      : undefined;
  }

  /**
   * Commit files from `sourceDir` on top of `parent`, signed by the Add-on
   * as TypeHass. With `paths`, only those paths change and everything else
   * is kept from `parent`; without, the commit holds all of `sourceDir`
   * (`.gitignore` respected). With no `parent`, it's a root commit. Returns
   * undefined when the result would be identical to `parent`.
   */
  async function commitAsAddon(options: {
    parent: string | undefined;
    sourceDir: string;
    paths?: string[];
    message: string;
  }): Promise<string | undefined> {
    const { parent, sourceDir, paths } = options;
    const env = {
      ...gitEnv,
      GIT_INDEX_FILE: `${config.dataDir}/commit.index`,
      GIT_AUTHOR_NAME: ADDON_IDENTITY.name,
      GIT_AUTHOR_EMAIL: ADDON_IDENTITY.email,
      GIT_COMMITTER_NAME: ADDON_IDENTITY.name,
      GIT_COMMITTER_EMAIL: ADDON_IDENTITY.email,
    };
    // Run from inside the work tree so pathspecs resolve against it.
    const indexGit = (...args: string[]) =>
      run("git", [
        `--git-dir=${repoDir}`,
        `--work-tree=${sourceDir}`,
        ...args,
      ], { env, cwd: sourceDir });

    await Deno.remove(env.GIT_INDEX_FILE).catch(ignoreNotFound);
    await indexGit("read-tree", ...(parent ? [parent] : ["--empty"]));
    if (paths) {
      await indexGit(
        "rm",
        "-r",
        "-q",
        "-f",
        "--cached",
        "--ignore-unmatch",
        "--",
        ...paths,
      );
      const present = [];
      for (const path of paths) {
        if (await exists(`${sourceDir}/${path}`)) present.push(path);
      }
      if (present.length > 0) await indexGit("add", "-f", "--", ...present);
    } else {
      await indexGit("add", "-A");
    }
    const tree = await indexGit("write-tree");
    await Deno.remove(env.GIT_INDEX_FILE).catch(ignoreNotFound);

    if (parent && tree === await git("rev-parse", `${parent}^{tree}`)) {
      return undefined;
    }
    return await indexGit(
      "-c",
      "gpg.format=ssh",
      "-c",
      `user.signingkey=${config.keyFile}`,
      "commit-tree",
      "-S",
      ...(parent ? ["-p", parent] : []),
      "-m",
      options.message,
      tree,
    );
  }

  /**
   * Commit as the Add-on (see `commitAsAddon`) on top of the branch tip and
   * push. If a push lands in between, fetch and build the commit again on
   * the new tip, up to PUSH_ATTEMPTS times, so neither side is lost.
   * `parent` is undefined when the branch doesn't exist yet. Returns the
   * pushed commit, or undefined when there was nothing to commit.
   */
  async function commitAndPush(
    url: string,
    build: (parent: string | undefined) => Promise<string | undefined>,
  ): Promise<string | undefined> {
    for (let attempt = 1;; attempt++) {
      const commit = await build(await fetchTipIfPresent(url));
      if (!commit) return undefined;
      try {
        await git(
          "push",
          "-q",
          url,
          `${commit}:refs/heads/${config.branch}`,
        );
        return commit;
      } catch (error) {
        if (attempt >= PUSH_ATTEMPTS) throw error;
        logger.info(
          `Push of ${commit} was rejected; fetching and retrying (${attempt}/${PUSH_ATTEMPTS})`,
          errorMessage(error),
        );
      }
    }
  }

  /**
   * Publish the Add-on's SDK, generated types and tsconfig.json: when they
   * differ from the branch tip, commit only those paths, signed by the
   * Add-on, and push. Never deploys anything. Does nothing while the branch
   * doesn't exist.
   */
  async function publishManagedPaths(): Promise<void> {
    if (!configured || repositoryUrl === undefined) return;
    const url = repositoryUrl;
    await prepare();
    const sourceDir = `${config.dataDir}/publish`;
    await Deno.remove(sourceDir, { recursive: true }).catch(ignoreNotFound);
    await Deno.mkdir(sourceDir, { recursive: true });
    try {
      await writeManagedPaths(sourceDir);
      let branchMissing = false;
      const commit = await commitAndPush(url, (parent) => {
        branchMissing = parent === undefined;
        return parent === undefined
          ? Promise.resolve(undefined)
          : commitAsAddon({
            parent,
            sourceDir,
            paths: MANAGED_PATHS,
            message: "chore(typehass): publish the SDK and generated types",
          });
      });
      if (branchMissing) {
        logger.info(
          `Branch ${config.branch} doesn't exist yet; nothing to publish to`,
        );
      } else if (commit) {
        logger.info(`Published the SDK and generated types as ${commit}`);
      }
    } finally {
      await Deno.remove(sourceDir, { recursive: true }).catch(ignoreNotFound);
    }
  }

  /**
   * Check out `tip` into staging with the Add-on's managed paths laid over it.
   * Returns why the commit can't be staged, if it can't. Nothing here follows
   * a symbolic link from the commit out of the staging directory.
   */
  async function stage(tip: string): Promise<string | undefined> {
    await Deno.remove(stagingDir, { recursive: true }).catch(ignoreNotFound);
    await Deno.mkdir(stagingDir, { recursive: true });
    await git(
      `--work-tree=${stagingDir}`,
      "checkout",
      "-q",
      "-f",
      tip,
      "--",
      ".",
    );

    // Managed paths are removed (a link itself, never its target) and written
    // afresh, so they can't be links either.
    await writeManagedPaths(stagingDir);
    const stagedDenoJson = `${stagingDir}/${DENO_JSON}`;
    const denoJson = await Deno.lstat(stagedDenoJson).catch(() => undefined);
    if (denoJson?.isSymlink) {
      return `${DENO_JSON} is a symbolic link; commit it as a regular file`;
    }
    if (denoJson && !denoJson.isFile) {
      return `${DENO_JSON} is not a regular file`;
    }
    await Deno.writeTextFile(
      stagedDenoJson,
      mergedDenoJson(
        denoJson ? await Deno.readTextFile(stagedDenoJson) : "",
      ),
    );
    return undefined;
  }

  /**
   * Type-check the staged entrypoint. Dependencies declared in the staged
   * deno.json land in the Add-on's DENO_DIR, so the running Add-on finds them
   * without reaching a registry.
   */
  async function check(): Promise<{ ok: boolean; output: string }> {
    const output = await new Deno.Command(Deno.execPath(), {
      args: [
        "check",
        "--no-lock",
        `--config=${stagingDir}/deno.json`,
        `${stagingDir}/${ENTRYPOINT}`,
      ],
      cwd: stagingDir,
      env: { DENO_DIR: config.denoDir, NO_COLOR: "1" },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    const decoder = new TextDecoder();
    return {
      ok: output.success,
      output: decoder.decode(output.stdout) + decoder.decode(output.stderr),
    };
  }

  /**
   * Record `commit` as deployed, and keep it reachable in the Add-on's local
   * repository so `git gc` never prunes it while it's the baseline.
   */
  async function recordDeployed(commit: string): Promise<void> {
    await git("update-ref", DEPLOYED_REF, commit);
    await writeJson(stateFile, { deployedCommit: commit });
  }

  /** Whether the Add-on's local repository holds commit `sha`. */
  async function hasCommit(sha: string): Promise<boolean> {
    try {
      await git("cat-file", "-e", `${sha}^{commit}`);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Files in the Automation project that differ from the tree `deployed`
   * put there: edited, added or deleted on Home Assistant since. The
   * Add-on-managed paths are left out, and `deno.json` is compared with the
   * merged one the deploy wrote, since the Add-on changes both itself.
   */
  async function findEditsOnHomeAssistant(
    deployed: string,
  ): Promise<DiscardedEdit[]> {
    const expected = new Map<string, string>();
    const listing = await git("ls-tree", "-r", "-z", deployed);
    for (const entry of listing.split("\0").filter(Boolean)) {
      const [meta, path] = splitOnce(entry, "\t");
      const [mode, , hash] = meta.split(" ");
      if (isManaged(path) || path === DENO_JSON) continue;
      if (mode === "100644" || mode === "100755") expected.set(path, hash);
    }

    const actualPaths = (await listFiles(config.projectDir)).filter((path) =>
      !isManaged(path) && path !== DENO_JSON
    );
    const actualHashes = actualPaths.length === 0 ? [] : (await run("git", [
      "-C",
      repoDir,
      "hash-object",
      "--no-filters",
      "--stdin-paths",
    ], {
      env: gitEnv,
      stdin: actualPaths.map((path) => `${config.projectDir}/${path}\n`)
        .join(""),
    })).split("\n");

    const edits: DiscardedEdit[] = [];
    actualPaths.forEach((path, i) => {
      const hash = expected.get(path);
      if (hash === undefined) edits.push({ path, change: "added" });
      else if (hash !== actualHashes[i]) edits.push({ path, change: "edited" });
      expected.delete(path);
    });
    for (const path of expected.keys()) {
      edits.push({ path, change: "deleted" });
    }

    const committedDenoJson = await git("show", `${deployed}:${DENO_JSON}`)
      .catch(() => "");
    const actualDenoJson = await Deno.readTextFile(
      `${config.projectDir}/${DENO_JSON}`,
    ).catch(() => undefined);
    if (actualDenoJson === undefined) {
      edits.push({ path: DENO_JSON, change: "deleted" });
    } else if (actualDenoJson !== mergedDenoJson(committedDenoJson)) {
      edits.push({ path: DENO_JSON, change: "edited" });
    }

    return edits.sort((a, b) => a.path.localeCompare(b.path));
  }

  /**
   * Files in the Automation project that mirroring the staged commit
   * overwrites or deletes, for a deploy with no last deploy to compare with.
   * The Add-on-managed paths and `deno.json` are left out, as in
   * `findEditsOnHomeAssistant`. Only regular files are read, on both sides.
   */
  async function findFilesReplaced(): Promise<DiscardedEdit[]> {
    const staged = new Set(await listFiles(stagingDir));
    const edits: DiscardedEdit[] = [];
    for (const path of await listFiles(config.projectDir)) {
      if (isManaged(path) || path === DENO_JSON) continue;
      if (!staged.has(path)) {
        edits.push({ path, change: "deleted" });
      } else if (
        !bytesEqual(
          await Deno.readFile(`${config.projectDir}/${path}`),
          await Deno.readFile(`${stagingDir}/${path}`),
        )
      ) {
        edits.push({ path, change: "overwritten" });
      }
    }
    return edits.sort((a, b) => a.path.localeCompare(b.path));
  }

  /**
   * Seed the branch of the empty Automation repository: commit the Automation
   * project as it is on Home Assistant, managed paths included, as a root
   * commit signed by the Add-on, push it and record it as deployed. It's
   * already what runs, so nothing is verified, checked or restarted. If
   * someone else creates the branch first, that tip is returned unseeded
   * and deploys under the normal rules. Returns the branch tip and whether
   * it is the seed.
   */
  async function seed(
    url: string,
  ): Promise<{ tip: string; seeded: boolean }> {
    const commit = await commitAndPush(
      url,
      (parent) =>
        parent === undefined
          ? commitAsAddon({
            parent: undefined,
            sourceDir: config.projectDir,
            message:
              "chore(typehass): seed the Automation repository from Home Assistant",
          })
          : Promise.resolve(undefined),
    );
    if (commit === undefined) {
      return { tip: await fetchTip(url), seeded: false };
    }
    await recordDeployed(commit);
    logger.info(
      `Seeded branch ${config.branch} with the Automation project as ${commit}`,
    );
    await fetchTip(url);
    return { tip: commit, seeded: true };
  }

  /**
   * Set the deploy sensor, and raise the deploy notification with `message`,
   * or dismiss it when there is none.
   */
  async function report(
    update: DeployStateUpdate,
    message?: string,
  ): Promise<void> {
    shownState = update;
    await ha.setDeployState(update);
    if (message === undefined) await ha.clearNotification();
    else await ha.raiseNotification({ message });
  }

  /**
   * Report `ok` for `deployed`, unless the running Automation project failed
   * to load: that stays `load_failed` until a deploy restarts it.
   */
  async function reportOk(
    deployed: string | undefined,
    detail: string,
  ): Promise<void> {
    if (loadFailure !== undefined) {
      return await reportLoadFailed(deployed, loadFailure);
    }
    await report({ state: "ok", deployedCommit: deployed, detail });
  }

  async function reportNotConfigured(): Promise<void> {
    await prepare();
    const publicKey = await readPublicKey(config.keyFile);
    const missing = repositoryUrl === undefined
      ? "No Automation repository is configured"
      : "No allowed signers are listed";
    logger.warn(
      `${missing}; no automations run. Add this public key to the Automation repository as a deploy key with write access: ${publicKey}`,
    );
    await report(
      { state: "not_configured", detail: `${missing}.` },
      notConfiguredMessage(missing, publicKey),
    );
  }

  async function reportLoadFailed(
    deployed: string | undefined,
    error: string,
  ): Promise<void> {
    const commit = deployed ?? "the Automation project";
    await report(
      {
        state: "load_failed",
        deployedCommit: deployed,
        detail: `Failed to load ${commit}: ${error}`,
      },
      `\`${commit}\` failed to load, so no automations are running.\n\n${
        codeBlock(error)
      }\n\nPush a fixed, signed commit to deploy it.`,
    );
  }

  /** Whether `ancestor` is reachable from `commit`. */
  async function isAncestor(
    ancestor: string,
    commit: string,
  ): Promise<boolean> {
    try {
      await git("merge-base", "--is-ancestor", ancestor, commit);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The branch tip, fetched, and whether it is a seed made just now. Seeds
   * only an Automation repository with no branches at all, and only while
   * nothing was ever deployed; any other missing branch is an error.
   */
  async function fetchBranch(
    url: string,
    deployed: string | undefined,
  ): Promise<{ tip: string; seeded: boolean }> {
    const branches = await listBranches(url);
    if (branches.includes(config.branch)) {
      return { tip: await fetchTip(url), seeded: false };
    }
    if (branches.length === 0 && deployed === undefined) {
      return await seed(url);
    }
    throw new Error(
      `Branch ${config.branch} doesn't exist in the Automation repository`,
    );
  }

  /**
   * Fetch the branch and deploy its tip if it's new and passes every check.
   * A poll skips a tip it already refused (see `refusal`); a deploy request
   * processes it again.
   */
  async function fetchAndDeploy(
    request: DeployRequest,
    trigger: "poll" | "request",
  ): Promise<void> {
    if (!configured || repositoryUrl === undefined) {
      return await reportNotConfigured();
    }
    await prepare();
    const deployed = await readDeployedCommit(stateFile);
    let fetched: { tip: string; seeded: boolean };
    try {
      fetched = await fetchBranch(repositoryUrl, deployed);
    } catch (error) {
      const detail = `Couldn't fetch the Automation repository: ${
        errorMessage(error)
      }`;
      logger.warn(detail);
      fetchFailed = true;
      await report(
        { state: "fetch_failed", deployedCommit: deployed, detail },
        `Couldn't fetch branch \`${config.branch}\` of the Automation repository. The previous deploy keeps running.\n\n${
          codeBlock(errorMessage(error))
        }`,
      );
      return;
    }
    const { tip, seeded } = fetched;
    const recovered = fetchFailed;
    fetchFailed = false;

    if (seeded) {
      return await reportOk(
        tip,
        `Seeded the Automation repository with ${tip}`,
      );
    }
    if (tip === deployed) {
      // Nothing new. Clear what a failed fetch or a refused tip left showing.
      if (recovered || refusal !== undefined) {
        refusal = undefined;
        await reportOk(deployed, `Deployed ${deployed}`);
      }
      return;
    }
    if (trigger === "poll" && refusal?.tip === tip) {
      if (shownState !== refusal.update) {
        await report(refusal.update, refusal.message);
      }
      return;
    }
    refusal = undefined;
    await deployTip(request, deployed, tip);
  }

  /** Verify, check and deploy `tip`, which isn't the deployed commit. */
  async function deployTip(
    request: DeployRequest,
    deployed: string | undefined,
    tip: string,
  ): Promise<void> {
    /** Refuse `tip`: the previous deploy keeps running. */
    async function refuse(
      state: DeployState,
      detail: string,
      message: string,
    ): Promise<void> {
      logger.warn(`Refused ${tip}: ${detail}`);
      refusal = {
        tip,
        update: {
          state,
          deployedCommit: deployed,
          candidateCommit: tip,
          detail,
        },
        message,
      };
      await report(refusal.update, message);
    }

    // What the tip is verified from: the last deploy, unless there is none or
    // the history since was rewritten and the rewrite accepted.
    let baseline = deployed;
    const deployedKnown = deployed !== undefined && await hasCommit(deployed);
    if (deployed && !(deployedKnown && await isAncestor(deployed, tip))) {
      if (!request.acceptHistoryRewrite) {
        return await refuse(
          "history_rewritten",
          deployedKnown
            ? `The last deployed commit ${deployed} is not an ancestor of ${tip}`
            : `The last deployed commit ${deployed} is missing from the Add-on's copy of the Automation repository, so ${tip} can't be verified from it`,
          `Refused to deploy \`${tip}\`: the history of branch \`${config.branch}\` was rewritten since \`${deployed}\` was deployed, by a force-push or a reset to an older commit. The previous deploy keeps running.\n\nTo deploy it anyway, fire the \`typehass_deploy\` event (for example from Developer Tools > Events) with this event data:\n\n\`\`\`json\n{"accept_history_rewrite": true}\n\`\`\`\n\nThe tip must then be signed by one of the allowed signers, apart from the Add-on's own commits on top of it.`,
        );
      }
      logger.info(`Rewritten history accepted; verifying ${tip} from scratch`);
      baseline = undefined;
    }

    const unsigned = await findUnsignedCommit(baseline, tip);
    if (unsigned) {
      return await refuse(
        "unsigned_commit",
        unsigned,
        `Refused to deploy \`${tip}\`. ${unsigned}.\n\n${
          baseline
            ? "Every commit since the last deploy must be signed by one of the allowed signers in the Add-on's options."
            : "Apart from the Add-on's own commits on top of it, the tip must be signed by one of the allowed signers in the Add-on's options."
        }`,
      );
    }

    // Only the Add-on's own commits since the deploy: the user's code is
    // what's already running, so move the baseline without a restart.
    if (baseline && await onlyAddonCommitsSince(baseline, tip)) {
      await recordDeployed(tip);
      logger.debug(`Only Add-on commits up to ${tip}; nothing to deploy`);
      return;
    }

    const unstageable = await stage(tip);
    if (unstageable) {
      return await refuse(
        "check_failed",
        `Commit ${tip} can't be deployed: ${unstageable}`,
        `Refused to deploy \`${tip}\`: ${unstageable}. The previous deploy keeps running.`,
      );
    }
    const result = await check();
    if (!result.ok) {
      logger.warn(`deno check output for ${tip}`, result.output);
      return await refuse(
        "check_failed",
        `deno check failed for ${tip}`,
        `Refused to deploy \`${tip}\` because \`deno check ${ENTRYPOINT}\` failed. The previous deploy keeps running.\n\n${
          codeBlock(result.output)
        }`,
      );
    }

    // Without a deploy to compare with, every file the deploy overwrites or
    // deletes counts as discarded.
    const discarded = deployed && deployedKnown
      ? await findEditsOnHomeAssistant(deployed)
      : await findFilesReplaced();
    await mirror(stagingDir, config.projectDir);
    await Deno.remove(stagingDir, { recursive: true });
    if (discarded.length > 0) {
      logger.warn(
        `Discarded edits made on Home Assistant: ${
          discarded.map((edit) => edit.path).join(", ")
        }`,
      );
      await ha.raiseDiscardedEditsNotification(
        discardedEditsNotification(discarded, tip, !deployedKnown),
      );
    }
    await recordDeployed(tip);
    logger.info(`Deployed ${tip}; restarting`);
    // The restart loads the new commit; an earlier load failure is moot.
    loadFailure = undefined;
    await reportOk(tip, `Deployed ${tip}`);
    await ha.restart();
  }

  /** Run `task` after every queued one, so git work never overlaps. */
  function enqueue(task: () => Promise<void>): Promise<void> {
    const next = running.then(task);
    running = next.catch(() => {});
    return next;
  }

  /** Run one fetch-and-deploy, never two at once. */
  function deployNow(request: DeployRequest = {}): Promise<void> {
    return enqueue(() => fetchAndDeploy(request, "request"));
  }

  /** Log a failed background deploy; nothing else would see it. */
  function logFailure(deploy: Promise<void>): Promise<void> {
    return deploy.catch((error) =>
      logger.error("Automation deploy failed", errorMessage(error))
    );
  }

  function poll(): Promise<void> {
    return logFailure(enqueue(() => fetchAndDeploy({}, "poll")));
  }

  function publish(): Promise<void> {
    return enqueue(publishManagedPaths).catch((error) =>
      logger.error(
        "Publishing the SDK and generated types failed",
        errorMessage(error),
      )
    );
  }

  async function reportLoadResult(result: LoadResult): Promise<void> {
    // Nothing may run while not configured; keep the setup notification.
    if (!configured) return;
    const deployed = await readDeployedCommit(stateFile);
    const commit = deployed ?? "the Automation project";
    if (result.ok) {
      loadFailure = undefined;
      return await reportOk(deployed, `Loaded ${commit}`);
    }

    const error = errorMessage(result.error);
    logger.error(`Failed to load ${commit}`, error);
    loadFailure = error;
    await reportLoadFailed(deployed, error);
  }

  return {
    configured,
    async start() {
      if (timer !== undefined) return;
      const startup = Promise.all([publish(), poll()]);
      if (configured) {
        if (!subscribed) {
          subscribed = true;
          ha.onDeployRequest((eventData) => {
            if (timer === undefined) return Promise.resolve();
            logger.info("Deploy requested from Home Assistant");
            return logFailure(deployNow(toDeployRequest(eventData)));
          });
          config.onTypesRegenerated?.(() =>
            timer === undefined ? Promise.resolve() : publish()
          );
        }
        timer = setInterval(poll, config.pollIntervalSeconds * 1000);
      }
      await startup;
    },
    async stop() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      await running;
    },
    deployNow,
    reportLoadResult,
  };
}

function notConfiguredMessage(missing: string, publicKey: string): string {
  return [
    `${missing}, so TypeHass runs no automations. To set up the Automation repository:`,
    "",
    "1. Create an empty, private git repository.",
    "2. Add this public key to it as a deploy key with write access:",
    "",
    "   ```",
    `   ${publicKey}`,
    "   ```",
    "",
    "3. In the Add-on's options, set `repository_url` to the repository's SSH URL and list your own SSH signing public key under `allowed_signers`.",
    "4. Restart the Add-on.",
  ].join("\n");
}

/**
 * The deploy request in a `typehass_deploy` event's data. Only a literal
 * `true` accepts a history rewrite; anything else is ignored.
 */
function toDeployRequest(eventData: unknown): DeployRequest {
  const data = typeof eventData === "object" && eventData !== null
    ? eventData as Record<string, unknown>
    : {};
  return data.accept_history_rewrite === true
    ? { acceptHistoryRewrite: true }
    : {};
}

/**
 * Make `targetDir` match `sourceDir`: copy every regular file and delete
 * anything not in the source, except the Add-on-managed paths. Symlinks from
 * the commit are never followed or copied, and symlinks in the target are
 * deleted rather than written through.
 */
async function mirror(sourceDir: string, targetDir: string): Promise<void> {
  await deleteMissing(sourceDir, targetDir, "");
  await copyFiles(sourceDir, targetDir);
}

async function deleteMissing(
  sourceDir: string,
  targetDir: string,
  prefix: string,
): Promise<void> {
  for await (const entry of Deno.readDir(`${targetDir}/${prefix}`)) {
    const path = `${prefix}${entry.name}`;
    if (MANAGED_PATHS.includes(path) && !entry.isSymlink) continue;
    const source = await Deno.lstat(`${sourceDir}/${path}`).catch(() => null);

    if (entry.isDirectory && source?.isDirectory) {
      await deleteMissing(sourceDir, targetDir, `${path}/`);
    } else if (
      !source || source.isSymlink || entry.isSymlink ||
      source.isDirectory !== entry.isDirectory
    ) {
      await Deno.remove(`${targetDir}/${path}`, { recursive: true });
    }
  }
}

async function copyFiles(sourceDir: string, targetDir: string): Promise<void> {
  await Deno.mkdir(targetDir, { recursive: true });
  for await (const entry of Deno.readDir(sourceDir)) {
    const source = `${sourceDir}/${entry.name}`;
    const target = `${targetDir}/${entry.name}`;
    if (entry.isDirectory) {
      await copyFiles(source, target);
    } else if (entry.isFile) {
      await Deno.copyFile(source, target);
    }
  }
}

function isManaged(path: string): boolean {
  return MANAGED_PATHS.some((managed) =>
    path === managed || path.startsWith(`${managed}/`)
  );
}

/**
 * The deno.json a deploy writes for a committed one (`""` for none): the
 * commit's config with the `typehass*` imports merged in.
 */
function mergedDenoJson(committed: string): string {
  let config: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(committed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      config = parsed;
    }
  } catch {
    // Missing or invalid: the deploy writes the typehass imports alone.
  }
  return `${JSON.stringify(mergeTypehassImports(config), null, 2)}\n`;
}

function discardedEditsNotification(
  edits: DiscardedEdit[],
  tip: string,
  withoutBaseline: boolean,
): DeployNotification {
  const list = edits.map((edit) => `- \`${edit.path}\` (${edit.change})`)
    .join("\n");
  const intro = withoutBaseline
    ? `Deploying \`${tip}\` replaced these files, which were in the Automation project on Home Assistant and differ from the commit:`
    : `Deploying \`${tip}\` replaced these files, which had been changed on Home Assistant since the last deploy:`;
  return {
    message:
      `${intro}\n\n${list}\n\nThe Automation repository is the only source of truth for the Automation project. Make the change there instead.`,
  };
}

/** Every regular file under `dir`, relative to it. Symlinks are skipped. */
async function listFiles(dir: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for await (const entry of Deno.readDir(`${dir}/${prefix}`)) {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory) files.push(...await listFiles(dir, `${path}/`));
    else if (entry.isFile) files.push(path);
  }
  return files;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function splitOnce(text: string, separator: string): [string, string] {
  const at = text.indexOf(separator);
  return [text.slice(0, at), text.slice(at + separator.length)];
}

/**
 * The git allowed-signers file for the configured keys. The Add-on's own key
 * is left out even if listed, so it can never approve a deploy.
 */
function allowedSignersFile(
  allowedSigners: string[],
  ownKey: string | undefined,
): string {
  return allowedSigners
    .map(keyOf)
    .filter((key) => key !== undefined && key !== ownKey)
    .map((key) => `allowed ${key}\n`)
    .join("");
}

/** `<type> <base64>` of a public key line, without the comment. */
function keyOf(publicKey: string): string | undefined {
  const [type, base64] = publicKey.trim().split(/\s+/);
  return type && base64 ? `${type} ${base64}` : undefined;
}

async function readDeployedCommit(
  stateFile: string,
): Promise<string | undefined> {
  const state = await readExistingJsonConfig(stateFile);
  return typeof state.deployedCommit === "string"
    ? state.deployedCommit
    : undefined;
}

async function generateKey(keyFile: string): Promise<void> {
  await Deno.mkdir(keyFile.slice(0, keyFile.lastIndexOf("/")), {
    recursive: true,
  });
  await run("ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    "",
    "-C",
    "typehass",
    "-f",
    keyFile,
  ]);
}

async function readPublicKey(keyFile: string): Promise<string> {
  return (await Deno.readTextFile(`${keyFile}.pub`)).trim();
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await Deno.writeTextFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function run(
  command: string,
  args: string[],
  options: { env?: Record<string, string>; stdin?: string; cwd?: string } = {},
): Promise<string> {
  const child = new Deno.Command(command, {
    args,
    env: options.env,
    cwd: options.cwd,
    stdin: options.stdin === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  if (options.stdin !== undefined) {
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(options.stdin));
    await writer.close();
  }
  const output = await child.output();
  const decoder = new TextDecoder();
  if (!output.success) {
    throw new Error(
      `${command} ${args.join(" ")} failed: ${
        decoder.decode(output.stderr).trim()
      }`,
    );
  }
  return decoder.decode(output.stdout).trim();
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.lstat(path);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

function ignoreNotFound(error: unknown): void {
  if (!(error instanceof Deno.errors.NotFound)) throw error;
}

/** A Markdown code block that the text can't break out of. */
function codeBlock(text: string): string {
  const longestFence = Math.max(
    2,
    ...(text.match(/`+/g) ?? []).map((fence) => fence.length),
  );
  const fence = "`".repeat(longestFence + 1);
  return `${fence}\n${text.trim()}\n${fence}`;
}

import {
  ATTRIBUTES_FILE,
  AutomationRepository,
  createRepositoryEncryptionKey,
  createSshKey,
  type Files,
  isGitCryptCiphertext,
  type SshKey,
} from "../../automation_deploy/test/fixtures.ts";

export const SETUP_GUIDE = new URL("../../../DOCS.md", import.meta.url).pathname;

export const SETUP_SCRIPT_MARKER = "<!-- clone-guard-setup-script -->";

const HERMETIC_GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
};

export type CommandResult = {
  success: boolean;
  stdout: string;
  stderr: string;
};

type RunOptions = { cwd?: string; stdin?: Uint8Array; env?: Record<string, string> };

async function run(
  command: string,
  args: string[],
  options: RunOptions = {},
): Promise<CommandResult & { bytes: Uint8Array }> {
  const child = new Deno.Command(command, {
    args,
    cwd: options.cwd,
    env: { ...HERMETIC_GIT_ENV, ...options.env },
    stdin: options.stdin === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  if (options.stdin !== undefined) {
    const writer = child.stdin.getWriter();
    await writer.write(options.stdin);
    await writer.close();
  }
  const output = await child.output();
  const decoder = new TextDecoder();
  return {
    success: output.success,
    stdout: decoder.decode(output.stdout).trim(),
    stderr: decoder.decode(output.stderr),
    bytes: output.stdout,
  };
}

async function runOrThrow(
  command: string,
  args: string[],
  options: RunOptions = {},
): Promise<CommandResult & { bytes: Uint8Array }> {
  const result = await run(command, args, options);
  if (!result.success) {
    throw new Error(`${command} ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result;
}

export async function findOnPath(name: string): Promise<string> {
  for (const dir of (Deno.env.get("PATH") ?? "").split(":")) {
    const candidate = `${dir}/${name}`;
    if (await Deno.stat(candidate).then((stat) => stat.isFile, () => false)) return candidate;
  }
  throw new Error(`${name} isn't on PATH`);
}

export async function setupScript(): Promise<string> {
  const guide = await Deno.readTextFile(SETUP_GUIDE);
  const sections = guide.split(SETUP_SCRIPT_MARKER);
  if (sections.length !== 2) {
    throw new Error(`${SETUP_GUIDE} must contain ${SETUP_SCRIPT_MARKER} exactly once`);
  }
  const block = sections[1].match(/^\s*```sh\n([\s\S]*?)\n```/);
  if (!block) {
    throw new Error(`${SETUP_SCRIPT_MARKER} must be followed by a \`\`\`sh code block`);
  }
  return `${block[1]}\n`;
}

export type HostKeys = {
  user: SshKey;
  addonSigning: SshKey;
  attacker: SshKey;
};

export class GitHost {
  private constructor(
    readonly dir: string,
    readonly repository: AutomationRepository,
    readonly keys: HostKeys,
  ) {}

  static async create(dir: string, seed: Files = { "main.ts": "export const seeded = true;\n" }): Promise<GitHost> {
    const [encryptionKey, user, addonSigning, attacker] = await Promise.all([
      createRepositoryEncryptionKey(`${dir}/keys/typehass-repository.key`),
      createSshKey(`${dir}/keys`, "user", "mldsa44-ed25519"),
      createSshKey(`${dir}/keys`, "addon-signing", "mldsa44-ed25519"),
      createSshKey(`${dir}/keys`, "attacker", "mldsa44-ed25519"),
    ]);
    const repository = await AutomationRepository.create(`${dir}/host`, encryptionKey);
    await repository.commitAndPush(seed, { message: "Seed", signWith: addonSigning });
    return new GitHost(dir, repository, { user, addonSigning, attacker });
  }

  async pushFromAnotherMachine(files: Files, signWith: SshKey): Promise<string> {
    await this.repository.git("fetch", "-q", "origin");
    await this.repository.git("reset", "-q", "--hard", `origin/${this.repository.branch}`);
    return await this.repository.commitAndPush(files, { signWith });
  }

  async rewriteFromAnotherMachine(base: string, files: Files, signWith: SshKey): Promise<string> {
    await this.repository.git("fetch", "-q", "origin");
    await this.repository.git("reset", "-q", "--hard", base);
    return await this.repository.commitAndPush(files, { signWith });
  }

  async resetBranch(sha: string): Promise<void> {
    await this.repository.remoteGit("update-ref", `refs/heads/${this.repository.branch}`, sha);
  }

  get url(): string {
    return this.repository.url;
  }

  tip(): Promise<string> {
    return this.repository.remoteGit("rev-parse", this.repository.branch);
  }

  async injectCommit(files: Record<string, string | Uint8Array>, signWith?: SshKey): Promise<string> {
    const env = { GIT_INDEX_FILE: `${this.dir}/host-index` };
    const git = async (args: string[], stdin?: Uint8Array) =>
      (await runOrThrow("git", ["--git-dir", this.repository.remoteDir, ...args], { env, stdin })).stdout;
    const parent = await this.tip();
    await git(["read-tree", parent]);
    for (const [path, content] of Object.entries(files)) {
      const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
      const blob = await git(["hash-object", "-w", "--stdin"], bytes);
      await git(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`]);
    }
    const tree = await git(["write-tree"]);
    const signing = signWith ? ["-c", "gpg.format=ssh", "-c", `user.signingkey=${signWith.privateKeyFile}`] : [];
    const commit = await git([
      "-c",
      "user.name=Git Host",
      "-c",
      "user.email=host@test",
      ...signing,
      "commit-tree",
      ...(signWith ? ["-S"] : []),
      tree,
      "-p",
      parent,
      "-m",
      "Update automations",
    ]);
    await git(["update-ref", `refs/heads/${this.repository.branch}`, commit, parent]);
    await Deno.remove(env.GIT_INDEX_FILE);
    return commit;
  }

  async plaintextPaths(): Promise<string[]> {
    const listing = await this.repository.remoteGit("rev-list", "--objects", "--all");
    const plaintext = new Set<string>();
    for (const line of listing.split("\n").filter(Boolean)) {
      const [sha, ...rest] = line.split(" ");
      const path = rest.join(" ");
      if (path === "" || path === ATTRIBUTES_FILE) continue;
      const type = await this.repository.remoteGit("cat-file", "-t", sha);
      if (type !== "blob") continue;
      const blob = await runOrThrow("git", ["--git-dir", this.repository.remoteDir, "cat-file", "blob", sha]);
      if (!isGitCryptCiphertext(blob.bytes)) plaintext.add(path);
    }
    return [...plaintext].sort();
  }

  async clone(name: string, options: { unlock: boolean } = { unlock: true }): Promise<UserClone> {
    const dir = `${this.dir}/${name}`;
    await runOrThrow("git", ["clone", "-q", this.url, dir]);
    const clone = new UserClone(dir, this);
    await clone.git("config", "user.name", "Automation Author");
    await clone.git("config", "user.email", "author@test");
    await clone.git("config", "gpg.format", "ssh");
    await clone.git("config", "user.signingkey", this.keys.user.privateKeyFile);
    await clone.git("config", "commit.gpgsign", "true");
    if (options.unlock) {
      await runOrThrow("git-crypt", ["unlock", this.repository.encryptionKey.file], { cwd: dir });
    }
    return clone;
  }
}

export class UserClone {
  readonly branch = "main";

  constructor(readonly dir: string, readonly host: GitHost) {}

  async tryInstallCloneGuard(): Promise<CommandResult> {
    return await run("sh", ["-s"], {
      cwd: this.dir,
      stdin: new TextEncoder().encode(await setupScript()),
      env: {
        TYPEHASS_ALLOWED_SIGNERS: this.host.keys.user.publicKey,
        TYPEHASS_ADDON_SIGNING_KEY: this.host.keys.addonSigning.publicKey,
      },
    });
  }

  async installCloneGuard(): Promise<void> {
    const installed = await this.tryInstallCloneGuard();
    if (!installed.success) throw new Error(`the Clone guard setup script failed: ${installed.stderr}`);
  }

  tryGit(...args: string[]): Promise<CommandResult> {
    return run("git", args, { cwd: this.dir });
  }

  async pushWithPath(path: string): Promise<CommandResult> {
    return await run(await findOnPath("git"), ["push", "origin", `HEAD:${this.branch}`], {
      cwd: this.dir,
      env: { PATH: path },
    });
  }

  async git(...args: string[]): Promise<string> {
    return (await runOrThrow("git", args, { cwd: this.dir })).stdout;
  }

  async write(files: Files): Promise<void> {
    for (const [path, content] of Object.entries(files)) {
      const target = `${this.dir}/${path}`;
      await Deno.mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true });
      await Deno.writeTextFile(target, content);
    }
  }

  async commit(files: Files, message = "Update automations"): Promise<string> {
    await this.write(files);
    await this.git("add", "-A");
    await this.git("commit", "-q", "-m", message);
    return await this.git("rev-parse", "HEAD");
  }

  async commitRawBlob(path: string, bytes: Uint8Array, message = "Update automations"): Promise<string> {
    const blob = await runOrThrow("git", ["hash-object", "-w", "--no-filters", "--stdin"], {
      cwd: this.dir,
      stdin: bytes,
    });
    await this.git("update-index", "--add", "--cacheinfo", `100644,${blob.stdout},${path}`);
    await this.git("commit", "-q", "-m", message);
    return await this.git("rev-parse", "HEAD");
  }

  async commitSymlink(path: string, target: string, message = "Update automations"): Promise<string> {
    await Deno.symlink(target, `${this.dir}/${path}`);
    await this.git("add", path);
    await this.git("commit", "-q", "-m", message);
    return await this.git("rev-parse", "HEAD");
  }

  async storedBlob(path: string, ref = "HEAD"): Promise<Uint8Array> {
    return (await runOrThrow("git", ["cat-file", "blob", `${ref}:${path}`], { cwd: this.dir })).bytes;
  }

  push(): Promise<CommandResult> {
    return this.tryGit("push", "origin", `HEAD:${this.branch}`);
  }

  forcePush(): Promise<CommandResult> {
    return this.tryGit("push", "--force", "origin", `HEAD:${this.branch}`);
  }

  fetch(): Promise<CommandResult> {
    return this.tryGit("fetch", "origin");
  }

  remoteTrackingTip(): Promise<string> {
    return this.git("rev-parse", `refs/remotes/origin/${this.branch}`);
  }

  async pullRebase(): Promise<void> {
    await this.git("pull", "-q", "--rebase", "origin", this.branch);
  }
}

import { createLogger, type Logger } from "../../lib/ha_logger.ts";
import {
  ADDON_SIGNING_KEY,
  ADDON_TRANSPORT_KEY,
  type AutomationDeploy,
  type AutomationDeployConfig,
  type DeployNotification,
  type DeployStateUpdate,
  type HomeAssistantPort,
} from "../mod.ts";

export const SDK_SOURCE_DIR = new URL("../../lib", import.meta.url).pathname;

const HERMETIC_GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
};

async function exec(
  command: string,
  args: string[],
  options: { cwd?: string } = {},
): Promise<string> {
  const output = await new Deno.Command(command, {
    args,
    cwd: options.cwd,
    env: HERMETIC_GIT_ENV,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const decoder = new TextDecoder();

  if (!output.success) {
    throw new Error(
      `${command} ${args.join(" ")} failed: ${decoder.decode(output.stderr)}`,
    );
  }

  return decoder.decode(output.stdout).trim();
}

export type SshKey = {
  privateKeyFile: string;
  publicKey: string;
};

export type SshKeyType = "mldsa44-ed25519" | "ed25519" | "ecdsa" | "rsa";

export async function createSshKey(
  dir: string,
  name: string,
  type: SshKeyType = "ed25519",
): Promise<SshKey> {
  const privateKeyFile = `${dir}/${name}`;
  await Deno.mkdir(privateKeyFile.slice(0, privateKeyFile.lastIndexOf("/")), { recursive: true });
  await exec("ssh-keygen", [
    "-q",
    "-t",
    type,
    "-N",
    "",
    "-C",
    `${name}@test`,
    "-f",
    privateKeyFile,
  ]);

  return {
    privateKeyFile,
    publicKey: (await Deno.readTextFile(`${privateKeyFile}.pub`)).trim(),
  };
}

export const FIDO_PUBLIC_KEY =
  "sk-ssh-ed25519@openssh.com AAAAGnNrLXNzaC1lZDI1NTE5QG9wZW5zc2guY29tAAAAIGFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhAAAABHNzaDo= user@yubikey";

export type Files = Record<string, string>;

export type CommitOptions = {
  signWith?: SshKey;
  delete?: string[];
  symlinks?: Record<string, string>;
  message?: string;
};

export class AutomationRepository {
  readonly branch = "main";

  private constructor(
    readonly remoteDir: string,
    readonly workDir: string,
  ) {}

  static async create(dir: string): Promise<AutomationRepository> {
    const remoteDir = `${dir}/remote.git`;
    const workDir = `${dir}/work`;
    await exec("git", ["init", "-q", "--bare", "-b", "main", remoteDir]);
    await exec("git", ["init", "-q", "-b", "main", workDir]);
    const repository = new AutomationRepository(remoteDir, workDir);
    await repository.git("config", "user.name", "Automation Author");
    await repository.git("config", "user.email", "author@test");
    await repository.git("config", "gpg.format", "ssh");
    await repository.git("remote", "add", "origin", repository.url);
    return repository;
  }

  get url(): string {
    return `file://${this.remoteDir}`;
  }

  git(...args: string[]): Promise<string> {
    return exec("git", args, { cwd: this.workDir });
  }

  async commit(files: Files, options: CommitOptions = {}): Promise<string> {
    for (const [path, content] of Object.entries(files)) {
      const target = `${this.workDir}/${path}`;
      await Deno.mkdir(target.slice(0, target.lastIndexOf("/")), {
        recursive: true,
      });
      await Deno.writeTextFile(target, content);
    }

    for (const [path, target] of Object.entries(options.symlinks ?? {})) {
      await Deno.symlink(target, `${this.workDir}/${path}`);
    }

    for (const path of options.delete ?? []) {
      await Deno.remove(`${this.workDir}/${path}`, { recursive: true });
    }

    await this.git("add", "-A");
    await this.git(
      ...signingArgs(options.signWith),
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      options.message ?? "Update automations",
    );
    return await this.git("rev-parse", "HEAD");
  }

  async merge(branch: string, options: CommitOptions = {}): Promise<string> {
    await this.git(
      ...signingArgs(options.signWith),
      "merge",
      "-q",
      "--no-ff",
      "-m",
      options.message ?? `Merge ${branch}`,
      branch,
    );
    return await this.git("rev-parse", "HEAD");
  }

  async push(): Promise<void> {
    await this.git("push", "-q", "--force", "origin", `HEAD:${this.branch}`);
  }

  async pull(): Promise<void> {
    await this.git("pull", "-q", "--ff-only", "origin", this.branch);
  }

  remoteGit(...args: string[]): Promise<string> {
    return exec("git", ["--git-dir", this.remoteDir, ...args]);
  }

  async remoteLog(): Promise<string[]> {
    const log = await this.remoteGit("rev-list", this.branch);
    return log.split("\n").filter(Boolean);
  }

  async isSignedBy(sha: string, key: SshKey): Promise<boolean> {
    const signersFile = `${this.remoteDir}/test_signers`;
    const [type, base64] = key.publicKey.split(" ");
    await Deno.writeTextFile(signersFile, `signer ${type} ${base64}\n`);
    const status = await this.remoteGit(
      "-c",
      `gpg.ssh.allowedSignersFile=${signersFile}`,
      "log",
      "-1",
      "--format=%G?",
      sha,
    );
    return status === "G";
  }

  async changedPaths(sha: string): Promise<string[]> {
    const paths = await this.remoteGit(
      "diff-tree",
      "-r",
      "--no-commit-id",
      "--name-only",
      "--no-renames",
      `${sha}^`,
      sha,
    );
    return paths.split("\n").filter(Boolean).sort();
  }

  remoteFile(path: string, ref = this.branch): Promise<string> {
    return this.remoteGit("show", `${ref}:${path}`);
  }

  async pushDuringNextPush(): Promise<void> {
    const hook = `${this.remoteDir}/hooks/pre-receive`;
    await Deno.writeTextFile(
      hook,
      `#!/bin/sh
rm -f "$0"
cat >/dev/null
# A clean environment, or the hook's GIT_DIR and quarantine variables would
# point this push at the remote itself.
env -i PATH="$PATH" HOME="$HOME" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \\
  git -C '${this.workDir}' push -q origin 'HEAD:${this.branch}' >&2
`,
    );
    await Deno.chmod(hook, 0o755);
  }

  async commitAndPush(
    files: Files,
    options: CommitOptions = {},
  ): Promise<string> {
    const sha = await this.commit(files, options);
    await this.push();
    return sha;
  }
}

function signingArgs(key: SshKey | undefined): string[] {
  return key
    ? [
      "-c",
      `user.signingkey=${key.privateKeyFile}`,
      "-c",
      "commit.gpgsign=true",
    ]
    : ["-c", "commit.gpgsign=false"];
}

export class RecordingLogger implements Logger {
  readonly entries: { level: string; message: string }[] = [];

  debug(message: string): void {
    this.entries.push({ level: "debug", message });
  }
  info(message: string): void {
    this.entries.push({ level: "info", message });
  }
  warn(message: string): void {
    this.entries.push({ level: "warn", message });
  }
  error(message: string): void {
    this.entries.push({ level: "error", message });
  }
  child(): Logger {
    return this;
  }

  messages(level: string): string[] {
    return this.entries.filter((entry) => entry.level === level).map((entry) => entry.message);
  }
}

export async function serveOverSsh(
  repository: AutomationRepository,
  dir: string,
  authorizedKey: SshKey,
): Promise<{ url: string } & Disposable> {
  const binDir = `${dir}/fake-ssh-host`;
  await Deno.mkdir(binDir, { recursive: true });
  const [type, base64] = authorizedKey.publicKey.split(" ");
  await Deno.writeTextFile(
    `${binDir}/ssh`,
    `#!/bin/sh
# ssh [options] host command: find the offered key, then run the command.
key=
while [ $# -gt 1 ]; do
  case "$1" in
    -i) key=$2; shift 2 ;;
    -o) shift 2 ;;
    *) shift ;;
  esac
done
offered=$(ssh-keygen -y -f "$key" 2>/dev/null | cut -d' ' -f1,2)
if [ "$offered" != '${type} ${base64}' ]; then
  echo "Permission denied (publickey)." >&2
  exit 255
fi
# "git-upload-pack '/path'" -> "git upload-pack '/path'"
exec sh -c "git \${1#git-}"
`,
  );
  await Deno.chmod(`${binDir}/ssh`, 0o755);
  const path = Deno.env.get("PATH") ?? "";
  Deno.env.set("PATH", `${binDir}:${path}`);
  return {
    url: `ssh://git-host.test${repository.remoteDir}`,
    [Symbol.dispose]() {
      Deno.env.set("PATH", path);
    },
  };
}

export class FakeHomeAssistant implements HomeAssistantPort {
  readonly states: DeployStateUpdate[] = [];
  readonly notifications: DeployNotification[] = [];
  notificationsCleared = 0;
  restarts = 0;

  restart(): Promise<void> {
    this.restarts++;
    return Promise.resolve();
  }

  setDeployState(update: DeployStateUpdate): Promise<void> {
    this.states.push(update);
    return Promise.resolve();
  }

  raiseNotification(notification: DeployNotification): Promise<void> {
    this.notifications.push(notification);
    return Promise.resolve();
  }

  clearNotification(): Promise<void> {
    this.notificationsCleared++;
    return Promise.resolve();
  }

  readonly discardedEditsNotifications: DeployNotification[] = [];

  raiseDiscardedEditsNotification(
    notification: DeployNotification,
  ): Promise<void> {
    this.discardedEditsNotifications.push(notification);
    return Promise.resolve();
  }

  private deployRequestHandlers: ((eventData: unknown) => Promise<void>)[] = [];

  onDeployRequest(handler: (eventData: unknown) => Promise<void>): void {
    this.deployRequestHandlers.push(handler);
  }

  async fireDeployEvent(eventData: unknown = {}): Promise<void> {
    await Promise.all(
      this.deployRequestHandlers.map((handler) => handler(eventData)),
    );
  }

  get lastState(): DeployStateUpdate | undefined {
    return this.states.at(-1);
  }

  get lastNotification(): DeployNotification | undefined {
    return this.notifications.at(-1);
  }
}

export async function collectAddonGarbage(
  config: AutomationDeployConfig,
): Promise<void> {
  await exec("git", [
    "-C",
    `${config.dataDir}/repository.git`,
    "gc",
    "-q",
    "--prune=now",
  ]);
}

export async function deleteAddonRepository(
  config: AutomationDeployConfig,
): Promise<void> {
  await Deno.remove(`${config.dataDir}/repository.git`, { recursive: true });
}

export async function readTree(dir: string, prefix = ""): Promise<Files> {
  const files: Files = {};
  for await (const entry of Deno.readDir(`${dir}/${prefix}`)) {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory) {
      Object.assign(files, await readTree(dir, `${path}/`));
    } else if (entry.isFile) {
      files[path] = await Deno.readTextFile(`${dir}/${path}`);
    }
  }
  return files;
}

export const VALID_ENTRYPOINT = `import type { TypeHassContext } from "typehass";

export default function main({ logger }: TypeHassContext): void {
  logger.info("hello from the automation project");
}
`;

export const GENERATED_TYPES = `export const ENTITY_IDS = ["light.kitchen"] as const;
export type EntityId = typeof ENTITY_IDS[number];

export const SERVICE_IDS = ["light.turn_on"] as const;
export type ServiceId = typeof SERVICE_IDS[number];
`;

export class FakeTypegen {
  private listeners: (() => Promise<void>)[] = [];

  constructor(readonly generatedTypesFile: string) {}

  onTypesRegenerated(listener: () => Promise<void>): void {
    this.listeners.push(listener);
  }

  async regenerate(types?: string): Promise<void> {
    if (types !== undefined) {
      await Deno.writeTextFile(this.generatedTypesFile, types);
    }
    await Promise.all(this.listeners.map((listener) => listener()));
  }
}

export type DeployFixture = {
  dir: string;
  repository: AutomationRepository;
  ha: FakeHomeAssistant;
  projectDir: string;
  user: SshKey;
  addonSigning: SshKey;
  addonTransport: SshKey;
  attacker: SshKey;
  nonPostQuantumAttacker: SshKey;
  typegen: FakeTypegen;
  config: AutomationDeployConfig;
  start(deploy: AutomationDeploy): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
};

export async function createDeployFixture(): Promise<DeployFixture> {
  const dir = await Deno.makeTempDir({ prefix: "typehass-deploy-" });
  const keysDir = `${dir}/keys`;
  const dataDir = `${dir}/data`;
  const [user, addonSigning, addonTransport, attacker, nonPostQuantumAttacker] = await Promise.all([
    createSshKey(keysDir, "user", "mldsa44-ed25519"),
    createSshKey(dataDir, ADDON_SIGNING_KEY.file, ADDON_SIGNING_KEY.type),
    createSshKey(dataDir, ADDON_TRANSPORT_KEY.file, ADDON_TRANSPORT_KEY.type),
    createSshKey(keysDir, "attacker", "mldsa44-ed25519"),
    createSshKey(keysDir, "non-post-quantum-attacker", "ed25519"),
  ]);
  const repository = await AutomationRepository.create(dir);
  const projectDir = `${dir}/project`;
  const generatedTypesFile = `${dir}/typegen/mod.ts`;
  await Deno.mkdir(projectDir);
  await Deno.mkdir(`${dir}/typegen`);
  await Deno.writeTextFile(generatedTypesFile, GENERATED_TYPES);
  const typegen = new FakeTypegen(generatedTypesFile);
  const started: AutomationDeploy[] = [];

  return {
    dir,
    repository,
    ha: new FakeHomeAssistant(),
    projectDir,
    user,
    addonSigning,
    addonTransport,
    attacker,
    nonPostQuantumAttacker,
    typegen,
    config: {
      repositoryUrl: repository.url,
      branch: repository.branch,
      allowedSigners: [user.publicKey],
      pollIntervalSeconds: 3600,
      projectDir,
      dataDir,
      denoDir: `${dataDir}/deno`,
      sdkSourceDir: SDK_SOURCE_DIR,
      generatedTypesFile,
      onTypesRegenerated: (listener) => typegen.onTypesRegenerated(listener),
      logger: createLogger("automation-deploy", "silent"),
    },
    async start(deploy) {
      started.push(deploy);
      await deploy.start();
    },
    async [Symbol.asyncDispose]() {
      for (const deploy of started) await deploy.stop();
      await Deno.remove(dir, { recursive: true });
    },
  };
}

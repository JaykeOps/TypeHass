import { argument, Container, dag, Directory, func, object, Platform } from "@dagger.io/dagger";
import { parse } from "yaml";

const NIX_IMAGE = "nixos/nix:2.36.0@sha256:746280551ddc1c72177d1a597c05eacac86dfaa18d5d649bf86411278bcd5470";

const SIGNING_KEY_TYPE = "mldsa44-ed25519";

const ADDON_DIR = "typehass";

const ARCH_PLATFORMS: Record<string, Platform> = {
  amd64: "linux/amd64" as Platform,
  aarch64: "linux/arm64" as Platform,
};

@object()
export class Typehass {
  @func()
  async check(
    @argument({
      defaultPath: "/",
      ignore: ["**/.deno", "**/node_modules", ".dagger/sdk"],
    }) source: Directory,
    version = "dev",
  ): Promise<string> {
    source = source.filter({ gitignore: true });
    const addon = source.directory(ADDON_DIR);
    const platforms = platformsOf(
      await addon.file("config.yaml").contents(),
    );

    await Promise.all([
      this.verify(source, addon),
      ...platforms.map((platform) => this.build(addon, platform, version)),
    ]);

    return `check passed: deno check, fmt, lint, test; built ${platforms.join(", ")} (BUILD_VERSION=${version})`;
  }

  @func()
  async lintCommits(
    @argument({
      defaultPath: "/",
      ignore: ["**/.deno", "**/node_modules", ".dagger/sdk"],
    }) source: Directory,
    from: string,
    to = "HEAD",
  ): Promise<string> {
    return await dag.commitlint().lintRange(source, from, to);
  }

  private async verify(source: Directory, addon: Directory): Promise<void> {
    await (await this.toolchain(source))
      .withEnvVariable("DENO_DIR", "/deno-dir")
      .withDirectory("/app", addon)
      .withWorkdir("/app")
      .withExec(["deno", "check", "--import-map=import_map.json", "src"])
      .withExec(["deno", "fmt", "--check", "src"])
      .withExec(["deno", "lint", "src"])
      .withExec([
        "sh",
        "-c",
        'misplaced=$(find src -name "*_test.ts" ! -path "*/test/*"); ' +
        'if [ -n "$misplaced" ]; then ' +
        'echo "Move these tests into a test/ folder (see docs/development.md):"; ' +
        'echo "$misplaced"; exit 1; fi',
      ])
      .withExec([
        "deno",
        "test",
        "--import-map=import_map.json",
        "--allow-run=git,git-crypt,ssh-keygen,deno,sh",
        "--allow-env=PATH",
        "--allow-read",
        "--allow-write",
        "--permit-no-files",
        "src",
      ])
      .sync();
  }

  private async toolchain(source: Directory): Promise<Container> {
    const withToolchain = dag
      .container()
      .from(NIX_IMAGE)
      .withEnvVariable("NIX_CONFIG", "experimental-features = nix-command flakes")
      .withFile("/flake/flake.nix", source.file("flake.nix"))
      .withFile("/flake/flake.lock", source.file("flake.lock"))
      .withExec(["nix", "build", "path:/flake#ci-toolchain", "--out-link", "/toolchain-path"]);
    const toolchainPath = (await withToolchain.withExec(["cat", "/toolchain-path"]).stdout()).trim();

    return withToolchain
      .withEnvVariable("PATH", `${toolchainPath}:\${PATH}`, { expand: true })
      .withExec([
        "sh",
        "-c",
        "ssh -V; git --version; git-crypt --version; deno --version | head -n 1; " +
        `if ! ssh-keygen -q -t ${SIGNING_KEY_TYPE} -N "" -f /tmp/toolchain-probe; then ` +
        `echo "This OpenSSH can't create ${SIGNING_KEY_TYPE} keys, which Automation deploys need (ADR 0002)." >&2; ` +
        'echo "Check the openssh that flake.lock pins." >&2; exit 1; fi; ' +
        "rm -f /tmp/toolchain-probe /tmp/toolchain-probe.pub",
      ]);
  }

  private async build(
    addon: Directory,
    platform: Platform,
    version: string,
  ): Promise<void> {
    await addon
      .dockerBuild({
        platform,
        buildArgs: [{ name: "BUILD_VERSION", value: version }],
      })
      .sync();
  }
}

function platformsOf(configText: string): Platform[] {
  const { arch } = (parse(configText) ?? {}) as { arch?: unknown };
  if (!Array.isArray(arch) || arch.length === 0) {
    throw new Error("config.yaml must list the Add-on's `arch:` values");
  }
  return arch.map((a) => {
    const platform = ARCH_PLATFORMS[String(a)];
    if (!platform) {
      throw new Error(`unknown architecture "${a}" in config.yaml`);
    }
    return platform;
  });
}

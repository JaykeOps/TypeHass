/**
 * CI functions for the TypeHass Add-on.
 *
 * The `check` function is what every PR into master must pass: it proves the
 * Add-on is releasable without publishing anything.
 */
import { argument, Container, dag, Directory, func, object, Platform } from "@dagger.io/dagger";
import { parse } from "yaml";

/**
 * Nix, to build the flake's ci-toolchain package: the git, OpenSSH and Deno
 * pinned by flake.lock, the same as the dev shell's. Pinned by digest too, since
 * the image's own shell tools run the tests; Renovate bumps both.
 */
const NIX_IMAGE = "nixos/nix:2.36.0@sha256:746280551ddc1c72177d1a597c05eacac86dfaa18d5d649bf86411278bcd5470";

/** The post-quantum key type Automation deploys are signed with (ADR 0002). */
const SIGNING_KEY_TYPE = "mldsa44-ed25519";

/** Add-on source directory, relative to the repository root. */
const ADDON_DIR = "typehass";

/** Home Assistant architecture names and the platforms their images are built for. */
const ARCH_PLATFORMS: Record<string, Platform> = {
  amd64: "linux/amd64" as Platform,
  aarch64: "linux/arm64" as Platform,
};

@object()
export class Typehass {
  /**
   * Type-check, lint and test the Add-on source, then build the Add-on image
   * for each architecture in its config.yaml `arch:`. Nothing is pushed.
   *
   * @param source Repository root. Defaults to the repository this module lives in.
   * @param version Value passed as the BUILD_VERSION build argument.
   */
  @func()
  async check(
    @argument({
      defaultPath: "/",
      ignore: ["**/.deno", "**/node_modules", ".dagger/sdk"],
    }) source: Directory,
    version = "dev",
  ): Promise<string> {
    // Drop files the repository ignores (e.g. locally generated SDK files),
    // so a local run sees the same files as a CI checkout.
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

  /**
   * Lint the commit messages in `from..to` with commitlint, as the PR check
   * on GitHub does for every commit in a PR. Run it before pushing:
   * `dagger call lint-commits --from=origin/master`.
   *
   * @param source Repository root, with its git history. Defaults to the repository this module lives in.
   * @param from The commit the range starts after, e.g. `origin/master`.
   * @param to The last commit in the range.
   */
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

  /** Run deno check, fmt, lint and test on the Add-on source. */
  private async verify(source: Directory, addon: Directory): Promise<void> {
    await (await this.toolchain(source))
      .withEnvVariable("DENO_DIR", "/deno-dir")
      .withDirectory("/app", addon)
      .withWorkdir("/app")
      .withExec(["deno", "check", "--import-map=import_map.json", "src"])
      .withExec(["deno", "fmt", "--check", "src"])
      .withExec(["deno", "lint", "src"])
      // Tests live in a test/ folder in each module (docs/development.md).
      // The SDK sync relies on it to keep the SDK's tests away from users.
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
        "--allow-run=git,ssh-keygen,deno",
        "--allow-env=PATH",
        "--allow-read",
        "--allow-write",
        "--permit-no-files",
        "src",
      ])
      .sync();
  }

  /**
   * A container whose PATH starts with the flake's ci-toolchain: the git,
   * OpenSSH and Deno the Automation deploy tests run (real git, real SSH
   * signatures, a spawned `deno check`).
   *
   * Fails if that OpenSSH can't make a key of {@link SIGNING_KEY_TYPE}, so a
   * toolchain downgrade fails here rather than as confusing test failures.
   */
  private async toolchain(source: Directory): Promise<Container> {
    const withToolchain = dag
      .container()
      .from(NIX_IMAGE)
      .withEnvVariable("NIX_CONFIG", "experimental-features = nix-command flakes")
      .withFile("/flake/flake.nix", source.file("flake.nix"))
      .withFile("/flake/flake.lock", source.file("flake.lock"))
      // path: rather than a git flake, since /flake holds only these two files.
      .withExec(["nix", "build", "path:/flake#ci-toolchain", "--out-link", "/toolchain-path"]);
    const toolchainPath = (await withToolchain.withExec(["cat", "/toolchain-path"]).stdout()).trim();

    return withToolchain
      .withEnvVariable("PATH", `${toolchainPath}:\${PATH}`, { expand: true })
      .withExec([
        "sh",
        "-c",
        "ssh -V; git --version; deno --version | head -n 1; " +
        `if ! ssh-keygen -q -t ${SIGNING_KEY_TYPE} -N "" -f /tmp/toolchain-probe; then ` +
        `echo "This OpenSSH can't create ${SIGNING_KEY_TYPE} keys, which Automation deploys need (ADR 0002)." >&2; ` +
        'echo "Check the openssh that flake.lock pins." >&2; exit 1; fi; ' +
        "rm -f /tmp/toolchain-probe /tmp/toolchain-probe.pub",
      ]);
  }

  /** Build the Add-on image for one platform without pushing it. */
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

/**
 * The platforms to build: one per architecture in the Add-on's config.yaml
 * `arch:`, the same list the release builds images for.
 */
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

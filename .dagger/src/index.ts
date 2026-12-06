/**
 * CI functions for the TypeHass Add-on.
 *
 * The `check` function is what every PR into master must pass: it proves the
 * Add-on is releasable without publishing anything.
 */
import { argument, dag, Directory, func, object, Platform } from "@dagger.io/dagger";
import { parse } from "yaml";

const DENO_IMAGE = "denoland/deno:alpine-2.7.14";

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
      this.verify(addon),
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
  private async verify(addon: Directory): Promise<void> {
    await dag
      .container()
      .from(DENO_IMAGE)
      // The Automation deploy tests use real git, real SSH signatures
      // (ssh-keygen) and spawn `deno check`.
      .withExec(["apk", "add", "--no-cache", "git", "openssh-keygen"])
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
        "--allow-read",
        "--allow-write",
        "--permit-no-files",
        "src",
      ])
      .sync();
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

/**
 * CI functions for the TypeHass Add-on.
 *
 * The `check` function is what every PR into master must pass: it proves the
 * Add-on is releasable without publishing anything.
 */
import {
  argument,
  dag,
  Directory,
  func,
  object,
  Platform,
} from "@dagger.io/dagger";

const DENO_IMAGE = "denoland/deno:alpine-2.7.14";

/** Add-on source directory, relative to the repository root. */
const ADDON_DIR = "typehass";

/** Architectures the Add-on is released for (config.yaml `arch`). */
const PLATFORMS = ["linux/amd64", "linux/arm64"] as Platform[];

@object()
export class Typehass {
  /**
   * Type-check, lint and test the Add-on source, then build the Add-on image
   * for linux/amd64 and linux/arm64. Nothing is pushed.
   *
   * @param source Repository root. Defaults to the repository this module lives in.
   * @param version Value passed as the BUILD_VERSION build argument.
   */
  @func()
  async check(
    @argument({
      defaultPath: "/",
      ignore: ["**/.deno", "**/node_modules", ".dagger/sdk"],
    })
    source: Directory,
    version = "dev",
  ): Promise<string> {
    const addon = source.directory(ADDON_DIR);

    await Promise.all([
      this.verify(addon),
      ...PLATFORMS.map((platform) => this.build(addon, platform, version)),
    ]);

    return `check passed: deno check, deno lint, deno test; built ${
      PLATFORMS.join(", ")
    } (BUILD_VERSION=${version})`;
  }

  /** Run deno check, lint and test on the Add-on source. */
  private async verify(addon: Directory): Promise<void> {
    await dag
      .container()
      .from(DENO_IMAGE)
      .withEnvVariable("DENO_DIR", "/deno-dir")
      .withDirectory("/app", addon)
      .withWorkdir("/app")
      .withExec(["deno", "check", "--import-map=import_map.json", "src"])
      .withExec(["deno", "lint", "src"])
      .withExec([
        "deno",
        "test",
        "--import-map=import_map.json",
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

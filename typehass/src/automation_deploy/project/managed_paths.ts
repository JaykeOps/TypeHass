/**
 * The paths in the Automation project that the Add-on writes and owns, and
 * the `deno.json` it merges its imports into.
 */
import {
  buildTsConfig,
  copySdk,
  mergeTypehassImports,
} from "../../sdk_sync/mod.ts";
import { exists, removeIfPresent, writeJson } from "../system/fs.ts";

/** Paths in the Automation project that the Add-on writes and owns. */
export const MANAGED_PATHS = ["sdk", "tsconfig.json"];
export const DENO_JSON = "deno.json";

/** Whether `path`, relative to the Automation project, is Add-on-managed. */
export function isManaged(path: string): boolean {
  return MANAGED_PATHS.some((managed) =>
    path === managed || path.startsWith(`${managed}/`)
  );
}

/** Where the Add-on's own versions of the managed paths come from. */
export type ManagedSources = {
  /** The SDK source in the image. */
  sdkSourceDir: string;
  /** The generated types written by typegen. */
  generatedTypesFile: string;
};

/**
 * Replace the Add-on-managed paths in `dir` with the Add-on's own: the SDK
 * from the image, the generated types from typegen, and tsconfig.json. A
 * managed path that is a symlink is removed, never its target.
 */
export async function writeManagedPaths(
  dir: string,
  sources: ManagedSources,
): Promise<void> {
  for (const path of MANAGED_PATHS) {
    await removeIfPresent(`${dir}/${path}`);
  }
  await copySdk(sources.sdkSourceDir, `${dir}/sdk`);
  if (await exists(sources.generatedTypesFile)) {
    await Deno.mkdir(`${dir}/sdk/generated`, { recursive: true });
    await Deno.copyFile(
      sources.generatedTypesFile,
      `${dir}/sdk/generated/mod.ts`,
    );
  }
  await writeJson(`${dir}/tsconfig.json`, buildTsConfig({}));
}

/**
 * The deno.json a deploy writes for a committed one (`""` for none): the
 * commit's config with the `typehass*` imports merged in.
 */
export function mergedDenoJson(committed: string): string {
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

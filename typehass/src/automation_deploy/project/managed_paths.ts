import { buildTsConfig, copySdk, mergeTypehassImports } from "../../sdk_sync/mod.ts";
import { exists, removeIfPresent, writeJson } from "../system/fs.ts";

export const MANAGED_PATHS = ["sdk", "tsconfig.json"];
export const DENO_JSON = "deno.json";

export function isManaged(path: string): boolean {
  return MANAGED_PATHS.some((managed) => path === managed || path.startsWith(`${managed}/`));
}

export type ManagedSources = {
  sdkSourceDir: string;
  generatedTypesFile: string;
};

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

export function mergedDenoJson(committed: string): string {
  let config: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(committed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      config = parsed;
    }
  } catch {
    config = {};
  }
  return `${JSON.stringify(mergeTypehassImports(config), null, 2)}\n`;
}

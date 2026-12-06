/**
 * Staging a candidate commit: checking it out with the Add-on's managed paths
 * laid over it, and type-checking it, before anything touches the
 * Automation project.
 */
import { removeIfPresent } from "../system/fs.ts";
import {
  DENO_JSON,
  type ManagedSources,
  mergedDenoJson,
  writeManagedPaths,
} from "./managed_paths.ts";
import type { Repository } from "../git/repository.ts";

/** The Automation project's entrypoint, relative to it. */
export const ENTRYPOINT = "main.ts";

/**
 * Check out `tip` into `stagingDir` with the Add-on's managed paths laid
 * over it. Returns why the commit can't be staged, if it can't. Nothing here
 * follows a symbolic link from the commit out of the staging directory.
 */
export async function stage(options: {
  repository: Repository;
  stagingDir: string;
  tip: string;
  sources: ManagedSources;
}): Promise<string | undefined> {
  const { stagingDir } = options;
  await removeIfPresent(stagingDir);
  await Deno.mkdir(stagingDir, { recursive: true });
  await options.repository.checkoutInto(stagingDir, options.tip);

  // Managed paths are removed (a link itself, never its target) and written
  // afresh, so they can't be links either.
  await writeManagedPaths(stagingDir, options.sources);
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
    mergedDenoJson(denoJson ? await Deno.readTextFile(stagedDenoJson) : ""),
  );
  return undefined;
}

/**
 * Type-check the staged entrypoint. Dependencies declared in the staged
 * deno.json land in `denoDir`, the Add-on's DENO_DIR, so the running Add-on
 * finds them without reaching a registry.
 */
export async function check(
  stagingDir: string,
  denoDir: string,
): Promise<{ ok: boolean; output: string }> {
  const output = await new Deno.Command(Deno.execPath(), {
    args: [
      "check",
      "--no-lock",
      `--config=${stagingDir}/${DENO_JSON}`,
      `${stagingDir}/${ENTRYPOINT}`,
    ],
    cwd: stagingDir,
    env: { DENO_DIR: denoDir, NO_COLOR: "1" },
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

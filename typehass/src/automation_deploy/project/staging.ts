import { removeIfPresent } from "../system/fs.ts";
import { DENO_JSON, type ManagedSources, mergedDenoJson, writeManagedPaths } from "./managed_paths.ts";
import { ATTRIBUTES_FILE } from "../git/encryption.ts";
import type { Repository } from "../git/repository.ts";

export const ENTRYPOINT = "main.ts";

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
  await removeIfPresent(`${stagingDir}/${ATTRIBUTES_FILE}`);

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

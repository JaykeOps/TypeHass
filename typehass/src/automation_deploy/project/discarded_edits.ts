/**
 * Files in the Automation project that a deploy replaces although they were
 * changed on Home Assistant, so whoever changed them can be told.
 */
import { bytesEqual, listFiles } from "../system/fs.ts";
import { DENO_JSON, isManaged, mergedDenoJson } from "./managed_paths.ts";
import type { Repository } from "../git/repository.ts";

/** A file in the Automation project changed on Home Assistant since a deploy. */
export type DiscardedEdit = {
  /** Relative to the Automation project. */
  path: string;
  /**
   * `edited`, `added` or `deleted` on Home Assistant since the last deploy;
   * with no deploy to compare with, `overwritten` or `deleted` by this one.
   */
  change: "edited" | "added" | "deleted" | "overwritten";
};

/**
 * Files in the Automation project that differ from the tree `deployed` put
 * there: edited, added or deleted on Home Assistant since. The Add-on-managed
 * paths are left out, and `deno.json` is compared with the merged one the
 * deploy wrote, since the Add-on changes both itself.
 */
export async function findEditsOnHomeAssistant(
  repository: Repository,
  projectDir: string,
  deployed: string,
): Promise<DiscardedEdit[]> {
  const expected = new Map<string, string>();
  for (const { mode, hash, path } of await repository.listTree(deployed)) {
    if (isManaged(path) || path === DENO_JSON) continue;
    if (mode === "100644" || mode === "100755") expected.set(path, hash);
  }

  const actualPaths = (await listFiles(projectDir)).filter((path) =>
    !isManaged(path) && path !== DENO_JSON
  );
  const actualHashes = await repository.hashFiles(
    actualPaths.map((path) => `${projectDir}/${path}`),
  );

  const edits: DiscardedEdit[] = [];
  actualPaths.forEach((path, i) => {
    const hash = expected.get(path);
    if (hash === undefined) edits.push({ path, change: "added" });
    else if (hash !== actualHashes[i]) edits.push({ path, change: "edited" });
    expected.delete(path);
  });
  for (const path of expected.keys()) {
    edits.push({ path, change: "deleted" });
  }

  const committedDenoJson = await repository.showFile(deployed, DENO_JSON)
    .catch(() => "");
  const actualDenoJson = await Deno.readTextFile(`${projectDir}/${DENO_JSON}`)
    .catch(() => undefined);
  if (actualDenoJson === undefined) {
    edits.push({ path: DENO_JSON, change: "deleted" });
  } else if (actualDenoJson !== mergedDenoJson(committedDenoJson)) {
    edits.push({ path: DENO_JSON, change: "edited" });
  }

  return byPath(edits);
}

/**
 * Files in the Automation project that mirroring the staged commit
 * overwrites or deletes, for a deploy with no last deploy to compare with.
 * The Add-on-managed paths and `deno.json` are left out, as in
 * `findEditsOnHomeAssistant`. Only regular files are read, on both sides.
 */
export async function findFilesReplaced(
  stagingDir: string,
  projectDir: string,
): Promise<DiscardedEdit[]> {
  const staged = new Set(await listFiles(stagingDir));
  const edits: DiscardedEdit[] = [];
  for (const path of await listFiles(projectDir)) {
    if (isManaged(path) || path === DENO_JSON) continue;
    if (!staged.has(path)) {
      edits.push({ path, change: "deleted" });
    } else if (
      !bytesEqual(
        await Deno.readFile(`${projectDir}/${path}`),
        await Deno.readFile(`${stagingDir}/${path}`),
      )
    ) {
      edits.push({ path, change: "overwritten" });
    }
  }
  return byPath(edits);
}

function byPath(edits: DiscardedEdit[]): DiscardedEdit[] {
  return edits.sort((a, b) => a.path.localeCompare(b.path));
}

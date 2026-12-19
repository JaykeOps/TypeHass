import { bytesEqual, listFiles } from "../system/fs.ts";
import { DENO_JSON, isManaged, mergedDenoJson } from "./managed_paths.ts";
import { ATTRIBUTES_FILE } from "../git/encryption.ts";
import type { Repository } from "../git/repository.ts";

export type DiscardedEdit = {
  path: string;
  change: "edited" | "added" | "deleted" | "overwritten";
};

export async function findEditsOnHomeAssistant(
  repository: Repository,
  projectDir: string,
  deployed: string,
): Promise<DiscardedEdit[]> {
  const expected = new Map<string, string>();
  for (const { mode, hash, path } of await repository.listTree(deployed)) {
    if (!isProjectFile(path)) continue;
    if (mode === "100644" || mode === "100755") expected.set(path, hash);
  }

  const actualPaths = (await listFiles(projectDir)).filter(isProjectFile);
  const actualHashes = await repository.hashFiles(projectDir, actualPaths);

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

export async function findFilesReplaced(
  stagingDir: string,
  projectDir: string,
): Promise<DiscardedEdit[]> {
  const staged = new Set(await listFiles(stagingDir));
  const edits: DiscardedEdit[] = [];
  for (const path of await listFiles(projectDir)) {
    if (!isProjectFile(path)) continue;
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

function isProjectFile(path: string): boolean {
  return !isManaged(path) && path !== DENO_JSON && path !== ATTRIBUTES_FILE;
}

function byPath(edits: DiscardedEdit[]): DiscardedEdit[] {
  return edits.sort((a, b) => a.path.localeCompare(b.path));
}

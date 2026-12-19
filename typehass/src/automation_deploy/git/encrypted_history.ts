import { ATTRIBUTES_FILE, ENCRYPTION_RULES } from "./encryption.ts";
import type { Repository, TreeChange } from "./repository.ts";

export type UnencryptedCommit = { commit: string; path: string; detail: string };

type SuspectChange = UnencryptedCommit & { clearedBy?: { blob: string; passes(blob: Uint8Array): boolean } };

const GIT_CRYPT_HEADER = new TextEncoder().encode("\0GITCRYPT\0");
const EXPECTED_ATTRIBUTES = new TextEncoder().encode(ENCRYPTION_RULES);
const REGULAR_FILE_MODES = new Set(["100644", "100755"]);
const SYMBOLIC_LINK_MODE = "120000";
const BLOBS_PER_READ = 64;
const PREFIX_LENGTH = Math.max(GIT_CRYPT_HEADER.length, EXPECTED_ATTRIBUTES.length + 1);

export async function findUnencryptedCommit(
  repository: Repository,
  baseline: string | undefined,
  tip: string,
): Promise<UnencryptedCommit | undefined> {
  const suspects = await listSuspectChanges(repository, baseline, tip);
  const prefixes = await readBlobPrefixes(repository, suspects.flatMap((suspect) => suspect.clearedBy?.blob ?? []));
  return suspects.find(({ clearedBy }) => !clearedBy || !clearedBy.passes(prefixes.get(clearedBy.blob)!));
}

async function listSuspectChanges(
  repository: Repository,
  baseline: string | undefined,
  tip: string,
): Promise<SuspectChange[]> {
  const suspects: SuspectChange[] = [];
  for (const { sha, parents, changes } of await repository.history(baseline, tip)) {
    if (parents.length === 0 && !changes.some((change) => change.path === ATTRIBUTES_FILE)) {
      suspects.push(problem(sha, ATTRIBUTES_FILE, `has no attributes file ${ATTRIBUTES_FILE}`));
      return suspects;
    }
    for (const change of changes) {
      const suspect = suspectChange(sha, change);
      if (!suspect) continue;
      suspects.push(suspect);
      if (!suspect.clearedBy) return suspects;
    }
  }
  return suspects;
}

function suspectChange(commit: string, change: TreeChange): SuspectChange | undefined {
  const { path, mode, hash, deleted } = change;
  const isAttributesFile = path === ATTRIBUTES_FILE;
  if (deleted) return isAttributesFile ? problem(commit, path, `deletes the attributes file ${path}`) : undefined;
  if (mode === SYMBOLIC_LINK_MODE) return problem(commit, path, `has a symbolic link at ${path}`);
  if (!REGULAR_FILE_MODES.has(mode)) return problem(commit, path, `has ${path}, which is not a regular file`);
  if (isAttributesFile) {
    return {
      ...problem(commit, path, `changes the attributes file ${path}, which must hold exactly the encryption rules`),
      clearedBy: { blob: hash, passes: (blob) => equalBytes(blob, EXPECTED_ATTRIBUTES) },
    };
  }
  if (path.split("/").pop() === ATTRIBUTES_FILE) {
    return problem(commit, path, `has a nested attributes file at ${path}`);
  }
  return { ...problem(commit, path, `has ${path} in plaintext`), clearedBy: { blob: hash, passes: hasGitCryptHeader } };
}

function problem(commit: string, path: string, what: string): UnencryptedCommit {
  return { commit, path, detail: `Commit ${commit} ${what}` };
}

async function readBlobPrefixes(repository: Repository, hashes: string[]): Promise<Map<string, Uint8Array>> {
  const unique = [...new Set(hashes)];
  const prefixes = new Map<string, Uint8Array>();
  for (let start = 0; start < unique.length; start += BLOBS_PER_READ) {
    const chunk = unique.slice(start, start + BLOBS_PER_READ);
    (await repository.readBlobs(chunk)).forEach((blob, i) => prefixes.set(chunk[i], blob.slice(0, PREFIX_LENGTH)));
  }
  return prefixes;
}

function hasGitCryptHeader(blob: Uint8Array): boolean {
  return blob.length >= GIT_CRYPT_HEADER.length && GIT_CRYPT_HEADER.every((byte, i) => blob[i] === byte);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

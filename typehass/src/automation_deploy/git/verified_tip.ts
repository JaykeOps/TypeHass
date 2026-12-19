import { findUnencryptedCommit } from "./encrypted_history.ts";
import type { Repository } from "./repository.ts";
import type { Verifier } from "./signatures.ts";

export type TipRefusal = { state: "unsigned_commit" | "unencrypted_commit"; detail: string };

export async function findTipRefusal(
  repository: Repository,
  verifier: Verifier,
  baseline: string | undefined,
  tip: string,
): Promise<TipRefusal | undefined> {
  const unsigned = await verifier.findUnsignedCommit(baseline, tip);
  if (unsigned) return { state: "unsigned_commit", detail: unsigned };
  const unencrypted = await findUnencryptedCommit(repository, baseline, tip);
  if (unencrypted) return { state: "unencrypted_commit", detail: unencrypted.detail };
  return undefined;
}

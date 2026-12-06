/**
 * The Add-on's option schema in config.yaml refuses a Classical key under
 * `allowed_signers`, so Home Assistant won't save one.
 *
 * The Supervisor validates each list item of a `match(<regex>)` type with
 * voluptuous' `Match`, which is Python's `re.match`: anchored at the start
 * only. The pattern is applied the same way here.
 */
import { equal } from "node:assert/strict";
import { createSshKey, FIDO_PUBLIC_KEY, type SshKeyType } from "./fixtures.ts";

const CONFIG_YAML = new URL("../../../config.yaml", import.meta.url);

/** The item type of `schema.allowed_signers` in config.yaml, unquoted. */
async function allowedSignersItemType(): Promise<string> {
  const yaml = await Deno.readTextFile(CONFIG_YAML);
  const item = yaml.match(/^schema:\n(?: {2}.*\n)*? {2}allowed_signers:\n {4}- (.+)$/m)?.[1];
  if (item === undefined) throw new Error("config.yaml has no schema.allowed_signers item type");
  if (item.startsWith("'")) return item.slice(1, -1).replaceAll("''", "'");
  if (item.startsWith('"')) throw new Error("quote the allowed_signers type with single quotes, so \\ stays literal");
  return item;
}

/** Whether the Supervisor would save `value` as an `allowed_signers` item. */
async function supervisorAccepts(value: string): Promise<boolean> {
  const type = await allowedSignersItemType();
  const pattern = type.match(/^match\((.*)\)$/)?.[1];
  if (pattern === undefined) throw new Error(`allowed_signers items are ${type}, not match(...)`);
  // Python's re.match: anchored at the start, not the end.
  return new RegExp(`^(?:${pattern})`).test(value);
}

/** A temp directory for keys, removed when disposed. */
async function createKeysDir(): Promise<{ path: string } & AsyncDisposable> {
  const path = await Deno.makeTempDir({ prefix: "typehass-schema-" });
  return {
    path,
    [Symbol.asyncDispose]: () => Deno.remove(path, { recursive: true }),
  };
}

async function publicKeyOfType(dir: string, type: SshKeyType): Promise<string> {
  return (await createSshKey(dir, type, type)).publicKey;
}

Deno.test("the option schema accepts a composite mldsa44-ed25519 key", async () => {
  await using dir = await createKeysDir();
  const key = await publicKeyOfType(dir.path, "mldsa44-ed25519");

  equal(await supervisorAccepts(key), true);
  equal(await supervisorAccepts(key.split(" ").slice(0, 2).join(" ")), true, "without a comment");
});

Deno.test("the option schema refuses Classical keys", async () => {
  await using dir = await createKeysDir();
  for (const type of ["rsa", "ecdsa", "ed25519"] as const) {
    equal(await supervisorAccepts(await publicKeyOfType(dir.path, type)), false, type);
  }
  equal(await supervisorAccepts(FIDO_PUBLIC_KEY), false, "a hardware-backed key");
  equal(await supervisorAccepts("not a key ssh-mldsa44-ed25519 AAAA"), false, "a composite type mid-line");
});

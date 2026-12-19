import { equal } from "node:assert/strict";
import { createSshKey, FIDO_PUBLIC_KEY, type SshKeyType } from "./fixtures.ts";

const CONFIG_YAML = new URL("../../../config.yaml", import.meta.url);

async function allowedSignersItemType(): Promise<string> {
  const yaml = await Deno.readTextFile(CONFIG_YAML);
  const item = yaml.match(/^schema:\n(?: {2}.*\n)*? {2}allowed_signers:\n {4}- (.+)$/m)?.[1];
  if (item === undefined) throw new Error("config.yaml has no schema.allowed_signers item type");
  if (item.startsWith("'")) return item.slice(1, -1).replaceAll("''", "'");
  if (item.startsWith('"')) throw new Error("quote the allowed_signers type with single quotes, so \\ stays literal");
  return item;
}

async function supervisorAccepts(value: string): Promise<boolean> {
  const type = await allowedSignersItemType();
  const pattern = type.match(/^match\((.*)\)$/)?.[1];
  if (pattern === undefined) throw new Error(`allowed_signers items are ${type}, not match(...)`);
  return new RegExp(`^(?:${pattern})`).test(value);
}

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

Deno.test("the option schema refuses non-post-quantum keys", async () => {
  await using dir = await createKeysDir();
  for (const type of ["rsa", "ecdsa", "ed25519"] as const) {
    equal(await supervisorAccepts(await publicKeyOfType(dir.path, type)), false, type);
  }
  equal(await supervisorAccepts(FIDO_PUBLIC_KEY), false, "a hardware-backed key");
  equal(await supervisorAccepts("not a key ssh-mldsa44-ed25519 AAAA"), false, "a composite type mid-line");
});

Deno.test("the option schema hides the Repository encryption key and lets the Add-on start without one", async () => {
  const yaml = await Deno.readTextFile(CONFIG_YAML);
  const type = yaml.match(/^schema:\n(?: {2}.*\n)*? {2}repository_encryption_key: (.+)$/m)?.[1];

  equal(type, '"password?"');
});

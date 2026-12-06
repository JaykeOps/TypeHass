/**
 * The Add-on's option schema in config.yaml refuses a Classical key under
 * `allowed_signers`, so Home Assistant won't save one.
 *
 * The Supervisor validates each list item of a `match(<regex>)` type with
 * voluptuous' `Match`, which is Python's `re.match`: anchored at the start
 * only. The pattern is applied the same way here.
 */
import { equal } from "node:assert/strict";
import { createSshKey, type SshKeyType } from "./fixtures.ts";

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

async function publicKeyOfType(dir: string, type: SshKeyType): Promise<string> {
  return (await createSshKey(dir, type, type)).publicKey;
}

Deno.test("the option schema accepts a composite mldsa44-ed25519 key", async () => {
  const dir = await Deno.makeTempDir({ prefix: "typehass-schema-" });
  try {
    const key = await publicKeyOfType(dir, "mldsa44-ed25519");

    equal(await supervisorAccepts(key), true);
    equal(await supervisorAccepts(key.split(" ").slice(0, 2).join(" ")), true, "without a comment");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("the option schema refuses Classical keys", async () => {
  const dir = await Deno.makeTempDir({ prefix: "typehass-schema-" });
  try {
    for (const type of ["rsa", "ecdsa", "ed25519"] as const) {
      equal(await supervisorAccepts(await publicKeyOfType(dir, type)), false, type);
    }
    equal(
      await supervisorAccepts(
        "sk-ssh-ed25519@openssh.com AAAAGnNrLXNzaC1lZDI1NTE5QG9wZW5zc2guY29tAAAAIGFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhAAAABHNzaDo= user@yubikey",
      ),
      false,
      "a hardware-backed key",
    );
    equal(await supervisorAccepts("not a key ssh-mldsa44-ed25519 AAAA"), false, "a composite type mid-line");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

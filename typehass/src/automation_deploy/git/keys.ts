/**
 * The Add-on's SSH key, and the git allowed-signers files that signature
 * verification reads.
 */
import type { Logger } from "../../lib/ha_logger.ts";
import { run } from "../system/command.ts";
import { exists } from "../system/fs.ts";

/** git allowed-signers files: the user's allowed keys, and the Add-on's. */
export type SignersFiles = {
  allowed: string;
  addon: string;
};

export function signersFilesIn(dataDir: string): SignersFiles {
  return {
    allowed: `${dataDir}/allowed_signers`,
    addon: `${dataDir}/addon_signers`,
  };
}

/** Generate the Add-on's key if it's missing, and log its public key. */
export async function ensureKey(
  keyFile: string,
  logger: Logger,
): Promise<void> {
  if (await exists(keyFile)) return;
  await Deno.mkdir(keyFile.slice(0, keyFile.lastIndexOf("/")), {
    recursive: true,
  });
  await run("ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    "",
    "-C",
    "typehass",
    "-f",
    keyFile,
  ]);
  logger.info(
    `Generated the Add-on's SSH key. Add this public key to the Automation repository as a deploy key with write access: ${await readPublicKey(
      keyFile,
    )}`,
  );
}

export async function readPublicKey(keyFile: string): Promise<string> {
  return (await Deno.readTextFile(`${keyFile}.pub`)).trim();
}

/** `<type> <base64>` of a public key line, without the comment. */
export function keyOf(publicKey: string): string | undefined {
  const [type, base64] = publicKey.trim().split(/\s+/);
  return type && base64 ? `${type} ${base64}` : undefined;
}

/**
 * Write both allowed-signers files. The Add-on's own key is left out of the
 * allowed one even if listed, so it can never approve a deploy.
 */
export async function writeSignersFiles(
  files: SignersFiles,
  allowedSigners: string[],
  keyFile: string,
): Promise<void> {
  const ownKey = keyOf(await readPublicKey(keyFile));
  await Deno.writeTextFile(
    files.allowed,
    allowedSigners
      .map(keyOf)
      .filter((key) => key !== undefined && key !== ownKey)
      .map((key) => `allowed ${key}\n`)
      .join(""),
  );
  await Deno.writeTextFile(files.addon, `typehass ${ownKey}\n`);
}

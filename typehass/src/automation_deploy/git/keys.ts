/**
 * The Add-on's SSH keys, and the git allowed-signers files that signature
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

/**
 * The Add-on's two keys of its own: the signing key signs only Add-on
 * commits, and the transport key only authenticates to the git host.
 */
export type AddonKeys = {
  signingKeyFile: string;
  transportKeyFile: string;
};

/** Generate whichever of the Add-on's keys is missing. */
export async function ensureKeys(
  keys: AddonKeys,
  logger: Logger,
): Promise<void> {
  if (await generateKey(keys.signingKeyFile, "mldsa44-ed25519")) {
    logger.info(
      `Generated the Add-on signing key, which signs only the Add-on's own commits: ${await readPublicKey(
        keys.signingKeyFile,
      )}`,
    );
  }
  // Git hosts refuse ML-DSA keys for authentication, so this one stays
  // classical (ADR 0002).
  if (await generateKey(keys.transportKeyFile, "ed25519")) {
    logger.info(
      `Generated the Add-on transport key. Add this public key to the Automation repository as a deploy key with write access: ${await readPublicKey(
        keys.transportKeyFile,
      )}`,
    );
  }
}

/** The `ssh-keygen -t` types of the Add-on's keys: composite for signing, Ed25519 for transport. */
type AddonKeyType = "mldsa44-ed25519" | "ed25519";

/** Generate a key of `type` at `keyFile` unless one exists there. */
async function generateKey(keyFile: string, type: AddonKeyType): Promise<boolean> {
  if (await exists(keyFile)) return false;
  await Deno.mkdir(keyFile.slice(0, keyFile.lastIndexOf("/")), {
    recursive: true,
  });
  await run("ssh-keygen", [
    "-q",
    "-t",
    type,
    "-N",
    "",
    "-C",
    "typehass",
    "-f",
    keyFile,
  ]);
  return true;
}

export async function readPublicKey(keyFile: string): Promise<string> {
  return (await Deno.readTextFile(`${keyFile}.pub`)).trim();
}

/**
 * The SSH key types that may be Allowed signers: composite ML-DSA keys, which
 * stay unforgeable if RSA and elliptic curves are broken (ADR 0002). Add a
 * type deliberately, with a test, when OpenSSH ships one.
 */
export const POST_QUANTUM_KEY_TYPES: readonly string[] = ["ssh-mldsa44-ed25519"];

/** The `ssh-keygen` command that creates a key an Allowed signer may use. */
export const CREATE_POST_QUANTUM_KEY = "ssh-keygen -t mldsa44-ed25519";

/** The listed keys that are Classical keys, as listed. Blank entries are ignored. */
export function classicalKeysIn(allowedSigners: string[]): string[] {
  return allowedSigners
    .map((line) => line.trim())
    .filter((line) => {
      const key = keyOf(line);
      return key !== undefined && !POST_QUANTUM_KEY_TYPES.includes(key.split(" ")[0]);
    });
}

/** `<type> <base64>` of a public key line, without the comment. */
export function keyOf(publicKey: string): string | undefined {
  const [type, base64] = publicKey.trim().split(/\s+/);
  return type && base64 ? `${type} ${base64}` : undefined;
}

/**
 * Write both allowed-signers files. Neither of the Add-on's own keys is
 * allowed, even if listed, so neither can ever approve a deploy. Only the
 * signing key is in the Add-on's file: the transport key signs nothing.
 */
export async function writeSignersFiles(
  files: SignersFiles,
  allowedSigners: string[],
  keys: AddonKeys,
): Promise<void> {
  const signingKey = keyOf(await readPublicKey(keys.signingKeyFile));
  const transportKey = keyOf(await readPublicKey(keys.transportKeyFile));
  await Deno.writeTextFile(
    files.allowed,
    allowedSigners
      .map(keyOf)
      .filter((key) => key !== undefined && key !== signingKey && key !== transportKey)
      .map((key) => `allowed ${key}\n`)
      .join(""),
  );
  await Deno.writeTextFile(files.addon, `typehass ${signingKey}\n`);
}

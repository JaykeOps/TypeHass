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

export type AddonKey =
  | { file: "ssh/id_mldsa44_ed25519"; type: "mldsa44-ed25519" }
  | { file: "ssh/id_ed25519"; type: "ed25519" };

export const ADDON_SIGNING_KEY = {
  file: "ssh/id_mldsa44_ed25519",
  type: "mldsa44-ed25519",
} as const satisfies AddonKey;

export const ADDON_TRANSPORT_KEY = { file: "ssh/id_ed25519", type: "ed25519" } as const satisfies AddonKey;

export function addonKeyFile(dataDir: string, key: AddonKey): string {
  return `${dataDir}/${key.file}`;
}

export async function ensureKeys(dataDir: string, logger: Logger): Promise<void> {
  if (await generateKey(dataDir, ADDON_SIGNING_KEY)) {
    logger.info(
      `Generated the Add-on signing key, which signs only the Add-on's own commits: ${await readPublicKey(
        dataDir,
        ADDON_SIGNING_KEY,
      )}`,
    );
  }
  if (await generateKey(dataDir, ADDON_TRANSPORT_KEY)) {
    logger.info(
      `Generated the Add-on transport key. Add this public key to the Automation repository as a deploy key with write access: ${await readPublicKey(
        dataDir,
        ADDON_TRANSPORT_KEY,
      )}`,
    );
  }
}

async function generateKey(dataDir: string, key: AddonKey): Promise<boolean> {
  const keyFile = addonKeyFile(dataDir, key);
  if (await exists(keyFile)) return false;
  await Deno.mkdir(keyFile.slice(0, keyFile.lastIndexOf("/")), {
    recursive: true,
  });
  await run("ssh-keygen", [
    "-q",
    "-t",
    key.type,
    "-N",
    "",
    "-C",
    "typehass",
    "-f",
    keyFile,
  ]);
  return true;
}

export async function readPublicKey(dataDir: string, key: AddonKey): Promise<string> {
  return (await Deno.readTextFile(`${addonKeyFile(dataDir, key)}.pub`)).trim();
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
  listedAutomationDeploySigners: string[],
  dataDir: string,
): Promise<void> {
  const signingKey = keyOf(await readPublicKey(dataDir, ADDON_SIGNING_KEY));
  const transportKey = keyOf(await readPublicKey(dataDir, ADDON_TRANSPORT_KEY));
  const isAutomationDeploySignerKey = (key: string | undefined): key is string =>
    key !== undefined && key !== signingKey && key !== transportKey;
  await Deno.writeTextFile(
    files.allowed,
    listedAutomationDeploySigners
      .map(keyOf)
      .filter(isAutomationDeploySignerKey)
      .map((key) => `allowed ${key}\n`)
      .join(""),
  );
  await Deno.writeTextFile(files.addon, `typehass ${signingKey}\n`);
}

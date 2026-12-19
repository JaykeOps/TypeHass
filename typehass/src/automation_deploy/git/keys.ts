import type { Logger } from "../../lib/ha_logger.ts";
import { run } from "../system/command.ts";
import { exists } from "../system/fs.ts";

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

export async function ensureKeys(dataDir: string): Promise<void> {
  await generateKey(dataDir, ADDON_SIGNING_KEY);
  await generateKey(dataDir, ADDON_TRANSPORT_KEY);
}

export async function logPublicKeys(dataDir: string, logger: Logger): Promise<void> {
  logger.info(
    `Add-on signing key, which signs only the Add-on's own commits. Set TYPEHASS_ADDON_SIGNING_KEY to it when you install the Clone guard: ${await readPublicKey(
      dataDir,
      ADDON_SIGNING_KEY,
    )}`,
  );
  logger.info(
    `Add-on transport key. Add it to the Automation repository as a deploy key with write access: ${await readPublicKey(
      dataDir,
      ADDON_TRANSPORT_KEY,
    )}`,
  );
}

async function generateKey(dataDir: string, key: AddonKey): Promise<void> {
  const keyFile = addonKeyFile(dataDir, key);
  if (await exists(keyFile)) return;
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
}

export async function readPublicKey(dataDir: string, key: AddonKey): Promise<string> {
  return (await Deno.readTextFile(`${addonKeyFile(dataDir, key)}.pub`)).trim();
}

export const POST_QUANTUM_KEY_TYPES: readonly string[] = ["ssh-mldsa44-ed25519"];

export const CREATE_POST_QUANTUM_KEY = "ssh-keygen -t mldsa44-ed25519";

export function nonPostQuantumKeysIn(allowedSigners: string[]): string[] {
  return allowedSigners
    .map((line) => line.trim())
    .filter((line) => {
      const key = keyOf(line);
      return key !== undefined && !POST_QUANTUM_KEY_TYPES.includes(key.split(" ")[0]);
    });
}

export function keyOf(publicKey: string): string | undefined {
  const [type, base64] = publicKey.trim().split(/\s+/);
  return type && base64 ? `${type} ${base64}` : undefined;
}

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

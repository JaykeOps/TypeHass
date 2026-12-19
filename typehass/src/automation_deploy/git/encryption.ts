import type { Repository } from "./repository.ts";

export const ATTRIBUTES_FILE = ".gitattributes";

export const ENCRYPTION_RULES = `* filter=git-crypt diff=git-crypt\n${ATTRIBUTES_FILE} !filter !diff\n`;

export const CREATE_REPOSITORY_ENCRYPTION_KEY = "git-crypt keygen ~/typehass-repository.key";

export const EXPORT_REPOSITORY_ENCRYPTION_KEY = "base64 < ~/typehass-repository.key | tr -d '\\n'";

const KEY_FILE_PREAMBLE = new TextEncoder().encode("\0GITCRYPTKEY");
const KEY_FILE_FORMAT_VERSION = 2;
const FIELD_END = 0;
const HEADER_FIELD_KEY_NAME = 1;
const KEY_FIELD_VERSION = 1;
const KEY_FIELD_AES_KEY = 3;
const KEY_FIELD_HMAC_KEY = 5;
const KEY_FIELD_LENGTHS: Record<number, number> = {
  [KEY_FIELD_VERSION]: 4,
  [KEY_FIELD_AES_KEY]: 32,
  [KEY_FIELD_HMAC_KEY]: 64,
};

export function decodeRepositoryEncryptionKey(base64: string | undefined): Uint8Array | undefined {
  const text = base64?.replace(/\s+/g, "") ?? "";
  if (text === "") return undefined;
  let key: Uint8Array;
  try {
    key = Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
  return isGitCryptKeyFile(key) ? key : undefined;
}

function isGitCryptKeyFile(key: Uint8Array): boolean {
  const view = new DataView(key.buffer, key.byteOffset, key.byteLength);
  let offset = 0;
  const readUint32 = (): number | undefined => {
    if (offset + 4 > key.length) return undefined;
    const value = view.getUint32(offset);
    offset += 4;
    return value;
  };
  const readField = (): { id: number; length: number } | "end" | undefined => {
    const id = readUint32();
    if (id === undefined) return undefined;
    if (id === FIELD_END) return "end";
    const length = readUint32();
    if (length === undefined || offset + length > key.length) return undefined;
    offset += length;
    return { id, length };
  };

  if (!KEY_FILE_PREAMBLE.every((byte, i) => key[i] === byte)) return false;
  offset = KEY_FILE_PREAMBLE.length;
  if (readUint32() !== KEY_FILE_FORMAT_VERSION) return false;
  for (let field = readField(); field !== "end"; field = readField()) {
    if (field === undefined || (field.id % 2 === 1 && field.id !== HEADER_FIELD_KEY_NAME)) return false;
  }

  let entries = 0;
  while (offset < key.length) {
    const ids = new Set<number>();
    for (let field = readField(); field !== "end"; field = readField()) {
      if (field === undefined) return false;
      const expectedLength = KEY_FIELD_LENGTHS[field.id];
      if (expectedLength === undefined ? field.id % 2 === 1 : field.length !== expectedLength) return false;
      ids.add(field.id);
    }
    if (!ids.has(KEY_FIELD_AES_KEY) || !ids.has(KEY_FIELD_HMAC_KEY)) return false;
    entries++;
  }
  return entries > 0;
}

export async function configureEncryption(
  repository: Repository,
  dataDir: string,
  key: Uint8Array,
): Promise<void> {
  const keyFile = `${dataDir}/repository_encryption_key`;
  await Deno.writeFile(keyFile, key, { mode: 0o600 });
  await Deno.chmod(keyFile, 0o600);
  const keyFileArg = shellQuote(`--key-file=${keyFile}`);
  await repository.git("config", "filter.git-crypt.clean", `git-crypt clean ${keyFileArg}`);
  await repository.git("config", "filter.git-crypt.smudge", `git-crypt smudge ${keyFileArg}`);
  await repository.git("config", "filter.git-crypt.required", "true");
  await repository.git("config", "diff.git-crypt.textconv", `git-crypt diff ${keyFileArg}`);
  await Deno.mkdir(`${repository.dir}/info`, { recursive: true });
  await Deno.writeTextFile(`${repository.dir}/info/attributes`, ENCRYPTION_RULES);
}

function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

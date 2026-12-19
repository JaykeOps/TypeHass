export const GENERATED_TYPES_PATH = "sdk/generated/mod.ts";
const MINIMUM_PADDED_SIZE = 64 * 1024;
const PADDING_OPENER =
  "/* TypeHass pads this file to a power-of-two size so that its encrypted size doesn't reveal which entities changed.\n";
const PADDING_CLOSER = "*/\n";
const PADDING_LINE = `${"=".repeat(79)}\n`;

export async function padToSizeBucket(file: string): Promise<void> {
  await Deno.writeFile(file, padded(await Deno.readFile(file)));
}

function padded(types: Uint8Array): Uint8Array {
  const encoder = new TextEncoder();
  const body = endsWithNewline(types) ? types : concat(types, encoder.encode("\n"));
  const unpaddedSize = body.length + PADDING_OPENER.length + PADDING_CLOSER.length;
  const fillSize = sizeBucket(unpaddedSize) - unpaddedSize;
  const fill = PADDING_LINE.repeat(Math.ceil(fillSize / PADDING_LINE.length)).slice(0, fillSize);
  return concat(body, encoder.encode(`${PADDING_OPENER}${fill}${PADDING_CLOSER}`));
}

function endsWithNewline(bytes: Uint8Array): boolean {
  const last = bytes.at(-1);
  return last === undefined || last === 0x0a;
}

function sizeBucket(size: number): number {
  let bucket = MINIMUM_PADDED_SIZE;
  while (bucket < size) bucket *= 2;
  return bucket;
}

function concat(head: Uint8Array, tail: Uint8Array): Uint8Array {
  const joined = new Uint8Array(head.length + tail.length);
  joined.set(head);
  joined.set(tail, head.length);
  return joined;
}

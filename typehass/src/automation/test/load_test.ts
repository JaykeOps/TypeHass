import { deepStrictEqual, equal, match } from "node:assert/strict";
import { createLogger, type TypeHassContext } from "../../lib/mod.ts";
import { loadAutomationProject } from "../mod.ts";

Deno.test("keepAlive keeps a process with nothing else to do running", async () => {
  const dir = await Deno.makeTempDir({ prefix: "typehass-keepalive-" });
  try {
    const script = `${dir}/idle.ts`;
    await Deno.writeTextFile(
      script,
      `import { keepAlive } from ${JSON.stringify(new URL("../mod.ts", import.meta.url).href)};\nawait keepAlive();\n`,
    );
    const child = new Deno.Command(Deno.execPath(), {
      args: ["run", "--no-lock", script],
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).spawn();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const stillRunning = await Promise.race([
      child.status.then(() => false),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(true), 3000);
      }),
    ]);
    clearTimeout(timeout);
    if (stillRunning) child.kill("SIGKILL");
    await child.status;

    equal(stillRunning, true);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/** The Automation project only receives the context; these tests never use `ha`. */
const ctx = {
  ha: undefined,
  logger: createLogger("automations", "silent"),
} as unknown as TypeHassContext;

async function withEntrypoint(
  source: string,
  test: (entrypoint: URL) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir({ prefix: "typehass-load-" });
  try {
    const file = `${dir}/main.ts`;
    await Deno.writeTextFile(file, source);
    await test(new URL(`file://${file}`));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("an entrypoint that throws on load gives a failed load result", async () => {
  await withEntrypoint(
    `throw new Error("broken at import");\nexport default function main() {}\n`,
    async (entrypoint) => {
      const result = await loadAutomationProject(entrypoint, ctx);

      equal(result.ok, false);
      if (!result.ok) {
        match(String(result.error), /broken at import/);
      }
    },
  );
});

Deno.test("an entrypoint whose default export throws gives a failed load result", async () => {
  await withEntrypoint(
    `export default async function main() {
  await Promise.resolve();
  throw new Error("broken in main");
}
`,
    async (entrypoint) => {
      const result = await loadAutomationProject(entrypoint, ctx);

      equal(result.ok, false);
      if (!result.ok) match(String(result.error), /broken in main/);
    },
  );
});

Deno.test("an entrypoint without a default export gives a failed load result", async () => {
  await withEntrypoint(`export const nothing = 1;\n`, async (entrypoint) => {
    const result = await loadAutomationProject(entrypoint, ctx);

    equal(result.ok, false);
    if (!result.ok) match(String(result.error), /default-export a function/);
  });
});

Deno.test("an entrypoint that loads gives an ok load result", async () => {
  await withEntrypoint(
    `export default function main() {}\n`,
    async (entrypoint) => {
      deepStrictEqual(await loadAutomationProject(entrypoint, ctx), {
        ok: true,
      });
    },
  );
});

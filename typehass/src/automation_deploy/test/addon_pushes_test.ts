import { deepStrictEqual, doesNotMatch, equal, match } from "node:assert/strict";
import { createAutomationDeploy } from "../mod.ts";
import {
  ATTRIBUTES_FILE,
  createDeployFixture,
  type DeployFixture,
  type Files,
  GENERATED_TYPES,
  readTree,
  RecordingLogger,
  SDK_SOURCE_DIR,
  VALID_ENTRYPOINT,
} from "./fixtures.ts";

const MORE_TYPES = `${GENERATED_TYPES}export const MORE = 1;\n`;

async function deployFirstCommit(fx: DeployFixture, logger: RecordingLogger): Promise<string> {
  await fx.repository.commitAndPush({ "main.ts": VALID_ENTRYPOINT }, { signWith: fx.user });
  await fx.start(createAutomationDeploy({ ...fx.config, logger }, fx.ha));
  equal(fx.ha.lastState?.state, "ok");
  await fx.repository.pull();
  return (await fx.repository.remoteLog())[0];
}

function assertSkipped(logger: RecordingLogger, tip: string, reason: RegExp): void {
  const skipped = logger.messages("warn").filter((message) => /skipped publishing/i.test(message));
  equal(skipped.length > 0, true, `a skipped publish is logged: ${logger.messages("warn").join("\n")}`);
  match(skipped.at(-1)!, new RegExp(tip));
  match(skipped.at(-1)!, reason);
}

Deno.test("with the attributes file emptied on the git host by an unsigned commit, a publish is skipped and nothing reaches the host in plaintext", async () => {
  await using fx = await createDeployFixture();
  const logger = new RecordingLogger();
  await deployFirstCommit(fx, logger);
  const downgrade = await fx.repository.commitAndPush({ [ATTRIBUTES_FILE]: "" });
  const plaintextBefore = await fx.repository.plaintextBlobsOnHost();

  await fx.typegen.regenerate(MORE_TYPES);

  equal((await fx.repository.remoteLog())[0], downgrade);
  deepStrictEqual(await fx.repository.plaintextBlobsOnHost(), plaintextBefore);
  assertSkipped(logger, downgrade, new RegExp(`Commit ${downgrade} is not signed`));
});

Deno.test("with a signed commit on the git host that holds plaintext, a publish is skipped", async () => {
  await using fx = await createDeployFixture();
  const logger = new RecordingLogger();
  await deployFirstCommit(fx, logger);
  const leak = await fx.repository.commitAndPush(
    { "lib/alarm.ts": "export const code = 1234;\n" },
    { signWith: fx.user, plaintext: true },
  );

  await fx.typegen.regenerate(MORE_TYPES);

  equal((await fx.repository.remoteLog())[0], leak);
  assertSkipped(logger, leak, /has lib\/alarm.ts in plaintext/);
});

Deno.test("a publish on a verified tip goes through and stores only ciphertext", async () => {
  await using fx = await createDeployFixture();
  const logger = new RecordingLogger();
  await deployFirstCommit(fx, logger);
  const userTip = await fx.repository.commitAndPush(
    { "lib/porch.ts": "export const porch = 1;\n" },
    { signWith: fx.user },
  );

  await fx.typegen.regenerate(MORE_TYPES);

  const [published, parent] = await fx.repository.remoteLog();
  equal(parent, userTip);
  equal(await fx.repository.isSignedBy(published, fx.addonSigning), true);
  equal(
    await fx.repository.remoteGit("log", "-1", "--format=%B", published),
    "chore(typehass): publish the SDK and generated types",
  );
  equal((await fx.repository.remoteFile("sdk/generated/mod.ts")).startsWith(MORE_TYPES), true);
  deepStrictEqual(await fx.repository.plaintextBlobsOnHost(), []);
});

Deno.test("an SDK publish whose commit would hold a plaintext blob is refused before the push, and the error is logged", async () => {
  await using fx = await createDeployFixture();
  const logger = new RecordingLogger();
  const sdkSourceDir = `${fx.dir}/sdk-source`;
  await writeFiles(sdkSourceDir, await readTree(SDK_SOURCE_DIR));
  await deployFirstCommit(fx, logger);
  const before = await fx.repository.remoteLog();
  await Deno.writeTextFile(`${sdkSourceDir}/${ATTRIBUTES_FILE}`, "* -filter\n");

  await fx.start(createAutomationDeploy({ ...fx.config, sdkSourceDir, logger }, fx.ha));

  deepStrictEqual(await fx.repository.remoteLog(), before);
  deepStrictEqual(await fx.repository.plaintextBlobsOnHost(), []);
  assertPushRefusalLogged(logger, `sdk/${ATTRIBUTES_FILE}`);
});

const PLAINTEXT_IN_PROJECT = {
  "a nested attributes file": {
    path: `lib/${ATTRIBUTES_FILE}`,
    create: (file: string) => Deno.writeTextFile(file, "* -filter\n"),
  },
  "a symbolic link": {
    path: "lib/secrets.ts",
    create: (file: string) => Deno.symlink("/config/secrets.yaml", file),
  },
};

for (const [name, { path, create }] of Object.entries(PLAINTEXT_IN_PROJECT)) {
  Deno.test(`a seed whose commit would hold ${name} is refused before the push, and the error is logged`, async () => {
    await using fx = await createDeployFixture();
    const logger = new RecordingLogger();
    await writeFiles(fx.projectDir, { "main.ts": VALID_ENTRYPOINT, "lib/kitchen.ts": "export const kitchen = 1;\n" });
    await create(`${fx.projectDir}/${path}`);

    await createAutomationDeploy({ ...fx.config, logger }, fx.ha).deployNow();

    deepStrictEqual(await fx.repository.remoteLog().catch(() => []), []);
    assertPushRefusalLogged(logger, path);
  });

  Deno.test(`a seed refused for ${name} shows as unencrypted_commit naming the path, and says nothing reached the git host`, async () => {
    await using fx = await createDeployFixture();
    await writeFiles(fx.projectDir, { "main.ts": VALID_ENTRYPOINT, "lib/kitchen.ts": "export const kitchen = 1;\n" });
    await create(`${fx.projectDir}/${path}`);

    await createAutomationDeploy(fx.config, fx.ha).deployNow();

    equal(fx.ha.lastState?.state, "unencrypted_commit");
    equal(fx.ha.lastState?.deployedCommit, undefined);
    equal(fx.ha.lastState?.candidateCommit, undefined);
    match(fx.ha.lastState?.detail ?? "", new RegExp(`^Refused to push the seed: Commit [0-9a-f]{40} .*${path}`));
    const message = fx.ha.lastNotification?.message ?? "";
    match(message, new RegExp(path));
    match(message, /Nothing was pushed/);
    match(message, /\/config\/typehass/);
    doesNotMatch(message, /already has/);
  });
}

function assertPushRefusalLogged(logger: RecordingLogger, path: string): void {
  const logged = [...logger.messages("warn"), ...logger.messages("error")];
  const refusal = logged.find((message) => /refused to push/i.test(message));
  equal(refusal !== undefined, true, `a refused push is logged: ${logged.join("\n")}`);
  equal(refusal!.includes(path), true, `"${refusal}" names ${path}`);
}

async function writeFiles(dir: string, files: Files): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = `${dir}/${path}`;
    await Deno.mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true });
    await Deno.writeTextFile(target, content);
  }
}

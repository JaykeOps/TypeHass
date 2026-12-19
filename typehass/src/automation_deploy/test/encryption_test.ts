import { deepStrictEqual, equal, match } from "node:assert/strict";
import { createAutomationDeploy } from "../mod.ts";
import {
  ATTRIBUTES_FILE,
  createDeployFixture,
  GENERATED_TYPES,
  isGitCryptCiphertext,
  readTree,
  RecordingLogger,
  VALID_ENTRYPOINT,
} from "./fixtures.ts";

const LIGHTS = 'export const lights = ["light.kitchen"];\n';

Deno.test("an encrypted, signed commit deploys, and the files mirrored onto Home Assistant are plaintext", async () => {
  await using fx = await createDeployFixture();
  const sha = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT, "lib/lights.ts": LIGHTS },
    { signWith: fx.user },
  );
  equal(isGitCryptCiphertext(await fx.repository.remoteBlob("lib/lights.ts")), true);

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  deepStrictEqual(fx.ha.lastState, { state: "ok", deployedCommit: sha, detail: `Deployed ${sha}` });
  const tree = await readTree(fx.projectDir);
  equal(tree["main.ts"], VALID_ENTRYPOINT);
  equal(tree["lib/lights.ts"], LIGHTS);
  equal(fx.ha.restarts, 1);
});

const NOT_A_KEY = {
  "a missing key": undefined,
  "an empty key": "  ",
  "text that isn't base64": "not a key!",
  "base64 of something else": btoa("just some text"),
};

for (const [name, repositoryEncryptionKey] of Object.entries(NOT_A_KEY)) {
  Deno.test(`with ${name}, the Add-on is not_configured, seeds nothing and shows the git-crypt commands`, async () => {
    await using fx = await createDeployFixture();
    await Deno.writeTextFile(`${fx.projectDir}/main.ts`, VALID_ENTRYPOINT);
    const logger = new RecordingLogger();
    const deploy = createAutomationDeploy({ ...fx.config, repositoryEncryptionKey, logger }, fx.ha);

    await fx.start(deploy);

    equal(deploy.configured, false);
    equal(fx.ha.lastState?.state, "not_configured");
    match(fx.ha.lastState?.detail ?? "", /repository encryption key/i);
    deepStrictEqual(await fx.repository.remoteLog().catch(() => []), []);
    const message = fx.ha.lastNotification?.message ?? "";
    const log = [...logger.messages("warn"), ...logger.messages("error")].join("\n");
    for (const text of [message, log]) {
      match(text, /git-crypt keygen/);
      match(text, /base64/);
      match(text, /repository_encryption_key/);
    }
  });
}

Deno.test("the setup guide shows the commands and the details that a missing or malformed key gives", async () => {
  const guide = await Deno.readTextFile(new URL("../../../DOCS.md", import.meta.url));
  for (const repositoryEncryptionKey of [undefined, "not a key"]) {
    await using fx = await createDeployFixture();
    await createAutomationDeploy({ ...fx.config, repositoryEncryptionKey }, fx.ha).deployNow();

    const commands = [...(fx.ha.lastNotification?.message ?? "").matchAll(/^ {3}((?:git-crypt|base64) .+)$/gm)]
      .map((line) => line[1]);
    equal(commands.length, 2);
    for (const command of commands) equal(guide.includes(command), true, `the guide shows \`${command}\``);
    const detail = fx.ha.lastState?.detail ?? "";
    equal(guide.includes(detail), true, `the guide quotes the detail "${detail}"`);
  }
});

Deno.test("the guide unlocks a clone with the key file it creates", async () => {
  const guide = await Deno.readTextFile(new URL("../../../DOCS.md", import.meta.url));
  const keyFile = guide.match(/^git-crypt keygen (\S+)$/m)?.[1];

  equal(keyFile !== undefined && guide.includes(`git-crypt unlock ${keyFile}`), true);
});

Deno.test("a truncated key is not_configured and says it isn't a git-crypt key", async () => {
  await using fx = await createDeployFixture();
  const truncated = btoa(atob(fx.encryptionKey.base64).slice(0, 100));
  const deploy = createAutomationDeploy({ ...fx.config, repositoryEncryptionKey: truncated }, fx.ha);

  await deploy.deployNow();

  equal(deploy.configured, false);
  equal(fx.ha.lastState?.state, "not_configured");
  match(fx.ha.lastState?.detail ?? "", /not a git-crypt key/);
  match(fx.ha.lastNotification?.message ?? "", /git-crypt keygen/);
});

Deno.test("a key pasted with line breaks, as base64 wraps it, is accepted", async () => {
  await using fx = await createDeployFixture();
  const wrapped = fx.encryptionKey.base64.replace(/.{76}/g, "$&\n");
  const sha = await fx.repository.commitAndPush({ "main.ts": VALID_ENTRYPOINT }, { signWith: fx.user });

  await createAutomationDeploy({ ...fx.config, repositoryEncryptionKey: wrapped }, fx.ha).deployNow();

  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, sha);
});

Deno.test("publishes leave only ciphertext in sdk/ and tsconfig.json, and an unchanged publish makes no commit", async () => {
  await using fx = await createDeployFixture();
  const userTip = await fx.repository.commitAndPush({ "main.ts": VALID_ENTRYPOINT }, { signWith: fx.user });
  await Deno.writeTextFile(fx.config.generatedTypesFile, `${GENERATED_TYPES}export const MORE = 1;\n`);

  await fx.start(createAutomationDeploy(fx.config, fx.ha));

  const [published, parent] = await fx.repository.remoteLog();
  equal(parent, userTip);
  const managed = (await fx.repository.remotePaths(published)).filter((path) =>
    path.startsWith("sdk/") || path === "tsconfig.json"
  );
  equal(managed.includes("sdk/generated/mod.ts"), true);
  equal(managed.includes("tsconfig.json"), true);
  for (const path of managed) {
    equal(isGitCryptCiphertext(await fx.repository.remoteBlob(path, published)), true, path);
  }

  await fx.start(createAutomationDeploy(fx.config, fx.ha));

  deepStrictEqual(await fx.repository.remoteLog(), [published, userTip]);
});

Deno.test("with the attributes file emptied on the git host, a publish still stores the SDK encrypted", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush({ "main.ts": VALID_ENTRYPOINT }, { signWith: fx.user });
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await fx.start(deploy);
  const downgrade = await fx.repository.commitAndPush({ [ATTRIBUTES_FILE]: "" });

  await fx.typegen.regenerate(`${GENERATED_TYPES}export const MORE = 1;\n`);

  const [published, parent] = await fx.repository.remoteLog();
  equal(parent, downgrade);
  equal(isGitCryptCiphertext(await fx.repository.remoteBlob("sdk/generated/mod.ts", published)), true);
  equal(isGitCryptCiphertext(await fx.repository.remoteBlob("tsconfig.json", published)), true);
});

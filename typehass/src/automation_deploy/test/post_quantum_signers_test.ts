import { deepStrictEqual, equal, match } from "node:assert/strict";
import { createAutomationDeploy } from "../mod.ts";
import {
  createDeployFixture,
  createSshKey,
  type DeployFixture,
  FIDO_PUBLIC_KEY,
  readTree,
  RecordingLogger,
  type SshKeyType,
  VALID_ENTRYPOINT,
} from "./fixtures.ts";

async function userKey(fx: DeployFixture, type: SshKeyType): Promise<string> {
  return (await createSshKey(`${fx.dir}/keys`, `user-${type}`, type)).publicKey;
}

async function assertRefusedAsNonPostQuantum(
  fx: DeployFixture,
  allowedSigners: string[],
  nonPostQuantum: string[],
): Promise<void> {
  await fx.repository.commitAndPush({ "main.ts": VALID_ENTRYPOINT }, { signWith: fx.user });
  const logger = new RecordingLogger();
  const deploy = createAutomationDeploy({ ...fx.config, allowedSigners, logger }, fx.ha);

  await fx.start(deploy);

  equal(deploy.configured, false);
  equal(fx.ha.lastState?.state, "not_configured");
  deepStrictEqual(await readTree(fx.projectDir), {});
  equal(fx.ha.restarts, 0);
  const message = fx.ha.lastNotification?.message ?? "";
  const log = logger.messages("error").join("\n");
  for (const key of nonPostQuantum) {
    equal(message.includes(key), true, `the notification names ${key}`);
    equal(log.includes(key), true, `the error log names ${key}`);
  }
  match(message, /ssh-keygen -t mldsa44-ed25519/);
  match(log, /ssh-keygen -t mldsa44-ed25519/);
}

Deno.test("a commit signed with a listed mldsa44-ed25519 key deploys", async () => {
  await using fx = await createDeployFixture();
  match(fx.user.publicKey, /^ssh-mldsa44-ed25519 /);
  const sha = await fx.repository.commitAndPush({ "main.ts": VALID_ENTRYPOINT }, { signWith: fx.user });

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, sha);
  equal(fx.ha.restarts, 1);
});

Deno.test("a list holding only a non-post-quantum key is not_configured and names the key", async () => {
  await using fx = await createDeployFixture();
  const nonPostQuantum = await userKey(fx, "ed25519");

  await assertRefusedAsNonPostQuantum(fx, [nonPostQuantum], [nonPostQuantum]);
});

Deno.test("a non-post-quantum key next to a composite key is not_configured, and only the non-post-quantum key is named", async () => {
  await using fx = await createDeployFixture();
  const nonPostQuantum = await userKey(fx, "ed25519");

  await assertRefusedAsNonPostQuantum(fx, [fx.user.publicKey, nonPostQuantum], [nonPostQuantum]);
  equal(fx.ha.lastNotification?.message.includes(fx.user.publicKey), false);
});

Deno.test("RSA, ECDSA, Ed25519 and hardware-backed keys are each named as non-post-quantum keys", async () => {
  await using fx = await createDeployFixture();
  const nonPostQuantum = [
    await userKey(fx, "rsa"),
    await userKey(fx, "ecdsa"),
    await userKey(fx, "ed25519"),
    FIDO_PUBLIC_KEY,
  ];

  await assertRefusedAsNonPostQuantum(fx, [fx.user.publicKey, ...nonPostQuantum], nonPostQuantum);
});

Deno.test("a commit signed with an unlisted non-post-quantum key is refused as unsigned_commit", async () => {
  await using fx = await createDeployFixture();
  match(fx.nonPostQuantumAttacker.publicKey, /^ssh-ed25519 /);
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await fx.repository.commitAndPush({ "main.ts": VALID_ENTRYPOINT }, { signWith: fx.user });
  await deploy.deployNow();
  const deployed = await readTree(fx.projectDir);

  const tip = await fx.repository.commitAndPush(
    { "main.ts": `${VALID_ENTRYPOINT}export const evil = true;\n` },
    { signWith: fx.nonPostQuantumAttacker },
  );
  await deploy.deployNow();

  equal(fx.ha.lastState?.state, "unsigned_commit");
  equal(fx.ha.lastState?.candidateCommit, tip);
  deepStrictEqual(await readTree(fx.projectDir), deployed);
  equal(fx.ha.restarts, 1);
});

Deno.test("the setup guide shows the command and the detail that a non-post-quantum key's error gives", async () => {
  await using fx = await createDeployFixture();
  const nonPostQuantum = await userKey(fx, "ed25519");
  await assertRefusedAsNonPostQuantum(fx, [nonPostQuantum], [nonPostQuantum]);
  const guide = await Deno.readTextFile(new URL("../../../DOCS.md", import.meta.url));

  const command = fx.ha.lastNotification?.message.match(/^\s*(ssh-keygen .+)$/m)?.[1];
  equal(command !== undefined && guide.includes(command), true, `the guide shows \`${command}\``);
  const detail = fx.ha.lastState?.detail?.split(":")[0];
  equal(detail !== undefined && guide.includes(detail), true, `the guide quotes the detail "${detail}"`);
});

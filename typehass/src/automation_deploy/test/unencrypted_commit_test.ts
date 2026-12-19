import { deepStrictEqual, equal, match } from "node:assert/strict";
import { createAutomationDeploy } from "../mod.ts";
import {
  ATTRIBUTES_FILE,
  createDeployFixture,
  type DeployFixture,
  ENCRYPTION_RULES,
  readTree,
  VALID_ENTRYPOINT,
} from "./fixtures.ts";

async function deployFirstCommit(fx: DeployFixture): Promise<string> {
  const deployed = await fx.repository.commitAndPush({ "main.ts": VALID_ENTRYPOINT }, { signWith: fx.user });
  await createAutomationDeploy(fx.config, fx.ha).deployNow();
  equal(fx.ha.lastState?.state, "ok");
  return deployed;
}

function assertRefused(fx: DeployFixture, options: { commit: string; path: string; deployed?: string }): void {
  equal(fx.ha.lastState?.state, "unencrypted_commit");
  equal(fx.ha.lastState?.deployedCommit, options.deployed);
  const detail = fx.ha.lastState?.detail ?? "";
  const message = fx.ha.lastNotification?.message ?? "";
  for (const text of [detail, message]) {
    match(text, new RegExp(options.commit));
    equal(text.includes(options.path), true, `"${text}" names ${options.path}`);
  }
}

Deno.test("a signed commit with one plaintext file is unencrypted_commit, naming the commit and the path", async () => {
  await using fx = await createDeployFixture();
  const deployed = await deployFirstCommit(fx);
  const before = await readTree(fx.projectDir);
  const tip = await fx.repository.commitAndPush(
    { "lib/alarm.ts": "export const code = 1234;\n" },
    { signWith: fx.user, plaintext: true },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  assertRefused(fx, { commit: tip, path: "lib/alarm.ts", deployed });
  equal(fx.ha.lastState?.candidateCommit, tip);
  equal(fx.ha.restarts, 1);
  equal(JSON.stringify(await readTree(fx.projectDir)), JSON.stringify(before));
});

const ATTRIBUTES_CHANGES = {
  "alters": "* filter=git-crypt diff=git-crypt\n",
  "empties": "",
};

for (const [change, content] of Object.entries(ATTRIBUTES_CHANGES)) {
  Deno.test(`a signed commit that ${change} the attributes file is unencrypted_commit`, async () => {
    await using fx = await createDeployFixture();
    const deployed = await deployFirstCommit(fx);
    const tip = await fx.repository.commitAndPush({ [ATTRIBUTES_FILE]: content }, { signWith: fx.user });

    await createAutomationDeploy(fx.config, fx.ha).deployNow();

    assertRefused(fx, { commit: tip, path: ATTRIBUTES_FILE, deployed });
  });
}

Deno.test("a signed commit that deletes the attributes file is unencrypted_commit", async () => {
  await using fx = await createDeployFixture();
  const deployed = await deployFirstCommit(fx);
  const tip = await fx.repository.commitAndPush({}, { signWith: fx.user, delete: [ATTRIBUTES_FILE] });

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  assertRefused(fx, { commit: tip, path: ATTRIBUTES_FILE, deployed });
});

Deno.test("a signed commit adding a nested attributes file is unencrypted_commit", async () => {
  await using fx = await createDeployFixture();
  const deployed = await deployFirstCommit(fx);
  const tip = await fx.repository.commitAndPush(
    { "lib/.gitattributes": "alarm.ts !filter !diff\n" },
    { signWith: fx.user },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  assertRefused(fx, { commit: tip, path: "lib/.gitattributes", deployed });
});

Deno.test("a signed commit adding a symbolic link in a directory is unencrypted_commit", async () => {
  await using fx = await createDeployFixture();
  const deployed = await deployFirstCommit(fx);
  await Deno.mkdir(`${fx.repository.workDir}/lib`);
  const tip = await fx.repository.commitAndPush({}, {
    signWith: fx.user,
    symlinks: { "lib/secrets.ts": "../../secrets.ts" },
  });

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  assertRefused(fx, { commit: tip, path: "lib/secrets.ts", deployed });
});

Deno.test("a plaintext file in an intermediate commit that a later commit removes is still refused", async () => {
  await using fx = await createDeployFixture();
  const deployed = await deployFirstCommit(fx);
  const intermediate = await fx.repository.commit(
    { "lib/alarm.ts": "export const code = 1234;\n" },
    { signWith: fx.user, plaintext: true },
  );
  const tip = await fx.repository.commitAndPush({}, { signWith: fx.user, delete: ["lib/alarm.ts"] });

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  assertRefused(fx, { commit: intermediate, path: "lib/alarm.ts", deployed });
  equal(fx.ha.lastState?.candidateCommit, tip);
  match(fx.ha.lastNotification?.message ?? "", /Reset the branch to the deployed commit/);
});

Deno.test("a first deploy whose earlier history holds plaintext is refused, telling the user to create a new repository", async () => {
  await using fx = await createDeployFixture();
  const exposed = await fx.repository.commit(
    { "main.ts": VALID_ENTRYPOINT, "lib/alarm.ts": "export const code = 1234;\n" },
    { signWith: fx.user, plaintext: true },
  );
  await fx.repository.commitAndPush({ [ATTRIBUTES_FILE]: ENCRYPTION_RULES }, {
    signWith: fx.user,
    delete: ["lib/alarm.ts"],
  });

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  assertRefused(fx, { commit: exposed, path: ATTRIBUTES_FILE });
  match(fx.ha.lastNotification?.message ?? "", /Create a new, empty, private Automation repository/);
  deepStrictEqual(await readTree(fx.projectDir), {});
  equal(fx.ha.restarts, 0);
});

Deno.test("a first deploy whose earlier encrypted history holds a plaintext file names that file", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commit({ "main.ts": VALID_ENTRYPOINT }, { signWith: fx.user });
  const exposed = await fx.repository.commit(
    { "lib/alarm.ts": "export const code = 1234;\n" },
    { signWith: fx.user, plaintext: true },
  );
  await fx.repository.commitAndPush({}, { signWith: fx.user, delete: ["lib/alarm.ts"] });

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  assertRefused(fx, { commit: exposed, path: "lib/alarm.ts" });
  match(fx.ha.lastNotification?.message ?? "", /Create a new, empty, private Automation repository/);
});

Deno.test("after an unencrypted_commit refusal, polls of the same tip keep the previous deploy and don't notify again", async () => {
  await using fx = await createDeployFixture();
  const deployed = await deployFirstCommit(fx);
  const tip = await fx.repository.commitAndPush(
    { "lib/alarm.ts": "export const code = 1234;\n" },
    { signWith: fx.user, plaintext: true },
  );
  const pollIntervalSeconds = 0.05;
  await fx.start(createAutomationDeploy({ ...fx.config, pollIntervalSeconds }, fx.ha));
  assertRefused(fx, { commit: tip, path: "lib/alarm.ts", deployed });
  const states = fx.ha.states.length;
  const notifications = fx.ha.notifications.length;

  await new Promise((resolve) => setTimeout(resolve, pollIntervalSeconds * 1000 * 8));

  equal(fx.ha.states.length, states);
  equal(fx.ha.notifications.length, notifications);
  equal(fx.ha.restarts, 1);
  equal(await readTree(fx.projectDir).then((tree) => tree["lib/alarm.ts"]), undefined);
});

Deno.test("an encrypted empty file deploys", async () => {
  await using fx = await createDeployFixture();
  const sha = await fx.repository.commitAndPush({ "main.ts": VALID_ENTRYPOINT, "lib/empty.ts": "" }, {
    signWith: fx.user,
  });

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, sha);
});

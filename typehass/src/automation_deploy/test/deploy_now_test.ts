import { deepStrictEqual, equal, match } from "node:assert/strict";
import { createAutomationDeploy } from "../mod.ts";
import { createDeployFixture, readTree, VALID_ENTRYPOINT } from "./fixtures.ts";

/** Long enough that no test ever sees a second poll. */
const NEVER = 3600;

Deno.test("firing typehass_deploy deploys a pushed signed commit without waiting for a poll", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(
    { ...fx.config, pollIntervalSeconds: NEVER },
    fx.ha,
  );
  await deploy.start();
  // The first poll seeds the empty repository; build on top of the seed.
  await deploy.deployNow();
  await fx.repository.pull();
  try {
    const sha = await fx.repository.commitAndPush(
      { "main.ts": VALID_ENTRYPOINT },
      { signWith: fx.user },
    );

    await fx.ha.fireDeployEvent({});

    equal(fx.ha.lastState?.state, "ok");
    equal(fx.ha.lastState?.deployedCommit, sha);
    equal((await readTree(fx.projectDir))["main.ts"], VALID_ENTRYPOINT);
    equal(fx.ha.restarts, 1);
  } finally {
    await deploy.stop();
  }
});

Deno.test("firing typehass_deploy with nothing new to deploy changes nothing", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(
    { ...fx.config, pollIntervalSeconds: NEVER },
    fx.ha,
  );
  await deploy.start();
  // The first poll seeds the empty repository; build on top of the seed.
  await deploy.deployNow();
  await fx.repository.pull();
  try {
    await fx.repository.commitAndPush(
      { "main.ts": VALID_ENTRYPOINT },
      { signWith: fx.user },
    );
    await fx.ha.fireDeployEvent({});
    const tree = await readTree(fx.projectDir);
    const states = fx.ha.states.length;
    const notifications = fx.ha.notifications.length;

    await fx.ha.fireDeployEvent({});

    deepStrictEqual(await readTree(fx.projectDir), tree);
    equal(fx.ha.states.length, states);
    equal(fx.ha.notifications.length, notifications);
    equal(fx.ha.restarts, 1);
  } finally {
    await deploy.stop();
  }
});

Deno.test("a deploy from typehass_deploy refuses an unsigned commit like a polled one", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(
    { ...fx.config, pollIntervalSeconds: NEVER },
    fx.ha,
  );
  await deploy.start();
  // The first poll seeds the empty repository; build on top of the seed.
  await deploy.deployNow();
  await fx.repository.pull();
  try {
    const deployed = await fx.repository.commitAndPush(
      { "main.ts": VALID_ENTRYPOINT },
      { signWith: fx.user },
    );
    await fx.ha.fireDeployEvent({});
    const tree = await readTree(fx.projectDir);
    const tip = await fx.repository.commitAndPush(
      { "main.ts": "export default function main(): void {}\n" },
      { signWith: fx.attacker },
    );

    await fx.ha.fireDeployEvent({ accept_history_rewrite: true });

    deepStrictEqual(await readTree(fx.projectDir), tree);
    equal(fx.ha.restarts, 1);
    equal(fx.ha.lastState?.state, "unsigned_commit");
    equal(fx.ha.lastState?.deployedCommit, deployed);
    equal(fx.ha.lastState?.candidateCommit, tip);
    match(fx.ha.lastNotification?.message ?? "", new RegExp(tip));
  } finally {
    await deploy.stop();
  }
});

Deno.test("a deploy from typehass_deploy refuses a commit that fails deno check like a polled one", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(
    { ...fx.config, pollIntervalSeconds: NEVER },
    fx.ha,
  );
  await deploy.start();
  // The first poll seeds the empty repository; build on top of the seed.
  await deploy.deployNow();
  await fx.repository.pull();
  try {
    await fx.repository.commitAndPush(
      { "main.ts": VALID_ENTRYPOINT },
      { signWith: fx.user },
    );
    await fx.ha.fireDeployEvent({});
    const tree = await readTree(fx.projectDir);
    const tip = await fx.repository.commitAndPush(
      { "main.ts": `const n: number = "not a number";\n${VALID_ENTRYPOINT}` },
      { signWith: fx.user },
    );

    await fx.ha.fireDeployEvent({});

    deepStrictEqual(await readTree(fx.projectDir), tree);
    equal(fx.ha.restarts, 1);
    equal(fx.ha.lastState?.state, "check_failed");
    equal(fx.ha.lastState?.candidateCommit, tip);
  } finally {
    await deploy.stop();
  }
});

Deno.test("typehass_deploy is ignored once the module is stopped", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(
    { ...fx.config, pollIntervalSeconds: NEVER },
    fx.ha,
  );
  await deploy.start();
  await deploy.stop();
  // The first poll seeded the empty repository; build on top of the seed.
  await fx.repository.pull();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );

  await fx.ha.fireDeployEvent({});

  deepStrictEqual(await readTree(fx.projectDir), {});
  equal(fx.ha.restarts, 0);
});

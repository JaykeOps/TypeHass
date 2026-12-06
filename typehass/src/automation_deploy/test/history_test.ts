import { deepStrictEqual, equal, match } from "node:assert/strict";
import { type AutomationDeploy, createAutomationDeploy } from "../mod.ts";
import {
  collectAddonGarbage,
  createDeployFixture,
  deleteAddonRepository,
  type DeployFixture,
  type Files,
  readTree,
  VALID_ENTRYPOINT,
} from "./fixtures.ts";

const OTHER_ENTRYPOINT = `${VALID_ENTRYPOINT}
export const rewritten = true;
`;

/** Deploy one signed commit, so the tests have a last deployed commit. */
async function deployGoodCommit(fx: DeployFixture): Promise<{
  sha: string;
  tree: Files;
  deploy: AutomationDeploy;
}> {
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  const sha = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await deploy.deployNow();
  equal(fx.ha.lastState?.state, "ok");
  return { sha, tree: await readTree(fx.projectDir), deploy };
}

/** Replace the last commit in the user's clone and force-push it. */
async function forcePushAmended(
  fx: DeployFixture,
  files: Files,
  signWith = fx.user,
): Promise<string> {
  await fx.repository.git("reset", "-q", "--hard", "HEAD^");
  return await fx.repository.commitAndPush(files, { signWith });
}

async function assertRefusedAsRewritten(
  fx: DeployFixture,
  previous: { sha: string; tree: Files },
  tip: string,
): Promise<void> {
  deepStrictEqual(await readTree(fx.projectDir), previous.tree);
  equal(fx.ha.restarts, 1);
  equal(fx.ha.lastState?.state, "history_rewritten");
  equal(fx.ha.lastState?.deployedCommit, previous.sha);
  equal(fx.ha.lastState?.candidateCommit, tip);
  const message = fx.ha.lastNotification?.message ?? "";
  match(message, new RegExp(tip));
  match(message, /typehass_deploy/);
  match(message, /"accept_history_rewrite": true/);
}

Deno.test("a force-pushed tip is refused with history_rewritten and the previous tree stays", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "README.md": "# automations\n" },
    { signWith: fx.user },
  );
  const previous = await deployGoodCommit(fx);

  const tip = await forcePushAmended(fx, { "main.ts": OTHER_ENTRYPOINT });
  await previous.deploy.deployNow();

  await assertRefusedAsRewritten(fx, previous, tip);
});

Deno.test("resetting the branch to an older signed commit is refused as a rewrite", async () => {
  await using fx = await createDeployFixture();
  const older = await fx.repository.commitAndPush(
    { "main.ts": OTHER_ENTRYPOINT },
    { signWith: fx.user },
  );
  const previous = await deployGoodCommit(fx);

  await fx.repository.git("reset", "-q", "--hard", older);
  await fx.repository.push();
  await previous.deploy.deployNow();

  await assertRefusedAsRewritten(fx, previous, older);
});

Deno.test("typehass_deploy with accept_history_rewrite deploys a rewritten tip signed by an allowed key", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "README.md": "# automations\n" },
    { signWith: fx.user },
  );
  const previous = await deployGoodCommit(fx);
  await previous.deploy.start();
  try {
    const tip = await forcePushAmended(fx, { "main.ts": OTHER_ENTRYPOINT });
    await fx.ha.fireDeployEvent({});
    equal(fx.ha.lastState?.state, "history_rewritten");

    await fx.ha.fireDeployEvent({ accept_history_rewrite: true });

    equal((await readTree(fx.projectDir))["main.ts"], OTHER_ENTRYPOINT);
    equal(fx.ha.restarts, 2);
    deepStrictEqual(fx.ha.lastState, {
      state: "ok",
      deployedCommit: tip,
      detail: `Deployed ${tip}`,
    });
  } finally {
    await previous.deploy.stop();
  }
});

Deno.test("accepting a rollback deploys the older commit even with an Add-on commit on top", async () => {
  await using fx = await createDeployFixture();
  const older = await fx.repository.commitAndPush(
    { "main.ts": OTHER_ENTRYPOINT },
    { signWith: fx.user },
  );
  const previous = await deployGoodCommit(fx);
  await fx.repository.git("reset", "-q", "--hard", older);
  await fx.repository.push();
  // The startup publish puts an Add-on commit on the rolled-back tip.
  await fx.start(previous.deploy);
  const [published] = await fx.repository.remoteLog();
  equal(fx.ha.lastState?.state, "history_rewritten");

  await previous.deploy.deployNow({ acceptHistoryRewrite: true });

  equal((await readTree(fx.projectDir))["main.ts"], OTHER_ENTRYPOINT);
  equal(fx.ha.restarts, 2);
  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, published);
});

Deno.test("a late accept_history_rewrite works after git gc in the Add-on's repository", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "README.md": "# automations\n" },
    { signWith: fx.user },
  );
  const previous = await deployGoodCommit(fx);
  const tip = await forcePushAmended(fx, { "main.ts": OTHER_ENTRYPOINT });
  await previous.deploy.deployNow();
  equal(fx.ha.lastState?.state, "history_rewritten");

  await collectAddonGarbage(fx.config);
  await previous.deploy.deployNow({ acceptHistoryRewrite: true });

  equal((await readTree(fx.projectDir))["main.ts"], OTHER_ENTRYPOINT);
  equal(fx.ha.restarts, 2);
  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, tip);
});

Deno.test("a deployed commit missing from the Add-on's repository is history_rewritten, and accepting it deploys", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "README.md": "# automations\n" },
    { signWith: fx.user },
  );
  const previous = await deployGoodCommit(fx);
  const tip = await forcePushAmended(fx, { "main.ts": OTHER_ENTRYPOINT });
  await deleteAddonRepository(fx.config);

  await previous.deploy.deployNow();

  equal(fx.ha.lastState?.state, "history_rewritten");
  match(fx.ha.lastState?.detail ?? "", new RegExp(`${previous.sha}.*missing`));

  await previous.deploy.deployNow({ acceptHistoryRewrite: true });

  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, tip);
  equal(fx.ha.restarts, 2);
});

Deno.test("accept_history_rewrite doesn't deploy an unsigned rewritten tip", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "README.md": "# automations\n" },
    { signWith: fx.user },
  );
  const previous = await deployGoodCommit(fx);
  await fx.repository.git("reset", "-q", "--hard", "HEAD^");
  const tip = await fx.repository.commitAndPush({
    "main.ts": OTHER_ENTRYPOINT,
  });

  await previous.deploy.deployNow({ acceptHistoryRewrite: true });

  deepStrictEqual(await readTree(fx.projectDir), previous.tree);
  equal(fx.ha.restarts, 1);
  equal(fx.ha.lastState?.state, "unsigned_commit");
  equal(fx.ha.lastState?.deployedCommit, previous.sha);
  equal(fx.ha.lastState?.candidateCommit, tip);
  match(fx.ha.lastState?.detail ?? "", new RegExp(tip));
});

Deno.test("accept_history_rewrite doesn't deploy an unsigned commit hidden under an Add-on commit", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "README.md": "# automations\n" },
    { signWith: fx.user },
  );
  const previous = await deployGoodCommit(fx);
  await fx.repository.git("reset", "-q", "--hard", "HEAD^");
  const unsigned = await fx.repository.commitAndPush({
    "main.ts": OTHER_ENTRYPOINT,
  });
  // The startup publish puts an Add-on commit on the unsigned tip.
  await fx.start(previous.deploy);
  const [published] = await fx.repository.remoteLog();

  await previous.deploy.deployNow({ acceptHistoryRewrite: true });

  deepStrictEqual(await readTree(fx.projectDir), previous.tree);
  equal(fx.ha.restarts, 1);
  equal(fx.ha.lastState?.state, "unsigned_commit");
  equal(fx.ha.lastState?.candidateCommit, published);
  match(fx.ha.lastState?.detail ?? "", new RegExp(unsigned));
});

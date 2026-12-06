import { equal, match } from "node:assert/strict";
import { type AutomationDeploy, createAutomationDeploy } from "../mod.ts";
import {
  createDeployFixture,
  type DeployFixture,
  VALID_ENTRYPOINT,
} from "./fixtures.ts";

/** Seconds between polls: short, so a test sees many of them. */
const FAST = 0.05;

/** Resolve once `condition` holds; fail after about ten seconds. */
async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  equal(condition(), true, "condition never held");
}

/** Let several polls run. */
function severalPolls(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, FAST * 1000 * 8));
}

/**
 * Deploy a signed commit, then start polling with an unsigned commit pushed
 * on top. The startup publish puts an Add-on commit on it, which becomes the
 * refused tip.
 */
async function startWithRefusedTip(fx: DeployFixture): Promise<{
  deploy: AutomationDeploy;
  deployed: string;
  tip: string;
}> {
  const deploy = createAutomationDeploy(
    { ...fx.config, pollIntervalSeconds: FAST },
    fx.ha,
  );
  const deployed = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await deploy.deployNow();
  await fx.repository.commitAndPush({
    "lib/porch.ts": "export const porch = 1;\n",
  });
  await fx.start(deploy);
  const [tip] = await fx.repository.remoteLog();
  equal(fx.ha.lastState?.state, "unsigned_commit");
  equal(fx.ha.lastState?.candidateCommit, tip);
  return { deploy, deployed, tip };
}

Deno.test("polls don't re-verify a refused tip or raise its notification again", async () => {
  await using fx = await createDeployFixture();
  const { deploy } = await startWithRefusedTip(fx);
  try {
    const states = fx.ha.states.length;
    const notifications = fx.ha.notifications.length;

    await severalPolls();

    equal(fx.ha.states.length, states);
    equal(fx.ha.notifications.length, notifications);
  } finally {
    await deploy.stop();
  }
});

Deno.test("typehass_deploy retries a refused tip", async () => {
  await using fx = await createDeployFixture();
  const { deploy, tip } = await startWithRefusedTip(fx);
  try {
    const notifications = fx.ha.notifications.length;

    await fx.ha.fireDeployEvent({});

    equal(fx.ha.notifications.length, notifications + 1);
    equal(fx.ha.lastState?.state, "unsigned_commit");
    match(fx.ha.lastNotification?.message ?? "", new RegExp(tip));
  } finally {
    await deploy.stop();
  }
});

Deno.test("a new tip after a refused one is processed by the next poll", async () => {
  await using fx = await createDeployFixture();
  const { deploy } = await startWithRefusedTip(fx);
  try {
    await fx.repository.git("reset", "-q", "--hard", "HEAD^");
    const fixed = await fx.repository.commitAndPush(
      { "lib/porch.ts": "export const porch = 2;\n" },
      { signWith: fx.user },
    );

    await waitFor(() => fx.ha.lastState?.deployedCommit === fixed);

    equal(fx.ha.lastState?.state, "ok");
  } finally {
    await deploy.stop();
  }
});

Deno.test("after a fetch failure, a poll shows the refused tip's state again", async () => {
  await using fx = await createDeployFixture();
  const { deploy, tip } = await startWithRefusedTip(fx);
  const away = `${fx.dir}/remote-away.git`;
  try {
    await Deno.rename(fx.repository.remoteDir, away);
    await waitFor(() => fx.ha.lastState?.state === "fetch_failed");

    await Deno.rename(away, fx.repository.remoteDir);
    await waitFor(() => fx.ha.lastState?.state !== "fetch_failed");

    equal(fx.ha.lastState?.state, "unsigned_commit");
    equal(fx.ha.lastState?.candidateCommit, tip);
    match(fx.ha.lastNotification?.message ?? "", new RegExp(tip));
  } finally {
    await deploy.stop();
  }
});

Deno.test("after a load result, a poll shows the refused tip's state again", async () => {
  await using fx = await createDeployFixture();
  const { deploy, tip } = await startWithRefusedTip(fx);
  try {
    await deploy.reportLoadResult({ ok: true });
    equal(fx.ha.lastState?.state, "ok");

    await waitFor(() => fx.ha.lastState?.state !== "ok");

    equal(fx.ha.lastState?.state, "unsigned_commit");
    equal(fx.ha.lastState?.candidateCommit, tip);
  } finally {
    await deploy.stop();
  }
});

Deno.test("resetting the branch back to the deployed commit after a refusal sets ok", async () => {
  await using fx = await createDeployFixture();
  const { deploy, deployed } = await startWithRefusedTip(fx);
  try {
    await fx.repository.git("reset", "-q", "--hard", deployed);
    await fx.repository.push();

    await waitFor(() => fx.ha.lastState?.state !== "unsigned_commit");

    equal(fx.ha.lastState?.state, "ok");
    equal(fx.ha.lastState?.deployedCommit, deployed);
    equal(fx.ha.lastState?.candidateCommit, undefined);
  } finally {
    await deploy.stop();
  }
});

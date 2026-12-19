import { deepStrictEqual, ok } from "node:assert/strict";
import { type CommandResult, GitHost } from "./harness.ts";

async function withHost(test: (host: GitHost) => Promise<void>): Promise<void> {
  const dir = await Deno.makeTempDir({ prefix: "clone-guard-" });
  try {
    await test(await GitHost.create(dir));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

function assertRefused(result: CommandResult, commit: string, reason: string): void {
  ok(!result.success, `the fetch was not refused:\n${result.stderr}`);
  ok(result.stderr.includes(`Clone guard: refusing to fetch ${commit}: ${reason}`), result.stderr);
}

const SDK_UPDATE = { "sdk/generated/mod.ts": 'export const ENTITY_IDS = ["light.kitchen"] as const;\n' };

Deno.test("an unsigned commit injected beneath an Add-on commit makes the fetch fail, and the remote-tracking branch doesn't move", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    const before = await clone.remoteTrackingTip();
    const injected = await host.injectCommit({ "lights.ts": await host.repository.remoteBlob("main.ts") });
    await host.pushFromAnotherMachine(SDK_UPDATE, host.keys.addonSigning);

    const fetched = await clone.fetch();

    assertRefused(fetched, injected, "it isn't signed");
    deepStrictEqual(await clone.remoteTrackingTip(), before);
  }));

Deno.test("a commit signed by a key that isn't an Allowed signer makes the fetch fail", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    const before = await clone.remoteTrackingTip();
    const forged = await host.pushFromAnotherMachine({ "lights.ts": "export const lights = 1;\n" }, host.keys.attacker);

    const fetched = await clone.fetch();

    assertRefused(fetched, forged, "it's signed by a key that isn't an Allowed signer");
    deepStrictEqual(await clone.remoteTrackingTip(), before);
  }));

Deno.test("a commit signed by the Add-on that changes more than its managed paths makes the fetch fail", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    const commit = await host.pushFromAnotherMachine(
      { ...SDK_UPDATE, "lights.ts": "export const lights = 1;\n" },
      host.keys.addonSigning,
    );

    assertRefused(await clone.fetch(), commit, "it's signed by the Add-on but changes lights.ts");
  }));

Deno.test("a merge signed by the Add-on makes the fetch fail", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    const { repository, keys } = host;
    await repository.git("checkout", "-q", "-b", "side");
    await repository.commit({ "lights.ts": "export const lights = 1;\n" }, { signWith: keys.attacker });
    await repository.git("checkout", "-q", repository.branch);
    await repository.commit(SDK_UPDATE, { signWith: keys.addonSigning });
    const merge = await repository.merge("side", { signWith: keys.addonSigning });
    await repository.push();

    assertRefused(await clone.fetch(), merge, "it's a merge signed by the Add-on");
  }));

Deno.test("signed commits and Add-on commits fetch, and the user builds on them", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    await host.pushFromAnotherMachine({ "lights.ts": "export const lights = 1;\n" }, host.keys.user);
    const tip = await host.pushFromAnotherMachine(SDK_UPDATE, host.keys.addonSigning);

    await clone.pullRebase();

    deepStrictEqual(await clone.remoteTrackingTip(), tip);
    deepStrictEqual(await clone.git("rev-parse", "HEAD"), tip);
  }));

Deno.test("a fresh clone verifies all history, accepting the Add-on-signed seed as the root", () =>
  withHost(async (host) => {
    await host.pushFromAnotherMachine({ "lights.ts": "export const lights = 1;\n" }, host.keys.user);
    await host.pushFromAnotherMachine(SDK_UPDATE, host.keys.addonSigning);
    const clone = await host.clone("laptop");

    const installed = await clone.tryInstallCloneGuard();

    ok(installed.success, installed.stderr);
  }));

Deno.test("a fresh clone refuses history with an unsigned commit beneath signed ones", () =>
  withHost(async (host) => {
    const injected = await host.injectCommit({ "lights.ts": await host.repository.remoteBlob("main.ts") });
    await host.pushFromAnotherMachine({ "heating.ts": "export const heating = 1;\n" }, host.keys.user);
    await host.pushFromAnotherMachine(SDK_UPDATE, host.keys.addonSigning);
    const clone = await host.clone("laptop");

    assertRefused(await clone.tryInstallCloneGuard(), injected, "it isn't signed");
  }));

Deno.test("the host rolling the branch back to an older signed commit is refused", () =>
  withHost(async (host) => {
    const older = await host.pushFromAnotherMachine({ "lights.ts": "export const lights = 1;\n" }, host.keys.user);
    const newer = await host.pushFromAnotherMachine({ "lights.ts": "export const lights = 2;\n" }, host.keys.user);
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    await host.resetBranch(older);

    const fetched = await clone.fetch();

    assertRefused(fetched, older, `it rewrites origin/main, last verified at ${newer}`);
    deepStrictEqual(await clone.remoteTrackingTip(), newer);
  }));

Deno.test("the user's own force-push from this clone goes through", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    await clone.commit({ "lights.ts": "export const lights = 1;\n" });
    await clone.push();
    await clone.git("reset", "-q", "--hard", "HEAD~1");
    const rewritten = await clone.commit({ "lights.ts": "export const lights = 2;\n" });

    const pushed = await clone.forcePush();

    ok(pushed.success, pushed.stderr);
    deepStrictEqual(await host.tip(), rewritten);
    deepStrictEqual(await clone.remoteTrackingTip(), rewritten);
    const fetched = await clone.fetch();
    ok(fetched.success, fetched.stderr);
  }));

Deno.test("a rewrite made from another machine is refused until the accept step, then goes through", () =>
  withHost(async (host) => {
    const seed = await host.tip();
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    await clone.commit({ "lights.ts": "export const lights = 1;\n" });
    await clone.push();
    const rewritten = await host.rewriteFromAnotherMachine(
      seed,
      { "lights.ts": "export const lights = 2;\n" },
      host.keys.user,
    );

    const refused = await clone.fetch();
    await clone.git("config", "typehass.acceptRewrite", rewritten);
    const accepted = await clone.fetch();

    ok(refused.stderr.includes(`Clone guard: refusing to fetch ${rewritten}: it rewrites origin/main`), refused.stderr);
    ok(accepted.success, accepted.stderr);
    deepStrictEqual(await clone.remoteTrackingTip(), rewritten);
  }));

Deno.test("the accept step still refuses an unsigned commit in the rewritten history", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    await clone.commit({ "lights.ts": "export const lights = 1;\n" });
    await clone.push();
    await host.resetBranch(await clone.git("rev-parse", "HEAD~1"));
    const injected = await host.injectCommit({ "heating.ts": await host.repository.remoteBlob("main.ts") });

    await clone.git("config", "typehass.acceptRewrite", injected);

    assertRefused(await clone.fetch(), injected, "it isn't signed");
  }));

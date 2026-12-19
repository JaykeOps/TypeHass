import { deepStrictEqual, equal, match, ok } from "node:assert/strict";
import { createAutomationDeploy } from "../mod.ts";
import { createDeployFixture, type DeployFixture, GENERATED_TYPES, readTree, VALID_ENTRYPOINT } from "./fixtures.ts";

const NEW_GENERATED_TYPES = `export const ENTITY_IDS = ["light.kitchen", "light.porch"] as const;
export type EntityId = typeof ENTITY_IDS[number];

export const SERVICE_IDS = ["light.turn_on"] as const;
export type ServiceId = typeof SERVICE_IDS[number];
`;

const EVIL_ENTRYPOINT = `export default function main(): void {}
export const evil = "runs in the house";
`;

async function pullUserClone(fx: DeployFixture): Promise<void> {
  await fx.repository.git("fetch", "-q", "origin");
  await fx.repository.git("merge", "-q", "--ff-only", "origin/main");
}

async function publishedTypesSize(fx: DeployFixture): Promise<number> {
  const blob = await fx.repository.remoteGit("rev-parse", `${fx.repository.branch}:sdk/generated/mod.ts`);
  return Number(await fx.repository.remoteGit("cat-file", "-s", blob));
}

function typesWithLights(count: number): string {
  const lights = Array.from({ length: count }, (_, i) => `"light.light_${String(i).padStart(4, "0")}"`);
  return `export const ENTITY_IDS = [${lights.join(", ")}] as const;
export type EntityId = typeof ENTITY_IDS[number];

export const SERVICE_IDS = ["light.turn_on"] as const;
export type ServiceId = typeof SERVICE_IDS[number];
`;
}

function unmanaged(paths: string[]): string[] {
  return paths.filter((path) => !path.startsWith("sdk/") && path !== "tsconfig.json");
}

Deno.test("at startup, changed types are published as one Add-on-signed commit that touches only managed paths", async () => {
  await using fx = await createDeployFixture();
  const userTip = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await Deno.writeTextFile(fx.config.generatedTypesFile, NEW_GENERATED_TYPES);

  await fx.start(createAutomationDeploy(fx.config, fx.ha));

  const [published, parent] = await fx.repository.remoteLog();
  equal(parent, userTip);
  equal(await fx.repository.isSignedBy(published, fx.addonSigning), true);
  ok((await fx.repository.remoteFile("sdk/generated/mod.ts")).startsWith(NEW_GENERATED_TYPES));
  equal(await fx.repository.remoteFile("main.ts"), VALID_ENTRYPOINT.trimEnd());
  const paths = await fx.repository.changedPaths(published);
  deepStrictEqual(unmanaged(paths), []);
  equal(paths.includes("sdk/generated/mod.ts"), true);
  equal(paths.includes("tsconfig.json"), true);
  deepStrictEqual(
    paths.filter((path) => /^sdk\/(.+\/)?(test\/|[^/]*_test\.ts$)/.test(path)),
    [],
    "the SDK's own tests must not be published",
  );
});

Deno.test("types regenerated while started are published, and not once stopped", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await fx.start(deploy);
  const [atStartup] = await fx.repository.remoteLog();

  await fx.typegen.regenerate(NEW_GENERATED_TYPES);

  const [published, parent] = await fx.repository.remoteLog();
  equal(parent, atStartup);
  equal(await fx.repository.isSignedBy(published, fx.addonSigning), true);
  ok((await fx.repository.remoteFile("sdk/generated/mod.ts")).startsWith(NEW_GENERATED_TYPES));

  await deploy.stop();
  await fx.typegen.regenerate(GENERATED_TYPES);

  equal((await fx.repository.remoteLog())[0], published);
});

Deno.test("publishing unchanged SDK and types makes no commit", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await fx.start(createAutomationDeploy(fx.config, fx.ha));
  const published = await fx.repository.remoteLog();

  await fx.typegen.regenerate();
  await fx.start(createAutomationDeploy(fx.config, fx.ha));

  deepStrictEqual(await fx.repository.remoteLog(), published);
});

Deno.test("the published types are padded to a power-of-two size of at least 64 KiB", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );

  await fx.start(createAutomationDeploy(fx.config, fx.ha));

  equal(await publishedTypesSize(fx), 65536);
});

Deno.test("generated types past 64 KiB are padded to the next power of two", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await Deno.writeTextFile(fx.config.generatedTypesFile, typesWithLights(4000));

  await fx.start(createAutomationDeploy(fx.config, fx.ha));

  equal(await publishedTypesSize(fx), 131072);
});

Deno.test("adding an entity that keeps the types in the same size bucket leaves the published size unchanged", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await fx.start(deploy);
  const [before] = await fx.repository.remoteLog();
  const sizeBefore = await publishedTypesSize(fx);

  await fx.typegen.regenerate(NEW_GENERATED_TYPES);

  const [after] = await fx.repository.remoteLog();
  equal(after === before, false);
  equal(await publishedTypesSize(fx), sizeBefore);
});

Deno.test("the padded types still type-check and export the same entity and service IDs", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await Deno.writeTextFile(fx.config.generatedTypesFile, NEW_GENERATED_TYPES);
  await fx.start(createAutomationDeploy(fx.config, fx.ha));

  const clone = `${fx.dir}/laptop`;
  await fx.repository.git("clone", "-q", fx.repository.url, clone);
  const published = `${clone}/sdk/generated/mod.ts`;
  const result = await new Deno.Command(Deno.execPath(), {
    args: ["check", "--no-lock", "--no-config", published],
    env: { NO_COLOR: "1" },
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  equal(result.success, true, new TextDecoder().decode(result.stderr));
  const { ENTITY_IDS, SERVICE_IDS } = await import(`file://${published}`);
  deepStrictEqual(ENTITY_IDS, ["light.kitchen", "light.porch"]);
  deepStrictEqual(SERVICE_IDS, ["light.turn_on"]);
});

Deno.test("a user push that lands during a publish is rebased onto, and both survive", async () => {
  await using fx = await createDeployFixture();
  const base = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  const userCommit = await fx.repository.commit(
    { "lib/porch.ts": "export const porch = 1;\n" },
    { signWith: fx.user },
  );
  await fx.repository.pushDuringNextPush();
  await Deno.writeTextFile(fx.config.generatedTypesFile, NEW_GENERATED_TYPES);

  await fx.start(createAutomationDeploy(fx.config, fx.ha));

  const [published, ...rest] = await fx.repository.remoteLog();
  deepStrictEqual(rest, [userCommit, base]);
  equal(await fx.repository.isSignedBy(published, fx.addonSigning), true);
  equal(await fx.repository.isSignedBy(userCommit, fx.user), true);
  deepStrictEqual(unmanaged(await fx.repository.changedPaths(published)), []);
  equal(
    await fx.repository.remoteFile("lib/porch.ts"),
    "export const porch = 1;",
  );
  ok((await fx.repository.remoteFile("sdk/generated/mod.ts")).startsWith(NEW_GENERATED_TYPES));
});

Deno.test("a published commit alone doesn't redeploy, and a user commit on top of it deploys normally", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await fx.start(deploy);
  equal(fx.ha.restarts, 1);
  await fx.typegen.regenerate(NEW_GENERATED_TYPES);
  const statesBefore = fx.ha.states.length;

  await deploy.deployNow();

  equal(fx.ha.restarts, 1);
  equal(fx.ha.states.length, statesBefore);

  await pullUserClone(fx);
  const tip = await fx.repository.commitAndPush(
    { "lib/porch.ts": "export const porch = 1;\n" },
    { signWith: fx.user },
  );
  await deploy.deployNow();

  equal(fx.ha.restarts, 2);
  deepStrictEqual(fx.ha.lastState, {
    state: "ok",
    deployedCommit: tip,
    detail: `Deployed ${tip}`,
  });
  equal(
    (await readTree(fx.projectDir))["lib/porch.ts"],
    "export const porch = 1;\n",
  );
});

Deno.test("a commit signed by the Add-on's key that touches a user file is refused", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  const previous = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await deploy.deployNow();
  const tree = await readTree(fx.projectDir);

  const tip = await fx.repository.commitAndPush(
    { "sdk/mod.ts": "export {};\n", "main.ts": EVIL_ENTRYPOINT },
    { signWith: fx.addonSigning },
  );
  await deploy.deployNow();

  deepStrictEqual(await readTree(fx.projectDir), tree);
  equal(fx.ha.restarts, 1);
  equal(fx.ha.lastState?.state, "unsigned_commit");
  equal(fx.ha.lastState?.deployedCommit, previous);
  match(fx.ha.lastState?.detail ?? "", new RegExp(tip));
});

Deno.test("a commit that changes only managed paths but is signed by the Add-on transport key is refused", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  const previous = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await deploy.deployNow();
  const tree = await readTree(fx.projectDir);

  const tip = await fx.repository.commitAndPush(
    { "sdk/mod.ts": "export const forged = 1;\n" },
    { signWith: fx.addonTransport },
  );
  await deploy.deployNow();

  deepStrictEqual(await readTree(fx.projectDir), tree);
  equal(fx.ha.restarts, 1);
  equal(fx.ha.lastState?.state, "unsigned_commit");
  equal(fx.ha.lastState?.deployedCommit, previous);
  match(fx.ha.lastState?.detail ?? "", new RegExp(tip));
});

Deno.test("a merge commit signed by the Add-on's key is refused even if it touches only managed paths", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await deploy.deployNow();
  const tree = await readTree(fx.projectDir);

  await fx.repository.git("checkout", "-q", "-b", "side");
  await fx.repository.commit(
    { "sdk/extra.ts": "export const extra = 1;\n" },
    { signWith: fx.addonSigning },
  );
  await fx.repository.git("checkout", "-q", "main");
  await fx.repository.commit(
    { "sdk/other.ts": "export const other = 1;\n" },
    { signWith: fx.addonSigning },
  );
  const merge = await fx.repository.merge("side", { signWith: fx.addonSigning });
  await fx.repository.push();
  await deploy.deployNow();

  deepStrictEqual(await readTree(fx.projectDir), tree);
  equal(fx.ha.restarts, 1);
  equal(fx.ha.lastState?.state, "unsigned_commit");
  match(fx.ha.lastState?.detail ?? "", new RegExp(merge));
});

Deno.test("an Add-on commit doesn't vouch for an unsigned user commit on the first deploy", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush({ "main.ts": EVIL_ENTRYPOINT });

  await fx.start(createAutomationDeploy(fx.config, fx.ha));

  equal(
    await fx.repository.isSignedBy(
      (await fx.repository.remoteLog())[0],
      fx.addonSigning,
    ),
    true,
  );
  deepStrictEqual(await readTree(fx.projectDir), {});
  equal(fx.ha.restarts, 0);
  equal(fx.ha.lastState?.state, "unsigned_commit");
});

Deno.test("on the first deploy, a history of only Add-on commits down to the root is unsigned_commit", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commit(
    { "sdk/mod.ts": "export {};\n" },
    { signWith: fx.addonSigning },
  );
  const tip = await fx.repository.commitAndPush(
    { "sdk/extra.ts": "export const extra = 1;\n" },
    { signWith: fx.addonSigning },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  deepStrictEqual(await readTree(fx.projectDir), {});
  equal(fx.ha.restarts, 0);
  equal(fx.ha.lastState?.state, "unsigned_commit");
  equal(fx.ha.lastState?.candidateCommit, tip);
  match(fx.ha.lastState?.detail ?? "", /no commit signed by an allowed key/);
});

Deno.test("on the first deploy, the Add-on's own commit on a signed user commit is deployed", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await fx.start(createAutomationDeploy(fx.config, fx.ha));
  const [published] = await fx.repository.remoteLog();

  equal((await readTree(fx.projectDir))["main.ts"], VALID_ENTRYPOINT);
  equal(fx.ha.restarts, 1);
  deepStrictEqual(fx.ha.lastState, {
    state: "ok",
    deployedCommit: published,
    detail: `Deployed ${published}`,
  });
});

Deno.test("after a git pull, a local editor resolves typehass and typehass/generated", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    {
      "main.ts": VALID_ENTRYPOINT,
      "deno.json": JSON.stringify({
        imports: {
          "typehass": "./sdk/mod.ts",
          "typehass/": "./sdk/",
          "typehass/generated": "./sdk/generated/mod.ts",
          "typehass/generated/": "./sdk/generated/",
        },
      }),
    },
    { signWith: fx.user },
  );
  await Deno.writeTextFile(fx.config.generatedTypesFile, NEW_GENERATED_TYPES);
  await fx.start(createAutomationDeploy(fx.config, fx.ha));

  const clone = `${fx.dir}/laptop`;
  await fx.repository.git("clone", "-q", fx.repository.url, clone);
  await Deno.writeTextFile(
    `${clone}/editor.ts`,
    `import type { TypeHassContext } from "typehass";
import type { EntityId } from "typehass/generated";

export const porch: EntityId = "light.porch";
export type Context = TypeHassContext;
`,
  );
  const result = await new Deno.Command(Deno.execPath(), {
    args: ["check", "--no-lock", "--config=deno.json", "editor.ts"],
    cwd: clone,
    env: { NO_COLOR: "1" },
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();

  equal(
    result.success,
    true,
    new TextDecoder().decode(result.stderr),
  );
});

Deno.test("publishing while not configured makes no commit", async () => {
  await using fx = await createDeployFixture();
  const tip = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );

  await Deno.writeTextFile(fx.config.generatedTypesFile, NEW_GENERATED_TYPES);
  await fx.start(
    createAutomationDeploy({ ...fx.config, allowedSigners: [] }, fx.ha),
  );
  await fx.start(
    createAutomationDeploy({ ...fx.config, repositoryUrl: undefined }, fx.ha),
  );
  await fx.typegen.regenerate();

  deepStrictEqual(await fx.repository.remoteLog(), [tip]);
});

Deno.test("publishing to a branch that doesn't exist yet makes no commit", async () => {
  await using fx = await createDeployFixture();
  const other = await fx.repository.commit({ "main.ts": VALID_ENTRYPOINT });
  await fx.repository.git("push", "-q", "origin", "HEAD:other");

  await fx.start(createAutomationDeploy(fx.config, fx.ha));
  await fx.typegen.regenerate(NEW_GENERATED_TYPES);

  equal(await fx.repository.remoteGit("branch", "--list", "main"), "");
  equal(await fx.repository.remoteGit("rev-parse", "other"), other);
});

Deno.test("a deploy requested from Home Assistant accepts a published commit without a restart, like a poll", async () => {
  await using fx = await createDeployFixture();
  await fx.start(createAutomationDeploy(fx.config, fx.ha));
  await fx.repository.pull();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await fx.ha.fireDeployEvent({});
  equal(fx.ha.restarts, 1);
  await fx.typegen.regenerate(NEW_GENERATED_TYPES);
  const [published] = await fx.repository.remoteLog();
  const statesBefore = fx.ha.states.length;
  const notificationsBefore = fx.ha.notifications.length;

  await fx.ha.fireDeployEvent({});

  equal(fx.ha.restarts, 1);
  equal(fx.ha.states.length, statesBefore);
  equal(fx.ha.notifications.length, notificationsBefore);

  await pullUserClone(fx);
  const tip = await fx.repository.commitAndPush(
    { "lib/porch.ts": "export const porch = 1;\n" },
    { signWith: fx.user },
  );
  await fx.ha.fireDeployEvent({});

  equal(fx.ha.restarts, 2);
  equal(fx.ha.lastState?.deployedCommit, tip);
  equal((await fx.repository.remoteLog()).includes(published), true);
});

Deno.test("a deploy request or new types while not configured make no commit", async () => {
  await using fx = await createDeployFixture();
  const tip = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await fx.start(
    createAutomationDeploy({ ...fx.config, allowedSigners: [] }, fx.ha),
  );
  await fx.typegen.regenerate(NEW_GENERATED_TYPES);
  await fx.ha.fireDeployEvent({});

  deepStrictEqual(await fx.repository.remoteLog(), [tip]);
  equal(fx.ha.restarts, 0);
});

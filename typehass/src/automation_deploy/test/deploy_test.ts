import { deepStrictEqual, doesNotMatch, equal, match } from "node:assert/strict";
import { ADDON_SIGNING_KEY, ADDON_TRANSPORT_KEY, type AutomationDeploy, createAutomationDeploy } from "../mod.ts";
import {
  createDeployFixture,
  type DeployFixture,
  type Files,
  GENERATED_TYPES,
  readTree,
  RecordingLogger,
  SDK_SOURCE_DIR,
  VALID_ENTRYPOINT,
} from "./fixtures.ts";

/** An entrypoint an attacker would like to see running. */
const EVIL_ENTRYPOINT = `export default function main(): void {}
export const evil = "runs in the house";
`;

/** Deploy one signed commit, so later tests have a previous tree. */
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

async function assertRefusedAsUnsigned(
  fx: DeployFixture,
  previous: { sha: string; tree: Files },
  tip: string,
  offending: string,
): Promise<void> {
  deepStrictEqual(await readTree(fx.projectDir), previous.tree);
  equal(fx.ha.restarts, 1);
  equal(fx.ha.lastState?.state, "unsigned_commit");
  equal(fx.ha.lastState?.deployedCommit, previous.sha);
  equal(fx.ha.lastState?.candidateCommit, tip);
  match(fx.ha.lastState?.detail ?? "", new RegExp(offending));
  match(fx.ha.lastNotification?.message ?? "", new RegExp(offending));
}

Deno.test("a commit signed by an allowed key is deployed", async () => {
  await using fx = await createDeployFixture();
  const sha = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT, "lib/lights.ts": "export const x = 1;\n" },
    { signWith: fx.user },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  const tree = await readTree(fx.projectDir);
  equal(tree["main.ts"], VALID_ENTRYPOINT);
  equal(tree["lib/lights.ts"], "export const x = 1;\n");
  equal(
    tree["sdk/mod.ts"],
    await Deno.readTextFile(`${SDK_SOURCE_DIR}/mod.ts`),
  );
  deepStrictEqual(fx.ha.lastState, {
    state: "ok",
    deployedCommit: sha,
    detail: `Deployed ${sha}`,
  });
  equal(fx.ha.restarts, 1);
});

Deno.test("the SDK's own tests are not deployed with it", async () => {
  await using fx = await createDeployFixture();
  equal(
    sdkTestFiles(prefixed("sdk/", await readTree(SDK_SOURCE_DIR))).length > 0,
    true,
    "the SDK source should have tests for this test to mean anything",
  );
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  equal(fx.ha.lastState?.state, "ok");
  deepStrictEqual(
    sdkTestFiles(Object.keys(await readTree(fx.projectDir))),
    [],
  );
});

/** Paths under sdk/ that are test code: a test/ folder or a `*_test.ts`. */
function sdkTestFiles(paths: string[] | Files): string[] {
  const list = Array.isArray(paths) ? paths : Object.keys(paths);
  return list.filter((path) => /^sdk\/(.+\/)?(test\/|[^/]*_test\.ts$)/.test(path));
}

function prefixed(prefix: string, files: Files): Files {
  return Object.fromEntries(
    Object.entries(files).map(([path, content]) => [prefix + path, content]),
  );
}

Deno.test("a file deleted in the repository is deleted on Home Assistant", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT, "lib/old.ts": "export const old = 1;\n" },
    { signWith: fx.user },
  );
  await deploy.deployNow();

  await fx.repository.commitAndPush({}, {
    signWith: fx.user,
    delete: ["lib/old.ts"],
  });
  await deploy.deployNow();

  const tree = await readTree(fx.projectDir);
  equal(tree["lib/old.ts"], undefined);
  equal(tree["main.ts"], VALID_ENTRYPOINT);
  equal(fx.ha.restarts, 2);
});

Deno.test("files on Home Assistant that aren't in the commit are deleted, except the Add-on's", async () => {
  await using fx = await createDeployFixture();
  await Deno.writeTextFile(`${fx.projectDir}/stray.ts`, "export {};\n");
  await Deno.mkdir(`${fx.projectDir}/sdk/generated`, { recursive: true });
  await Deno.writeTextFile(
    `${fx.projectDir}/sdk/generated/mod.ts`,
    GENERATED_TYPES,
  );
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  const tree = await readTree(fx.projectDir);
  equal(tree["stray.ts"], undefined);
  equal(tree["sdk/generated/mod.ts"], GENERATED_TYPES);
});

Deno.test("dependencies in the committed deno.json are deployed with the typehass imports merged in", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    {
      "deno.json": JSON.stringify({
        imports: { "helpers/": "./vendor/helpers/" },
        tasks: { hello: "echo hello" },
      }),
      "vendor/helpers/greet.ts": "export const greet = (name: string): string => `hi ${name}`;\n",
      "main.ts": `import { greet } from "helpers/greet.ts";
${VALID_ENTRYPOINT}
export const greeting: string = greet("house");
`,
    },
    { signWith: fx.user },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  equal(fx.ha.lastState?.state, "ok");
  deepStrictEqual(
    JSON.parse(await Deno.readTextFile(`${fx.projectDir}/deno.json`)),
    {
      imports: {
        "helpers/": "./vendor/helpers/",
        "typehass": "./sdk/mod.ts",
        "typehass/": "./sdk/",
        "typehass/generated": "./sdk/generated/mod.ts",
        "typehass/generated/": "./sdk/generated/",
      },
      tasks: { hello: "echo hello" },
    },
  );
});

Deno.test("a signed commit whose deno.json is a symbolic link is refused with check_failed, and the link target is untouched", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);
  const outside = `${fx.dir}/outside.json`;
  await Deno.writeTextFile(outside, '{ "untouched": true }\n');

  const tip = await fx.repository.commitAndPush({}, {
    signWith: fx.user,
    symlinks: { "deno.json": outside },
  });
  await previous.deploy.deployNow();

  equal(await Deno.readTextFile(outside), '{ "untouched": true }\n');
  deepStrictEqual(await readTree(fx.projectDir), previous.tree);
  equal(fx.ha.restarts, 1);
  equal(fx.ha.lastState?.state, "check_failed");
  equal(fx.ha.lastState?.candidateCommit, tip);
  match(fx.ha.lastState?.detail ?? "", /deno\.json is a symbolic link/);
  match(fx.ha.lastNotification?.message ?? "", /deno\.json is a symbolic link/);
});

Deno.test("a deploy replaces a symbolic link on Home Assistant without writing through it", async () => {
  await using fx = await createDeployFixture();
  const outside = `${fx.dir}/outside.ts`;
  await Deno.writeTextFile(outside, "// untouched\n");
  await Deno.mkdir(`${fx.projectDir}/lib`);
  await Deno.symlink(outside, `${fx.projectDir}/main.ts`);
  await Deno.symlink(outside, `${fx.projectDir}/lib/lights.ts`);
  const outsideDir = `${fx.dir}/outside-sdk`;
  await Deno.mkdir(outsideDir);
  await Deno.symlink(outsideDir, `${fx.projectDir}/sdk`);
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT, "lib/lights.ts": "export const x = 1;\n" },
    { signWith: fx.user },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  equal(fx.ha.lastState?.state, "ok");
  equal(await Deno.readTextFile(outside), "// untouched\n");
  deepStrictEqual(await readTree(outsideDir), {});
  equal((await Deno.lstat(`${fx.projectDir}/main.ts`)).isFile, true);
  equal((await Deno.lstat(`${fx.projectDir}/sdk`)).isDirectory, true);
  equal(
    await Deno.readTextFile(`${fx.projectDir}/lib/lights.ts`),
    "export const x = 1;\n",
  );
});

Deno.test("a committed deno.json that dropped the typehass imports gets them back", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    {
      "deno.json": JSON.stringify({
        imports: { "typehass": "./somewhere/else.ts" },
      }),
      "main.ts": VALID_ENTRYPOINT,
    },
    { signWith: fx.user },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  const denoJson = JSON.parse(
    await Deno.readTextFile(`${fx.projectDir}/deno.json`),
  );
  equal(denoJson.imports["typehass"], "./sdk/mod.ts");
  equal(denoJson.imports["typehass/generated"], "./sdk/generated/mod.ts");
});

Deno.test("an unsigned tip is refused and the previous tree stays", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);

  const tip = await fx.repository.commitAndPush({
    "main.ts": EVIL_ENTRYPOINT,
  });
  await previous.deploy.deployNow();

  await assertRefusedAsUnsigned(fx, previous, tip, tip);
});

Deno.test("a tip signed by a key that isn't allowed is refused", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);

  const tip = await fx.repository.commitAndPush(
    { "main.ts": EVIL_ENTRYPOINT },
    { signWith: fx.attacker },
  );
  await previous.deploy.deployNow();

  await assertRefusedAsUnsigned(fx, previous, tip, tip);
});

Deno.test("an unsigned tip is refused on the first deploy", async () => {
  await using fx = await createDeployFixture();
  const tip = await fx.repository.commitAndPush({
    "main.ts": VALID_ENTRYPOINT,
  });

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  deepStrictEqual(await readTree(fx.projectDir), {});
  equal(fx.ha.restarts, 0);
  equal(fx.ha.lastState?.state, "unsigned_commit");
  equal(fx.ha.lastState?.candidateCommit, tip);
  match(fx.ha.lastNotification?.message ?? "", new RegExp(tip));
});

Deno.test("an unsigned commit underneath a signed tip is refused", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);

  const unsigned = await fx.repository.commit({
    "main.ts": EVIL_ENTRYPOINT,
  });
  const tip = await fx.repository.commitAndPush(
    { "lib/innocent.ts": "export const ok = true;\n" },
    { signWith: fx.user },
  );
  await previous.deploy.deployNow();

  await assertRefusedAsUnsigned(fx, previous, tip, unsigned);
});

Deno.test("a merge commit not signed by an allowed key is refused", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);

  await fx.repository.git("checkout", "-q", "-b", "feature");
  await fx.repository.commit(
    { "lib/feature.ts": "export const feature = 1;\n" },
    { signWith: fx.user },
  );
  await fx.repository.git("checkout", "-q", "main");
  const merge = await fx.repository.merge("feature");
  const tip = await fx.repository.commitAndPush(
    { "lib/after.ts": "export const after = 1;\n" },
    { signWith: fx.user },
  );
  await previous.deploy.deployNow();

  await assertRefusedAsUnsigned(fx, previous, tip, merge);
});

Deno.test("a merge commit signed by an allowed key is deployed", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);

  await fx.repository.git("checkout", "-q", "-b", "feature");
  await fx.repository.commit(
    { "lib/feature.ts": "export const feature = 1;\n" },
    { signWith: fx.user },
  );
  await fx.repository.git("checkout", "-q", "main");
  const merge = await fx.repository.merge("feature", { signWith: fx.user });
  await fx.repository.push();
  await previous.deploy.deployNow();

  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, merge);
  equal(
    (await readTree(fx.projectDir))["lib/feature.ts"],
    "export const feature = 1;\n",
  );
});

Deno.test("a signed commit with a tampered sdk/ is deployed with the Add-on's own sdk/", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    {
      "main.ts": VALID_ENTRYPOINT,
      "sdk/mod.ts": "export const tampered = true;\n",
      "sdk/backdoor.ts": "export const backdoor = true;\n",
      "sdk/generated/mod.ts": "export const tampered = true;\n",
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: false } }),
    },
    { signWith: fx.user },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  const tree = await readTree(fx.projectDir);
  equal(fx.ha.lastState?.state, "ok");
  equal(
    tree["sdk/mod.ts"],
    await Deno.readTextFile(`${SDK_SOURCE_DIR}/mod.ts`),
  );
  equal(tree["sdk/backdoor.ts"], undefined);
  equal(tree["sdk/generated/mod.ts"], GENERATED_TYPES);
  equal(JSON.parse(tree["tsconfig.json"]).compilerOptions.strict, undefined);
});

Deno.test("the Add-on signing key is never accepted as an allowed signer, even if listed", async () => {
  await using fx = await createDeployFixture();
  const config = {
    ...fx.config,
    allowedSigners: [fx.user.publicKey, fx.addonSigning.publicKey],
  };
  const tip = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.addonSigning },
  );

  await createAutomationDeploy(config, fx.ha).deployNow();

  deepStrictEqual(await readTree(fx.projectDir), {});
  equal(fx.ha.restarts, 0);
  equal(fx.ha.lastState?.state, "unsigned_commit");
  match(fx.ha.lastNotification?.message ?? "", new RegExp(tip));
});

Deno.test("the Add-on transport key is never accepted as an allowed signer, even if listed", async () => {
  await using fx = await createDeployFixture();
  const config = {
    ...fx.config,
    allowedSigners: [fx.user.publicKey, fx.addonTransport.publicKey],
  };
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.addonTransport },
  );

  await createAutomationDeploy(config, fx.ha).deployNow();

  deepStrictEqual(await readTree(fx.projectDir), {});
  equal(fx.ha.restarts, 0);
  // It is an Ed25519 key, so listing it is a Classical key error before the
  // own-key filter runs; the signing key test above covers that filter.
  equal(fx.ha.lastState?.state, "not_configured");
  match(fx.ha.lastState?.detail ?? "", /post-quantum/);
});

Deno.test("a signed commit that fails deno check is refused with check_failed", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);

  const tip = await fx.repository.commitAndPush(
    { "main.ts": `const n: number = "not a number";\n${VALID_ENTRYPOINT}` },
    { signWith: fx.user },
  );
  await previous.deploy.deployNow();

  deepStrictEqual(await readTree(fx.projectDir), previous.tree);
  equal(fx.ha.restarts, 1);
  equal(fx.ha.lastState?.state, "check_failed");
  equal(fx.ha.lastState?.deployedCommit, previous.sha);
  equal(fx.ha.lastState?.candidateCommit, tip);
  const message = fx.ha.lastNotification?.message ?? "";
  match(message, new RegExp(tip));
  match(message, /Type 'string' is not assignable to type 'number'/);
});

Deno.test("an already deployed tip is not deployed again", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);

  await previous.deploy.deployNow();
  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  equal(fx.ha.restarts, 1);
});

Deno.test("polling deploys a pushed commit", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(
    { ...fx.config, pollIntervalSeconds: 0.05 },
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
    for (let i = 0; i < 200 && fx.ha.restarts === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    equal(fx.ha.lastState?.deployedCommit, sha);
  } finally {
    await deploy.stop();
  }
});

Deno.test("on first start the Add-on generates a composite signing key and an Ed25519 transport key, and keeps them", async () => {
  await using fx = await createDeployFixture();
  const config = { ...fx.config, dataDir: `${fx.dir}/fresh-data` };
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );

  await createAutomationDeploy(config, fx.ha).deployNow();
  const signingKey = await Deno.readTextFile(`${config.dataDir}/${ADDON_SIGNING_KEY.file}.pub`);
  const transportKey = await Deno.readTextFile(`${config.dataDir}/${ADDON_TRANSPORT_KEY.file}.pub`);
  await createAutomationDeploy(config, fx.ha).deployNow();

  match(signingKey, /^ssh-mldsa44-ed25519 /);
  match(transportKey, /^ssh-ed25519 /);
  equal(await Deno.readTextFile(`${config.dataDir}/${ADDON_SIGNING_KEY.file}.pub`), signingKey);
  equal(await Deno.readTextFile(`${config.dataDir}/${ADDON_TRANSPORT_KEY.file}.pub`), transportKey);
  equal(fx.ha.lastState?.state, "ok");
});

Deno.test("a file edited on Home Assistant is overwritten by the next deploy and named in a notification", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);
  await Deno.writeTextFile(
    `${fx.projectDir}/main.ts`,
    `${VALID_ENTRYPOINT}// edited with the File Editor\n`,
  );

  await fx.repository.commitAndPush(
    { "lib/lights.ts": "export const x = 1;\n" },
    { signWith: fx.user },
  );
  await previous.deploy.deployNow();

  equal(fx.ha.lastState?.state, "ok");
  equal((await readTree(fx.projectDir))["main.ts"], VALID_ENTRYPOINT);
  equal(fx.ha.discardedEditsNotifications.length, 1);
  match(fx.ha.discardedEditsNotifications[0].message, /`main\.ts`/);
});

Deno.test("a file added on Home Assistant is removed by the next deploy and named in a notification", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);
  await Deno.mkdir(`${fx.projectDir}/lib`, { recursive: true });
  await Deno.writeTextFile(`${fx.projectDir}/lib/added.ts`, "export {};\n");

  await fx.repository.commitAndPush(
    { "lib/lights.ts": "export const x = 1;\n" },
    { signWith: fx.user },
  );
  await previous.deploy.deployNow();

  equal((await readTree(fx.projectDir))["lib/added.ts"], undefined);
  equal(fx.ha.discardedEditsNotifications.length, 1);
  const message = fx.ha.discardedEditsNotifications[0].message;
  match(message, /`lib\/added\.ts`/);
  equal(message.includes("lib/lights.ts"), false);
});

Deno.test("a file deleted on Home Assistant is restored by the next deploy and named in a notification", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT, "lib/kept.ts": "export const k = 1;\n" },
    { signWith: fx.user },
  );
  await deploy.deployNow();
  await Deno.remove(`${fx.projectDir}/lib/kept.ts`);

  await fx.repository.commitAndPush(
    { "lib/lights.ts": "export const x = 1;\n" },
    { signWith: fx.user },
  );
  await deploy.deployNow();

  equal(
    (await readTree(fx.projectDir))["lib/kept.ts"],
    "export const k = 1;\n",
  );
  match(fx.ha.discardedEditsNotifications[0]?.message ?? "", /`lib\/kept\.ts`/);
});

Deno.test("an import added to deno.json on Home Assistant is discarded and named in a notification", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);
  const denoJson = JSON.parse(
    await Deno.readTextFile(`${fx.projectDir}/deno.json`),
  );
  denoJson.imports["extra/"] = "./extra/";
  await Deno.writeTextFile(
    `${fx.projectDir}/deno.json`,
    `${JSON.stringify(denoJson, null, 2)}\n`,
  );

  await fx.repository.commitAndPush(
    { "lib/lights.ts": "export const x = 1;\n" },
    { signWith: fx.user },
  );
  await previous.deploy.deployNow();

  equal(
    JSON.parse(await Deno.readTextFile(`${fx.projectDir}/deno.json`))
      .imports["extra/"],
    undefined,
  );
  match(fx.ha.discardedEditsNotifications[0]?.message ?? "", /`deno\.json`/);
});

Deno.test("the first deploy over a non-empty Automation project names the files it overwrites or deletes", async () => {
  await using fx = await createDeployFixture();
  const existing: Files = {
    "main.ts": "export default function main(): void {}\n",
    "lib/old.ts": "export const old = 1;\n",
    "lib/same.ts": "export const same = 1;\n",
    "deno.json": '{ "imports": {} }\n',
    "tsconfig.json": "{}\n",
    "sdk/mod.ts": "export const stale = true;\n",
  };
  for (const [path, content] of Object.entries(existing)) {
    const target = `${fx.projectDir}/${path}`;
    await Deno.mkdir(target.slice(0, target.lastIndexOf("/")), {
      recursive: true,
    });
    await Deno.writeTextFile(target, content);
  }
  const tip = await fx.repository.commitAndPush(
    {
      "main.ts": VALID_ENTRYPOINT,
      "lib/same.ts": "export const same = 1;\n",
      "lib/new.ts": "export const fresh = 1;\n",
    },
    { signWith: fx.user },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  equal(fx.ha.lastState?.deployedCommit, tip);
  equal(fx.ha.discardedEditsNotifications.length, 1);
  const message = fx.ha.discardedEditsNotifications[0].message;
  match(message, new RegExp(tip));
  match(
    message,
    /- `lib\/old\.ts` \(deleted\)\n- `main\.ts` \(overwritten\)\n\n/,
  );
  doesNotMatch(message, /same\.ts|new\.ts|deno\.json|sdk\/|tsconfig/);
});

Deno.test("a first deploy into an empty Automation project raises no discarded-edits notification", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  equal(fx.ha.lastState?.state, "ok");
  deepStrictEqual(fx.ha.discardedEditsNotifications, []);
});

Deno.test("a deploy with no edits made on Home Assistant raises no discarded-edits notification", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await fx.repository.commitAndPush(
    {
      "main.ts": VALID_ENTRYPOINT,
      "deno.json": JSON.stringify({ imports: { "helpers/": "./helpers/" } }),
      "sdk/mod.ts": "export const stale = true;\n",
      "tsconfig.json": "{}",
    },
    { signWith: fx.user },
  );
  await deploy.deployNow();
  // The Add-on itself rewrites its managed paths between deploys.
  await Deno.writeTextFile(
    `${fx.projectDir}/sdk/generated/mod.ts`,
    `${GENERATED_TYPES}export const MORE = 1;\n`,
  );
  await Deno.writeTextFile(`${fx.projectDir}/tsconfig.json`, "{}\n");

  const tip = await fx.repository.commitAndPush(
    { "lib/lights.ts": "export const x = 1;\n" },
    { signWith: fx.user },
  );
  await deploy.deployNow();

  equal(fx.ha.lastState?.deployedCommit, tip);
  deepStrictEqual(fx.ha.discardedEditsNotifications, []);
});

Deno.test("with no repository configured, nothing runs and the notification and log show the transport key as the deploy key", async () => {
  await using fx = await createDeployFixture();
  await Deno.writeTextFile(`${fx.projectDir}/main.ts`, VALID_ENTRYPOINT);
  const before = await readTree(fx.projectDir);
  const logger = new RecordingLogger();
  const deploy = createAutomationDeploy(
    { ...fx.config, repositoryUrl: undefined, logger },
    fx.ha,
  );

  await deploy.deployNow();

  equal(deploy.configured, false);
  equal(fx.ha.lastState?.state, "not_configured");
  const message = fx.ha.lastNotification?.message ?? "";
  equal(message.includes(fx.addonTransport.publicKey), true);
  equal(message.includes(fx.addonSigning.publicKey), false);
  match(message, /deploy key with write access/);
  const warning = logger.messages("warn").join("\n");
  equal(warning.includes(fx.addonTransport.publicKey), true);
  equal(warning.includes(fx.addonSigning.publicKey), false);
  deepStrictEqual(await readTree(fx.projectDir), before);
  equal(fx.ha.restarts, 0);
});

Deno.test("with a repository but no allowed signers, nothing is deployed", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  const deploy = createAutomationDeploy(
    { ...fx.config, allowedSigners: [" "] },
    fx.ha,
  );

  await deploy.deployNow();

  equal(deploy.configured, false);
  equal(fx.ha.lastState?.state, "not_configured");
  match(fx.ha.lastState?.detail ?? "", /allowed signers/);
  equal(
    fx.ha.lastNotification?.message.includes(fx.addonTransport.publicKey),
    true,
  );
  deepStrictEqual(await readTree(fx.projectDir), {});
  equal(fx.ha.restarts, 0);
});

Deno.test("with no allowed signers, the notification and log say the signer's key must be post-quantum and how to create one", async () => {
  await using fx = await createDeployFixture();
  const logger = new RecordingLogger();
  const deploy = createAutomationDeploy({ ...fx.config, allowedSigners: [], logger }, fx.ha);

  await deploy.deployNow();

  const message = fx.ha.lastNotification?.message ?? "";
  const warning = logger.messages("warn").join("\n");
  for (const text of [message, warning]) {
    match(text, /post-quantum/);
    match(text, /ssh-mldsa44-ed25519/);
    match(text, /ssh-keygen -t mldsa44-ed25519/);
  }
});

Deno.test("a load result while not configured keeps not_configured and the setup notification", async () => {
  await using fx = await createDeployFixture();
  const deploy = createAutomationDeploy(
    { ...fx.config, repositoryUrl: undefined },
    fx.ha,
  );
  await deploy.deployNow();

  await deploy.reportLoadResult({ ok: true });

  equal(fx.ha.lastState?.state, "not_configured");
  equal(fx.ha.notificationsCleared, 0);
});

Deno.test("once a repository and signers are configured, the setup notification clears and deploys proceed", async () => {
  await using fx = await createDeployFixture();
  const sha = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  await createAutomationDeploy({ ...fx.config, allowedSigners: [] }, fx.ha)
    .deployNow();
  equal(fx.ha.lastState?.state, "not_configured");

  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await deploy.deployNow();

  equal(deploy.configured, true);
  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, sha);
  equal(fx.ha.notificationsCleared, 1);
  equal((await readTree(fx.projectDir))["main.ts"], VALID_ENTRYPOINT);
});

Deno.test("an Automation project that fails to load sets load_failed and raises a notification", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);

  await previous.deploy.reportLoadResult({
    ok: false,
    error: new Error("boom while loading"),
  });

  equal(fx.ha.lastState?.state, "load_failed");
  equal(fx.ha.lastState?.deployedCommit, previous.sha);
  match(fx.ha.lastState?.detail ?? "", /boom while loading/);
  match(fx.ha.lastNotification?.message ?? "", /boom while loading/);
  match(fx.ha.lastNotification?.message ?? "", new RegExp(previous.sha));
});

Deno.test("an Automation project that loads sets ok and clears an earlier deploy notification", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);
  await previous.deploy.reportLoadResult({ ok: false, error: "boom" });
  const cleared = fx.ha.notificationsCleared;

  await createAutomationDeploy(fx.config, fx.ha).reportLoadResult({
    ok: true,
  });

  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, previous.sha);
  equal(fx.ha.notificationsCleared, cleared + 1);
});

Deno.test("after load_failed, a fixed signed commit is deployed and loads", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);
  await previous.deploy.reportLoadResult({ ok: false, error: "boom" });

  const fix = await fx.repository.commitAndPush(
    { "lib/fix.ts": "export const fixed = true;\n" },
    { signWith: fx.user },
  );
  await previous.deploy.deployNow();
  equal(fx.ha.restarts, 2);

  const restarted = createAutomationDeploy(fx.config, fx.ha);
  await restarted.reportLoadResult({ ok: true });

  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, fix);
});

Deno.test("after check_failed, the next good deploy sets ok and clears the notification", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);
  await fx.repository.commitAndPush(
    { "main.ts": `const n: number = "not a number";\n${VALID_ENTRYPOINT}` },
    { signWith: fx.user },
  );
  await previous.deploy.deployNow();
  const cleared = fx.ha.notificationsCleared;

  const fix = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT, "lib/fixed.ts": "export {};\n" },
    { signWith: fx.user },
  );
  await previous.deploy.deployNow();

  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, fix);
  equal(fx.ha.notificationsCleared, cleared + 1);
  equal(fx.ha.restarts, 2);
});

Deno.test("an unreachable repository sets fetch_failed and the previous tree stays", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);
  await Deno.remove(fx.repository.remoteDir, { recursive: true });

  await previous.deploy.deployNow();

  deepStrictEqual(await readTree(fx.projectDir), previous.tree);
  equal(fx.ha.restarts, 1);
  equal(fx.ha.lastState?.state, "fetch_failed");
  equal(fx.ha.lastState?.deployedCommit, previous.sha);
  match(
    fx.ha.lastState?.detail ?? "",
    /does not appear to be a git repository/,
  );
  match(
    fx.ha.lastNotification?.message ?? "",
    /does not appear to be a git repository/,
  );
});

Deno.test("after fetch_failed, the next successful fetch sets ok and clears the notification", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);
  const away = `${fx.dir}/remote-away.git`;
  await Deno.rename(fx.repository.remoteDir, away);
  await previous.deploy.deployNow();
  equal(fx.ha.lastState?.state, "fetch_failed");
  const cleared = fx.ha.notificationsCleared;

  await Deno.rename(away, fx.repository.remoteDir);
  await previous.deploy.deployNow();

  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, previous.sha);
  equal(fx.ha.notificationsCleared, cleared + 1);
  equal(fx.ha.restarts, 1);
  deepStrictEqual(await readTree(fx.projectDir), previous.tree);
});

Deno.test("after fetch_failed, the next good deploy sets ok and clears the notification", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);
  const away = `${fx.dir}/remote-away.git`;
  await Deno.rename(fx.repository.remoteDir, away);
  await previous.deploy.deployNow();
  const cleared = fx.ha.notificationsCleared;

  await Deno.rename(away, fx.repository.remoteDir);
  const tip = await fx.repository.commitAndPush(
    { "lib/new.ts": "export const fresh = 1;\n" },
    { signWith: fx.user },
  );
  await previous.deploy.deployNow();

  equal(fx.ha.lastState?.state, "ok");
  equal(fx.ha.lastState?.deployedCommit, tip);
  equal(fx.ha.notificationsCleared, cleared + 1);
  equal(fx.ha.restarts, 2);
});

Deno.test("after load_failed and fetch_failed, a fetch with nothing new keeps load_failed", async () => {
  await using fx = await createDeployFixture();
  const previous = await deployGoodCommit(fx);
  await previous.deploy.reportLoadResult({ ok: false, error: "boom" });
  const away = `${fx.dir}/remote-away.git`;
  await Deno.rename(fx.repository.remoteDir, away);
  await previous.deploy.deployNow();
  equal(fx.ha.lastState?.state, "fetch_failed");

  await Deno.rename(away, fx.repository.remoteDir);
  await previous.deploy.deployNow();

  equal(fx.ha.lastState?.state, "load_failed");
  equal(fx.ha.lastState?.deployedCommit, previous.sha);
  match(fx.ha.lastState?.detail ?? "", /boom/);
  match(fx.ha.lastNotification?.message ?? "", /boom/);
  equal(fx.ha.restarts, 1);
});

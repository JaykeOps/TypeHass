import { deepStrictEqual, equal, match, ok } from "node:assert/strict";
import { createAutomationDeploy } from "../mod.ts";
import {
  ATTRIBUTES_FILE,
  AutomationRepository,
  createDeployFixture,
  createRepositoryEncryptionKey,
  type DeployFixture,
  ENCRYPTION_RULES,
  type Files,
  GENERATED_TYPES,
  isGitCryptCiphertext,
  readTree,
  SDK_SOURCE_DIR,
  VALID_ENTRYPOINT,
} from "./fixtures.ts";

async function writeExistingProject(fx: DeployFixture): Promise<Files> {
  const files: Files = {
    "main.ts": VALID_ENTRYPOINT,
    "lib/kitchen.ts": "export const kitchen = 1;\n",
    "deno.json": `${
      JSON.stringify(
        {
          imports: {
            "typehass": "./sdk/mod.ts",
            "typehass/": "./sdk/",
            "typehass/generated": "./sdk/generated/mod.ts",
            "typehass/generated/": "./sdk/generated/",
          },
        },
        null,
        2,
      )
    }\n`,
    "tsconfig.json": '{ "compilerOptions": {} }\n',
    ...prefixed("sdk/", await readTree(SDK_SOURCE_DIR)),
    "sdk/generated/mod.ts": GENERATED_TYPES,
  };
  for (const [path, content] of Object.entries(files)) {
    const target = `${fx.projectDir}/${path}`;
    await Deno.mkdir(target.slice(0, target.lastIndexOf("/")), {
      recursive: true,
    });
    await Deno.writeTextFile(target, content);
  }
  return files;
}

function prefixed(prefix: string, files: Files): Files {
  return Object.fromEntries(
    Object.entries(files).map((
      [path, content],
    ) => [`${prefix}${path}`, content]),
  );
}

Deno.test("an empty repository receives one Add-on-signed seed commit holding the Automation project", async () => {
  await using fx = await createDeployFixture();
  const project = await writeExistingProject(fx);

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  const log = await fx.repository.remoteLog();
  equal(log.length, 1);
  const [seed] = log;
  equal(await fx.repository.isSignedBy(seed, fx.addonSigning), true);
  deepStrictEqual(
    await fx.repository.remotePaths(seed),
    [ATTRIBUTES_FILE, ...Object.keys(project)].sort(),
  );
  for (const [path, content] of Object.entries(project)) {
    const seeded = await fx.repository.remoteFile(path, seed);
    if (path === "sdk/generated/mod.ts") ok(seeded.startsWith(content), path);
    else equal(seeded, content.trimEnd(), path);
  }
});

Deno.test("the seed's tree holds the attributes file in plaintext and every other blob as git-crypt ciphertext", async () => {
  await using fx = await createDeployFixture();
  await writeExistingProject(fx);

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  const [seed] = await fx.repository.remoteLog();
  equal(new TextDecoder().decode(await fx.repository.remoteBlob(ATTRIBUTES_FILE, seed)), ENCRYPTION_RULES);
  const encrypted = (await fx.repository.remotePaths(seed)).filter((path) => path !== ATTRIBUTES_FILE);
  equal(encrypted.length > 0, true);
  for (const path of encrypted) {
    equal(isGitCryptCiphertext(await fx.repository.remoteBlob(path, seed)), true, path);
  }
});

Deno.test("a .gitattributes in the Automation project is seeded as the encryption rules", async () => {
  await using fx = await createDeployFixture();
  await writeExistingProject(fx);
  await Deno.writeTextFile(`${fx.projectDir}/${ATTRIBUTES_FILE}`, "*.ts -filter\n");

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  const [seed] = await fx.repository.remoteLog();
  equal(new TextDecoder().decode(await fx.repository.remoteBlob(ATTRIBUTES_FILE, seed)), ENCRYPTION_RULES);
  equal(isGitCryptCiphertext(await fx.repository.remoteBlob("main.ts", seed)), true);
});

Deno.test("the seed pads the generated types to a power-of-two size, as publishes do, and leaves Home Assistant's copy unpadded", async () => {
  await using fx = await createDeployFixture();
  await writeExistingProject(fx);

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  const [seed] = await fx.repository.remoteLog();
  const seeded = await fx.repository.remoteDecrypted("sdk/generated/mod.ts", seed);
  equal(seeded.length, 65536);
  ok(new TextDecoder().decode(seeded).startsWith(GENERATED_TYPES));
  equal(await Deno.readTextFile(`${fx.projectDir}/sdk/generated/mod.ts`), GENERATED_TYPES);
});

Deno.test("the seed is recorded as deployed: the project stays as it is and nothing restarts", async () => {
  await using fx = await createDeployFixture();
  const project = await writeExistingProject(fx);
  const deploy = createAutomationDeploy(fx.config, fx.ha);

  await deploy.deployNow();
  const [seed] = await fx.repository.remoteLog();

  equal(fx.ha.restarts, 0);
  deepStrictEqual(await readTree(fx.projectDir), project);
  deepStrictEqual(fx.ha.lastState, {
    state: "ok",
    deployedCommit: seed,
    detail: `Seeded the Automation repository with ${seed}`,
  });
  deepStrictEqual(fx.ha.discardedEditsNotifications, []);

  await deploy.deployNow();

  equal(fx.ha.restarts, 0);
  deepStrictEqual(await fx.repository.remoteLog(), [seed]);
});

Deno.test("after a restart, the seed is still the deployed commit and nothing is seeded or deployed again", async () => {
  await using fx = await createDeployFixture();
  const project = await writeExistingProject(fx);
  await createAutomationDeploy(fx.config, fx.ha).deployNow();
  const [seed] = await fx.repository.remoteLog();

  const restarted = createAutomationDeploy(fx.config, fx.ha);
  await restarted.reportLoadResult({ ok: true });
  await restarted.deployNow();

  equal(fx.ha.restarts, 0);
  deepStrictEqual(await fx.repository.remoteLog(), [seed]);
  deepStrictEqual(await readTree(fx.projectDir), project);
  deepStrictEqual(fx.ha.lastState, {
    state: "ok",
    deployedCommit: seed,
    detail: `Loaded ${seed}`,
  });
});

Deno.test("a user-signed commit on top of the seed deploys, with no edits reported as discarded", async () => {
  await using fx = await createDeployFixture();
  await writeExistingProject(fx);
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await deploy.deployNow();
  await fx.repository.pull();

  const tip = await fx.repository.commitAndPush(
    { "lib/porch.ts": "export const porch = 1;\n" },
    { signWith: fx.user },
  );
  await deploy.deployNow();

  equal(fx.ha.restarts, 1);
  deepStrictEqual(fx.ha.lastState, {
    state: "ok",
    deployedCommit: tip,
    detail: `Deployed ${tip}`,
  });
  const deployed = await readTree(fx.projectDir);
  equal(deployed["lib/porch.ts"], "export const porch = 1;\n");
  equal(deployed["lib/kitchen.ts"], "export const kitchen = 1;\n");
  deepStrictEqual(fx.ha.discardedEditsNotifications, []);
});

Deno.test("an unsigned commit on top of the seed is refused", async () => {
  await using fx = await createDeployFixture();
  const project = await writeExistingProject(fx);
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await deploy.deployNow();
  await fx.repository.pull();

  const tip = await fx.repository.commitAndPush({ "main.ts": "export {};\n" });
  await deploy.deployNow();

  equal(fx.ha.lastState?.state, "unsigned_commit");
  equal(fx.ha.lastState?.candidateCommit, tip);
  equal(fx.ha.restarts, 0);
  deepStrictEqual(await readTree(fx.projectDir), project);
});

Deno.test("a repository whose branch exists is never seeded", async () => {
  await using fx = await createDeployFixture();
  await writeExistingProject(fx);
  const tip = await fx.repository.commitAndPush({ "main.ts": "export {};\n" });

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  deepStrictEqual(await fx.repository.remoteLog(), [tip]);
  equal(fx.ha.lastState?.state, "unsigned_commit");
});

Deno.test("a repository with other branches but not the configured one is fetch_failed naming the branch, not seeded", async () => {
  await using fx = await createDeployFixture();
  await writeExistingProject(fx);
  const other = await fx.repository.commit({ "main.ts": "export {};\n" });
  await fx.repository.git("push", "-q", "origin", "HEAD:other");

  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  equal(fx.ha.lastState?.state, "fetch_failed");
  match(fx.ha.lastState?.detail ?? "", /\bmain\b/);
  match(fx.ha.lastNotification?.message ?? "", /\bmain\b/);
  equal(await fx.repository.remoteGit("branch", "--list", "main"), "");
  equal(await fx.repository.remoteGit("rev-parse", "other"), other);
  equal(fx.ha.restarts, 0);
});

Deno.test("a branch deleted after a deploy is fetch_failed naming the branch, and is never seeded again", async () => {
  await using fx = await createDeployFixture();
  await writeExistingProject(fx);
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await deploy.deployNow();
  const [seed] = await fx.repository.remoteLog();

  await fx.repository.remoteGit("update-ref", "-d", "refs/heads/main");
  await deploy.deployNow();
  await createAutomationDeploy(fx.config, fx.ha).deployNow();

  equal(fx.ha.lastState?.state, "fetch_failed");
  equal(fx.ha.lastState?.deployedCommit, seed);
  match(fx.ha.lastState?.detail ?? "", /\bmain\b/);
  equal(await fx.repository.remoteGit("branch", "--list"), "");
  equal(fx.ha.restarts, 0);
});

Deno.test("an unreachable repository is fetch_failed, not seeded", async () => {
  await using fx = await createDeployFixture();
  await writeExistingProject(fx);

  await createAutomationDeploy(
    { ...fx.config, repositoryUrl: `file://${fx.dir}/missing.git` },
    fx.ha,
  ).deployNow();

  equal(fx.ha.lastState?.state, "fetch_failed");
  equal(fx.ha.restarts, 0);
  equal(await fx.repository.remoteGit("branch", "--list"), "");
});

Deno.test("after seeding, the Add-on publishes sdk/ on top of the seed without a redeploy", async () => {
  await using fx = await createDeployFixture();
  await writeExistingProject(fx);
  const deploy = createAutomationDeploy(fx.config, fx.ha);
  await fx.start(deploy);
  const [seed] = await fx.repository.remoteLog();
  const newTypes = GENERATED_TYPES.replace(
    '["light.kitchen"]',
    '["light.kitchen", "light.porch"]',
  );

  await fx.typegen.regenerate(newTypes);
  await deploy.deployNow();

  const [published, parent] = await fx.repository.remoteLog();
  equal(parent, seed);
  equal(await fx.repository.isSignedBy(published, fx.addonSigning), true);
  ok((await fx.repository.remoteFile("sdk/generated/mod.ts")).startsWith(newTypes));
  deepStrictEqual(
    (await fx.repository.changedPaths(published)).filter((path) =>
      !path.startsWith("sdk/") && path !== "tsconfig.json"
    ),
    [],
  );
  equal(fx.ha.restarts, 0);
});

async function deployUserCommitOnSeed(fx: DeployFixture, files: Files): Promise<string> {
  await createAutomationDeploy(fx.config, fx.ha).deployNow();
  await fx.repository.pull();
  const tip = await fx.repository.commitAndPush(files, { signWith: fx.user });
  await createAutomationDeploy(fx.config, fx.ha).deployNow();
  return tip;
}

async function createNewRepository(fx: DeployFixture): Promise<{ repository: AutomationRepository; key: string }> {
  const key = await createRepositoryEncryptionKey(`${fx.dir}/keys/new-repository.key`);
  return { repository: await AutomationRepository.create(`${fx.dir}/new`, key), key: key.base64 };
}

Deno.test("after a deploy, pointing the Add-on at a new, empty repository with a new key seeds it from what is deployed", async () => {
  await using fx = await createDeployFixture();
  await writeExistingProject(fx);
  const porch = "export const porch = 1;\n";
  await deployUserCommitOnSeed(fx, { "lib/porch.ts": porch });
  const deployedProject = await readTree(fx.projectDir);
  const moved = await createNewRepository(fx);

  const deploy = createAutomationDeploy(
    { ...fx.config, repositoryUrl: moved.repository.url, repositoryEncryptionKey: moved.key },
    fx.ha,
  );
  await deploy.deployNow();

  const [seed, ...older] = await moved.repository.remoteLog();
  deepStrictEqual(older, []);
  equal(await moved.repository.isSignedBy(seed, fx.addonSigning), true);
  equal(await moved.repository.remoteFile("lib/porch.ts", seed), porch.trimEnd());
  deepStrictEqual(fx.ha.lastState, {
    state: "ok",
    deployedCommit: seed,
    detail: `Seeded the Automation repository with ${seed}`,
  });
  equal(fx.ha.restarts, 1);
  deepStrictEqual(await readTree(fx.projectDir), deployedProject);

  await moved.repository.pull();
  const tip = await moved.repository.commitAndPush(
    { "lib/hall.ts": "export const hall = 1;\n" },
    { signWith: fx.user },
  );
  await deploy.deployNow();

  deepStrictEqual(fx.ha.lastState, { state: "ok", deployedCommit: tip, detail: `Deployed ${tip}` });
});

Deno.test("after moving to a new repository, deleting its branch doesn't seed it again", async () => {
  await using fx = await createDeployFixture();
  await writeExistingProject(fx);
  await deployUserCommitOnSeed(fx, { "lib/porch.ts": "export const porch = 1;\n" });
  const moved = await createNewRepository(fx);
  const config = { ...fx.config, repositoryUrl: moved.repository.url, repositoryEncryptionKey: moved.key };
  await createAutomationDeploy(config, fx.ha).deployNow();
  const [seed] = await moved.repository.remoteLog();

  await moved.repository.remoteGit("update-ref", "-d", "refs/heads/main");
  await createAutomationDeploy(config, fx.ha).deployNow();

  equal(fx.ha.lastState?.state, "fetch_failed");
  equal(fx.ha.lastState?.deployedCommit, seed);
  equal(await moved.repository.remoteGit("branch", "--list"), "");
});

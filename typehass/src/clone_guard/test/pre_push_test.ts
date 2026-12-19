import { deepStrictEqual, ok } from "node:assert/strict";
import { isGitCryptCiphertext } from "../../automation_deploy/test/fixtures.ts";
import { type CommandResult, findOnPath, GitHost } from "./harness.ts";

async function withHost(test: (host: GitHost) => Promise<void>): Promise<void> {
  const dir = await Deno.makeTempDir({ prefix: "clone-guard-" });
  try {
    await test(await GitHost.create(dir));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

function assertRefused(pushed: CommandResult, commit: string, path: string): void {
  ok(!pushed.success, `the push was not refused:\n${pushed.stderr}`);
  ok(pushed.stderr.includes(`Clone guard: refusing to push ${commit}: ${path}`), pushed.stderr);
}

const SECRET = "export const lights = 'secret';\n";

Deno.test("with the Clone guard, a new file is committed encrypted after a signed commit empties the attributes file", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    await host.injectCommit({ ".gitattributes": "" }, host.keys.user);

    await clone.pullRebase();
    await clone.commit({ "lights.ts": SECRET });

    ok(isGitCryptCiphertext(await clone.storedBlob("lights.ts")));
  }));

Deno.test("the downgrade: after a signed commit empties the attributes file, the user's pull and push leaves no plaintext on the host", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    await host.injectCommit({ ".gitattributes": "" }, host.keys.user);

    await clone.pullRebase();
    const commit = await clone.commit({ "lights.ts": SECRET });
    const pushed = await clone.push();

    deepStrictEqual(await host.plaintextPaths(), []);
    assertRefused(pushed, commit, ".gitattributes");
  }));

Deno.test("with the Clone guard, a normal encrypted push goes through", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    const commit = await clone.commit({ "lights.ts": SECRET });

    const pushed = await clone.push();

    ok(pushed.success, pushed.stderr);
    deepStrictEqual(await host.tip(), commit);
    deepStrictEqual(await host.repository.remoteFile("lights.ts"), SECRET.trimEnd());
  }));

Deno.test("the Clone guard refuses a commit that stores a file in plaintext", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    const seed = await host.tip();
    const commit = await clone.commitRawBlob("lights.ts", new TextEncoder().encode(SECRET));

    assertRefused(await clone.push(), commit, "lights.ts");
    deepStrictEqual(await host.tip(), seed);
  }));

Deno.test("the Clone guard refuses a symbolic link", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    const commit = await clone.commitSymlink("lights.ts", "/etc/hostname");

    assertRefused(await clone.push(), commit, "lights.ts");
  }));

Deno.test("the Clone guard refuses a nested attributes file", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    const commit = await clone.commit({ "rooms/.gitattributes": "*.ts -filter\n" });

    assertRefused(await clone.push(), commit, "rooms/.gitattributes");
  }));

Deno.test("the Clone guard refuses a blob with a valid git-crypt header followed by plaintext", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop");
    await clone.installCloneGuard();
    const seed = await host.tip();
    const forged = new TextEncoder().encode(`\x00GITCRYPT\x00123456789012${SECRET}`);
    const commit = await clone.commitRawBlob("lights.ts", forged);

    assertRefused(await clone.push(), commit, "lights.ts");
    deepStrictEqual(await host.tip(), seed);
  }));

Deno.test("a clone that was never unlocked can't push a new file", () =>
  withHost(async (host) => {
    const clone = await host.clone("laptop", { unlock: false });
    await clone.installCloneGuard();
    const seed = await host.tip();
    await clone.write({ "lights.ts": SECRET });

    const added = await clone.tryGit("add", "lights.ts");
    await clone.git("-c", "filter.git-crypt.required=false", "add", "lights.ts");
    await clone.git("-c", "filter.git-crypt.required=false", "commit", "-q", "-m", "Add lights");
    const pushed = await clone.push();

    ok(!added.success, "git add stored a file without the encryption filter");
    assertRefused(pushed, await clone.git("rev-parse", "HEAD"), "lights.ts");
    deepStrictEqual(await host.tip(), seed);
    deepStrictEqual(await host.plaintextPaths(), []);
  }));

const BROKEN_GIT_CRYPT = {
  "missing": undefined,
  "failing on every call": "#!/bin/sh\nexit 1\n",
};

for (const [name, script] of Object.entries(BROKEN_GIT_CRYPT)) {
  Deno.test(`with git-crypt ${name} in the pre-push hook, the push is refused instead of going through unchecked`, () =>
    withHost(async (host) => {
      const clone = await host.clone("laptop");
      await clone.installCloneGuard();
      await host.injectCommit({ "leak.ts": SECRET }, host.keys.user);
      await clone.pullRebase();
      await clone.git("rm", "-q", "main.ts");
      await clone.git("commit", "-q", "-m", "Remove main.ts");
      const before = await host.tip();
      const bin = `${host.dir}/broken-bin`;
      await Deno.mkdir(bin);
      for (const tool of ["git", "ssh-keygen"]) await Deno.symlink(await findOnPath(tool), `${bin}/${tool}`);
      if (script !== undefined) {
        await Deno.writeTextFile(`${bin}/git-crypt`, script);
        await Deno.chmod(`${bin}/git-crypt`, 0o755);
      }

      const pushed = await clone.pushWithPath(bin);

      ok(!pushed.success, `the push was not refused:\n${pushed.stderr}`);
      ok(pushed.stderr.includes("Clone guard: refusing to push"), pushed.stderr);
      ok(pushed.stderr.includes("git-crypt"), pushed.stderr);
      deepStrictEqual(await host.tip(), before);
    }));
}

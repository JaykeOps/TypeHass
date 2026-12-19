import { deepStrictEqual, equal, match } from "node:assert/strict";
import { createAutomationDeploy } from "../mod.ts";
import { createDeployFixture, RecordingLogger, serveOverSsh, VALID_ENTRYPOINT } from "./fixtures.ts";

const SIGNING_KEY_LINE = "Add-on signing key, which signs only the Add-on's own commits";
const TRANSPORT_KEY_LINE = "Add-on transport key";

function loggedKey(logger: RecordingLogger, prefix: string): string[] {
  return logger.messages("info").filter((message) => message.startsWith(prefix)).map((message) =>
    message.slice(message.lastIndexOf(": ") + 2)
  );
}

for (const [name, configured] of Object.entries({ configured: true, "not configured": false })) {
  Deno.test(`every start logs the Add-on's public signing and transport keys once, ${name}`, async () => {
    await using fx = await createDeployFixture();
    const config = configured ? fx.config : { ...fx.config, repositoryUrl: undefined };

    for (let start = 1; start <= 2; start++) {
      const logger = new RecordingLogger();
      await fx.start(createAutomationDeploy({ ...config, logger }, fx.ha));
      deepStrictEqual(loggedKey(logger, SIGNING_KEY_LINE), [fx.addonSigning.publicKey], `start ${start}`);
      deepStrictEqual(loggedKey(logger, TRANSPORT_KEY_LINE), [fx.addonTransport.publicKey], `start ${start}`);
    }
  });
}

Deno.test("fetching and pushing authenticate with the Add-on transport key", async () => {
  await using fx = await createDeployFixture();
  const userTip = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  using host = await serveOverSsh(fx.repository, fx.dir, fx.addonTransport);

  await fx.start(createAutomationDeploy({ ...fx.config, repositoryUrl: host.url }, fx.ha));

  const [published, parent] = await fx.repository.remoteLog();
  equal(parent, userTip);
  equal(await fx.repository.isSignedBy(published, fx.addonSigning), true);
  deepStrictEqual(fx.ha.lastState, {
    state: "ok",
    deployedCommit: published,
    detail: `Deployed ${published}`,
  });
});

Deno.test("the Add-on signing key doesn't authenticate to the git host", async () => {
  await using fx = await createDeployFixture();
  await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  using host = await serveOverSsh(fx.repository, fx.dir, fx.addonSigning);

  await createAutomationDeploy({ ...fx.config, repositoryUrl: host.url }, fx.ha).deployNow();

  equal(fx.ha.lastState?.state, "fetch_failed");
  match(fx.ha.lastNotification?.message ?? "", /Permission denied \(publickey\)/);
});

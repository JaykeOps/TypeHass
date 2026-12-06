import { deepStrictEqual, equal, match } from "node:assert/strict";
import { createAutomationDeploy } from "../mod.ts";
import { createDeployFixture, serveOverSsh, VALID_ENTRYPOINT } from "./fixtures.ts";

Deno.test("fetching and pushing authenticate with the Add-on transport key", async () => {
  await using fx = await createDeployFixture();
  const userTip = await fx.repository.commitAndPush(
    { "main.ts": VALID_ENTRYPOINT },
    { signWith: fx.user },
  );
  using host = await serveOverSsh(fx.repository, fx.dir, fx.addonTransport);

  // The startup publish fetches and pushes; the deploy fetches.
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

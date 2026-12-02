import {
  connectHomeAssistant,
  keepAlive,
  runAutomationDaemon,
} from "./automation/mod.ts";
import { runAutomationDeployDaemon } from "./automation_deploy/daemon.ts";
import { runSdkSyncDaemon } from "./sdk_sync/mod.ts";
import { runTypegenDaemon } from "./typegen/mod.ts";

await runSdkSyncDaemon();
await runTypegenDaemon();
const ha = await connectHomeAssistant();
const deploy = await runAutomationDeployDaemon(ha);
if (deploy.configured) {
  await runAutomationDaemon(ha, deploy.reportLoadResult);
} else {
  // No automations run until the Automation repository is configured; stay
  // up to keep reporting not_configured.
  await keepAlive();
}

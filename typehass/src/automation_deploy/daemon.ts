/**
 * Starts the Automation deploy module inside the running Add-on, configured
 * from the Add-on's options. When it isn't configured, the module reports
 * `not_configured` and the Add-on must run no automations.
 */
import {
  DATA_DIR,
  DENO_DIR,
  GENERATED_TYPES_FILE,
  logLevel,
  PROJECT_DIR,
  SDK_SOURCE_DIR,
  supervisorToken,
} from "../addon.ts";
import { createLogger } from "../lib/ha_logger.ts";
import type { HomeAssistantWs } from "../lib/ha_ws.ts";
import { readExistingJsonConfig } from "../sdk_sync/mod.ts";
import { onTypesRegenerated } from "../typegen/mod.ts";
import { createSupervisorHomeAssistant } from "./home_assistant.ts";
import { type AutomationDeploy, createAutomationDeploy } from "./mod.ts";

const OPTIONS_FILE = `${DATA_DIR}/options.json`;

/** `ws` is the Add-on's WebSocket connection; deploy requests arrive on it. */
export async function runAutomationDeployDaemon(
  ws: HomeAssistantWs,
): Promise<AutomationDeploy> {
  const logger = createLogger("automation-deploy", logLevel());
  const options = await readExistingJsonConfig(OPTIONS_FILE);
  const allowedSigners = Array.isArray(options.allowed_signers)
    ? options.allowed_signers.filter((key): key is string => typeof key === "string" && key.trim() !== "")
    : [];

  const deploy = createAutomationDeploy({
    repositoryUrl: stringOption(options.repository_url),
    branch: stringOption(options.repository_branch) ?? "main",
    allowedSigners,
    pollIntervalSeconds: typeof options.poll_interval_seconds === "number" ? options.poll_interval_seconds : 60,
    projectDir: PROJECT_DIR,
    dataDir: DATA_DIR,
    denoDir: DENO_DIR,
    signingKeyFile: `${DATA_DIR}/ssh/id_mldsa44_ed25519`,
    transportKeyFile: `${DATA_DIR}/ssh/id_ed25519`,
    sdkSourceDir: SDK_SOURCE_DIR,
    generatedTypesFile: GENERATED_TYPES_FILE,
    onTypesRegenerated,
    logger,
  }, createSupervisorHomeAssistant(supervisorToken(), ws, logger));

  // Startup work runs in the background; the Automation project loads now.
  void deploy.start();
  return deploy;
}

function stringOption(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

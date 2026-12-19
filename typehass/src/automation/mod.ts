import { createLogger, HomeAssistantWs, type TypeHassContext } from "../lib/mod.ts";
import type { LoadResult } from "../automation_deploy/mod.ts";
import { ENTRYPOINT_FILE, logLevel, supervisorToken } from "../addon.ts";

const AUTOMATIONS_ENTRYPOINT = new URL(`file://${ENTRYPOINT_FILE}`);

type AutomationModule = {
  default?: (ctx: TypeHassContext) => unknown | Promise<unknown>;
};

export async function loadAutomationProject(
  entrypoint: URL,
  ctx: TypeHassContext,
): Promise<LoadResult> {
  try {
    const mod = await import(entrypoint.href) as AutomationModule;

    if (typeof mod.default !== "function") {
      throw new Error(
        `Automation entrypoint must default-export a function: ${entrypoint}`,
      );
    }

    await mod.default(ctx);
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

export function keepAlive(): Promise<never> {
  return new Promise<never>(() => {
    setInterval(() => {}, 2 ** 31 - 1);
  });
}

function automationsLogger() {
  return createLogger("automations", logLevel());
}

export const connectHomeAssistant = async (): Promise<HomeAssistantWs> => {
  const HA_WS_URL = "ws://supervisor/core/websocket";
  const HA_TOKEN = supervisorToken();

  return await HomeAssistantWs.connect({
    url: HA_WS_URL,
    token: HA_TOKEN,
    logger: automationsLogger(),
  });
};

export const runAutomationDaemon = async (
  ha: HomeAssistantWs,
  reportLoadResult?: (result: LoadResult) => Promise<void>,
): Promise<never> => {
  const logger = automationsLogger();

  logger.info(`Loading automations from ${AUTOMATIONS_ENTRYPOINT}`);
  const result = await loadAutomationProject(AUTOMATIONS_ENTRYPOINT, {
    ha,
    logger,
  });
  if (result.ok) {
    logger.info("TypeHass automations loaded");
  } else {
    logger.error(
      "Failed to load TypeHass automations; waiting for a fixed deploy",
      result.error,
    );
  }

  try {
    await reportLoadResult?.(result);
  } catch (error) {
    logger.error("Failed to report the load result", error);
  }

  return await keepAlive();
};

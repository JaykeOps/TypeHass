/**
 * The real Home Assistant port: the Supervisor API for restarts, Home
 * Assistant's REST API (through the Supervisor proxy) for the deploy sensor
 * and notification, and the Add-on's WebSocket connection for deploy
 * requests. Uses the Add-on's own SUPERVISOR_TOKEN.
 */
import { errorMessage } from "../addon.ts";
import type { Logger } from "../lib/ha_logger.ts";
import type { HomeAssistantWs } from "../lib/ha_ws.ts";
import type {
  DeployNotification,
  DeployStateUpdate,
  HomeAssistantPort,
} from "./mod.ts";

const SUPERVISOR_URL = "http://supervisor";
const CORE_API_URL = `${SUPERVISOR_URL}/core/api`;
const SENSOR_ENTITY_ID = "sensor.typehass_automation_deploy";
const NOTIFICATION_ID = "typehass_automation_deploy";
const NOTIFICATION_TITLE = "TypeHass automation deploy";
const DISCARDED_EDITS_NOTIFICATION_ID = "typehass_discarded_edits";
const DISCARDED_EDITS_NOTIFICATION_TITLE =
  "TypeHass discarded edits made on Home Assistant";
/** Fired from Developer Tools, a script or an automation to deploy now. */
const DEPLOY_EVENT = "typehass_deploy";

export function createSupervisorHomeAssistant(
  token: string,
  ws: HomeAssistantWs,
  logger: Logger,
): HomeAssistantPort {
  async function post(url: string, body?: unknown): Promise<void> {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`POST ${url} failed: ${response.status} ${text}`);
    }
  }

  return {
    async restart() {
      try {
        await post(`${SUPERVISOR_URL}/addons/self/restart`);
      } catch (error) {
        // The Supervisor stops this container while the request is in flight,
        // so a dropped connection (a TypeError from fetch) most likely means
        // the restart is under way. HTTP errors are real failures.
        if (!(error instanceof TypeError)) throw error;
        logger.warn("Restart request ended early", errorMessage(error));
      }
    },

    async setDeployState(update: DeployStateUpdate) {
      await post(`${CORE_API_URL}/states/${SENSOR_ENTITY_ID}`, {
        state: update.state,
        attributes: {
          friendly_name: "TypeHass automation deploy",
          icon: "mdi:source-commit",
          deployed_commit: update.deployedCommit ?? null,
          candidate_commit: update.candidateCommit ?? null,
          detail: update.detail,
        },
      });
    },

    async raiseNotification(notification: DeployNotification) {
      await post(`${CORE_API_URL}/services/persistent_notification/create`, {
        notification_id: NOTIFICATION_ID,
        title: NOTIFICATION_TITLE,
        message: notification.message,
      });
    },

    async clearNotification() {
      await post(`${CORE_API_URL}/services/persistent_notification/dismiss`, {
        notification_id: NOTIFICATION_ID,
      });
    },

    async raiseDiscardedEditsNotification(notification: DeployNotification) {
      await post(`${CORE_API_URL}/services/persistent_notification/create`, {
        notification_id: DISCARDED_EDITS_NOTIFICATION_ID,
        title: DISCARDED_EDITS_NOTIFICATION_TITLE,
        message: notification.message,
      });
    },

    onDeployRequest(handler) {
      ws.onEvent(DEPLOY_EVENT, (eventData) => {
        void handler(eventData);
      });
    },
  };
}

/**
 * What `sensor.typehass_automation_deploy` and the deploy notification show,
 * and the one rule between them: a running Automation project that failed
 * to load stays `load_failed` until a deploy or a successful load replaces it.
 */
import { loadFailedMessage } from "./messages.ts";
import type { DeployStateUpdate, HomeAssistantPort } from "../types.ts";

export type Reporter = {
  /**
   * Set the deploy sensor, and raise the deploy notification with
   * `message`, or dismiss it when there is none.
   */
  report(update: DeployStateUpdate, message?: string): Promise<void>;
  /** Report `ok` for `deployed`, unless the Automation project failed to load. */
  reportOk(deployed: string | undefined, detail: string): Promise<void>;
  /** Report that the Automation project failed to load, and remember it. */
  reportLoadFailed(deployed: string | undefined, error: string): Promise<void>;
  /** Forget a load failure: the project loaded, or a deploy replaces it. */
  clearLoadFailure(): void;
  /** Whether `update` is what the sensor shows now. */
  isShowing(update: DeployStateUpdate): boolean;
};

export function createReporter(ha: HomeAssistantPort): Reporter {
  /** The deploy state last reported. */
  let shown: DeployStateUpdate | undefined;
  /** Why the running Automation project failed to load, if it did. */
  let loadFailure: string | undefined;

  async function report(
    update: DeployStateUpdate,
    message?: string,
  ): Promise<void> {
    shown = update;
    await ha.setDeployState(update);
    if (message === undefined) await ha.clearNotification();
    else await ha.raiseNotification({ message });
  }

  async function reportLoadFailed(
    deployed: string | undefined,
    error: string,
  ): Promise<void> {
    loadFailure = error;
    const commit = deployed ?? "the Automation project";
    await report(
      {
        state: "load_failed",
        deployedCommit: deployed,
        detail: `Failed to load ${commit}: ${error}`,
      },
      loadFailedMessage(commit, error),
    );
  }

  return {
    report,
    async reportOk(deployed, detail) {
      if (loadFailure !== undefined) {
        return await reportLoadFailed(deployed, loadFailure);
      }
      await report({ state: "ok", deployedCommit: deployed, detail });
    },
    reportLoadFailed,
    clearLoadFailure() {
      loadFailure = undefined;
    },
    isShowing: (update) => shown === update,
  };
}

import { loadFailedMessage } from "./messages.ts";
import type { DeployStateUpdate, HomeAssistantPort } from "../types.ts";

export type Reporter = {
  report(update: DeployStateUpdate, message?: string): Promise<void>;
  reportOk(deployed: string | undefined, detail: string): Promise<void>;
  reportLoadFailed(deployed: string | undefined, error: string): Promise<void>;
  clearLoadFailure(): void;
  isShowing(update: DeployStateUpdate): boolean;
};

export function createReporter(ha: HomeAssistantPort): Reporter {
  let shown: DeployStateUpdate | undefined;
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

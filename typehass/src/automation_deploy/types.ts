import type { Logger } from "../lib/ha_logger.ts";

export type DeployState =
  | "ok"
  | "check_failed"
  | "load_failed"
  | "unsigned_commit"
  | "unencrypted_commit"
  | "history_rewritten"
  | "fetch_failed"
  | "not_configured";

export type DeployStateUpdate = {
  state: DeployState;
  deployedCommit?: string;
  candidateCommit?: string;
  detail: string;
};

export type DeployNotification = {
  message: string;
};

export interface HomeAssistantPort {
  restart(): Promise<void>;
  setDeployState(update: DeployStateUpdate): Promise<void>;
  raiseNotification(notification: DeployNotification): Promise<void>;
  clearNotification(): Promise<void>;
  raiseDiscardedEditsNotification(
    notification: DeployNotification,
  ): Promise<void>;
  onDeployRequest(handler: (eventData: unknown) => Promise<void>): void;
}

export type DeployRequest = {
  acceptHistoryRewrite?: boolean;
};

export type AutomationDeployConfig = {
  repositoryUrl?: string;
  branch: string;
  allowedSigners: string[];
  repositoryEncryptionKey?: string;
  pollIntervalSeconds: number;
  projectDir: string;
  dataDir: string;
  denoDir: string;
  sdkSourceDir: string;
  generatedTypesFile: string;
  onTypesRegenerated?: (listener: () => Promise<void>) => void;
  logger?: Logger;
};

export interface AutomationDeploy {
  readonly configured: boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  deployNow(request?: DeployRequest): Promise<void>;
  reportLoadResult(result: LoadResult): Promise<void>;
}

export type LoadResult = { ok: true } | { ok: false; error: unknown };

/** The public types of the Automation deploy module, re-exported by mod.ts. */
import type { Logger } from "../lib/ha_logger.ts";

/** The state of `sensor.typehass_automation_deploy`. */
export type DeployState =
  | "ok"
  | "check_failed"
  | "load_failed"
  | "unsigned_commit"
  | "history_rewritten"
  | "fetch_failed"
  | "not_configured";

export type DeployStateUpdate = {
  state: DeployState;
  /** The commit running on Home Assistant, if any. */
  deployedCommit?: string;
  /** The commit that was tried, when it differs from the deployed one. */
  candidateCommit?: string;
  detail: string;
};

/** A notification; the Home Assistant port gives each kind its title. */
export type DeployNotification = {
  /** Markdown. */
  message: string;
};

/** Everything the Automation deploy module needs from Home Assistant. */
export interface HomeAssistantPort {
  /** Restart the Add-on through the Supervisor. */
  restart(): Promise<void>;
  /** Set `sensor.typehass_automation_deploy`. */
  setDeployState(update: DeployStateUpdate): Promise<void>;
  /** Raise (or replace) the deploy notification. */
  raiseNotification(notification: DeployNotification): Promise<void>;
  /** Dismiss the deploy notification, if any. */
  clearNotification(): Promise<void>;
  /**
   * Raise (or replace) the notification listing edits made on Home Assistant
   * that a deploy discarded. It is separate from the deploy notification, so
   * a successful deploy or load never clears it.
   */
  raiseDiscardedEditsNotification(
    notification: DeployNotification,
  ): Promise<void>;
  /**
   * Call `handler` with the event data of every `typehass_deploy` event
   * fired in Home Assistant. The data is untrusted: anyone who can fire an
   * event in Home Assistant controls it.
   */
  onDeployRequest(handler: (eventData: unknown) => Promise<void>): void;
}

/** What a deploy request asks for, beyond fetching and deploying the tip. */
export type DeployRequest = {
  /**
   * Deploy even though the branch history was rewritten since the last
   * deploy (`{"accept_history_rewrite": true}` in the event data).
   */
  acceptHistoryRewrite?: boolean;
};

export type AutomationDeployConfig = {
  /**
   * SSH URL of the Automation repository (`file://` works in tests). Without
   * it, or without allowed signers, the module is not configured: it deploys
   * nothing and raises a setup notification instead.
   */
  repositoryUrl?: string;
  branch: string;
  /**
   * SSH public key lines (`ssh-mldsa44-ed25519 AAAA... comment`). They must
   * all be post-quantum: one Classical key leaves the module not configured.
   */
  allowedSigners: string[];
  pollIntervalSeconds: number;
  /** The Automation project on Home Assistant, e.g. `/config/typehass`. */
  projectDir: string;
  /** The Add-on's private data directory for the clone, staging and state. */
  dataDir: string;
  /**
   * The DENO_DIR the Add-on runs with. Deploys type-check with it, so the
   * dependencies a commit declares are cached where the Add-on finds them.
   */
  denoDir: string;
  /**
   * The Add-on signing key's private key file, `mldsa44-ed25519`. It signs
   * the Add-on's own commits. Generated on first use if missing.
   */
  signingKeyFile: string;
  /**
   * The Add-on transport key's private key file, Ed25519: the deploy key
   * fetches and pushes authenticate with. Generated on first use if missing.
   */
  transportKeyFile: string;
  /** The SDK source in the image, e.g. `/app/src/lib`. */
  sdkSourceDir: string;
  /** The generated types written by typegen. */
  generatedTypesFile: string;
  /**
   * Subscribe to typegen's regenerations of `generatedTypesFile`. Once
   * started, the module publishes the types on every one.
   */
  onTypesRegenerated?: (listener: () => Promise<void>) => void;
  logger?: Logger;
};

export interface AutomationDeploy {
  /**
   * Whether a repository and at least one allowed signer are configured, and
   * no Classical key is listed. When false, no automations may run.
   */
  readonly configured: boolean;
  /**
   * Publish the Add-on's SDK, generated types and tsconfig.json to the
   * Automation repository, then fetch and deploy. After that, fetch on every
   * polling interval and on every deploy request from Home Assistant, and
   * publish whenever the types are regenerated. Resolves once the startup
   * publish and fetch have finished; their failures are reported and
   * logged, never thrown.
   */
  start(): Promise<void>;
  /** Stop polling and deploy requests; wait for a running deploy to finish. */
  stop(): Promise<void>;
  /**
   * Fetch and deploy the branch tip now, even one that was refused before.
   * If the Automation repository has no branches at all and nothing was ever
   * deployed, seed the branch with the Automation project instead; a missing
   * branch otherwise is `fetch_failed`.
   */
  deployNow(request?: DeployRequest): Promise<void>;
  /** Report how loading the deployed Automation project went. */
  reportLoadResult(result: LoadResult): Promise<void>;
}

/** The outcome of loading the Automation project at startup. */
export type LoadResult = { ok: true } | { ok: false; error: unknown };

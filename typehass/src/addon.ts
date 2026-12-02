/**
 * The Add-on's runtime surroundings: where its files live in the container
 * and the environment the Supervisor gives it. Add-on-internal; not part of
 * the SDK.
 */
import type { LogLevel } from "./lib/ha_logger.ts";

/** The Automation project on Home Assistant. */
export const PROJECT_DIR = "/config/typehass";
/** The Automation project's entrypoint. */
export const ENTRYPOINT_FILE = `${PROJECT_DIR}/main.ts`;
/** The SDK source shipped in the image. */
export const SDK_SOURCE_DIR = "/app/src/lib";
/** Where the SDK is synced to in the Automation project. */
export const SDK_TARGET_DIR = `${PROJECT_DIR}/sdk`;
/** The generated types typegen writes into the Automation project. */
export const GENERATED_TYPES_FILE = `${SDK_TARGET_DIR}/generated/mod.ts`;
/** The Add-on's private, backed-up data directory. */
export const DATA_DIR = "/data";
/**
 * The DENO_DIR the Add-on runs with. Deploys type-check with it, so the
 * Automation project's dependencies are cached where the running Add-on
 * finds them. run.sh exports the same path.
 */
export const DENO_DIR = `${DATA_DIR}/deno`;

const LOG_LEVELS: readonly LogLevel[] = [
  "debug",
  "info",
  "warn",
  "error",
  "silent",
];

/** The Add-on's log level from `LOG_LEVEL`; `info` when unset or unknown. */
export function logLevel(): LogLevel {
  const level = Deno.env.get("LOG_LEVEL");
  return LOG_LEVELS.find((known) => known === level) ?? "info";
}

/** The Add-on's Supervisor token from `SUPERVISOR_TOKEN`. */
export function supervisorToken(): string {
  const token = Deno.env.get("SUPERVISOR_TOKEN");
  if (!token) {
    throw new Error("Missing SUPERVISOR_TOKEN environment variable!");
  }
  return token;
}

/** The message of a thrown value, whether or not it is an Error. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

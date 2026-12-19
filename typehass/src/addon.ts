import type { LogLevel } from "./lib/ha_logger.ts";

export const PROJECT_DIR = "/config/typehass";
export const ENTRYPOINT_FILE = `${PROJECT_DIR}/main.ts`;
export const SDK_SOURCE_DIR = "/app/src/lib";
export const SDK_TARGET_DIR = `${PROJECT_DIR}/sdk`;
export const GENERATED_TYPES_FILE = `${SDK_TARGET_DIR}/generated/mod.ts`;
export const DATA_DIR = "/data";
export const DENO_DIR = `${DATA_DIR}/deno`;

const LOG_LEVELS: readonly LogLevel[] = [
  "debug",
  "info",
  "warn",
  "error",
  "silent",
];

export function logLevel(): LogLevel {
  const level = Deno.env.get("LOG_LEVEL");
  return LOG_LEVELS.find((known) => known === level) ?? "info";
}

export function supervisorToken(): string {
  const token = Deno.env.get("SUPERVISOR_TOKEN");
  if (!token) {
    throw new Error("Missing SUPERVISOR_TOKEN environment variable!");
  }
  return token;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

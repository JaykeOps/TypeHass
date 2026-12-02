#!/usr/bin/with-contenv bash
set -euo pipefail

if ! command -v deno >/dev/null 2>&1; then
  echo "Deno is not installed or not on PATH" >&2
  exit 1
fi

# Automation deploys type-check each commit with this DENO_DIR, which caches
# the dependencies the committed deno.json declares. Running with the same
# DENO_DIR and --cached-only means the Automation project never needs a
# registry at runtime. Keep it equal to DENO_DIR in src/addon.ts.
export DENO_DIR=/data/deno

# Resolve imports through the deployed deno.json (the user's dependencies plus
# the typehass* entries), so committed dependencies really work. Before the
# first SDK sync has written it, fall back to the Add-on's own import map.
PROJECT_CONFIG=/config/typehass/deno.json
if [ -f "${PROJECT_CONFIG}" ]; then
  RESOLUTION_ARGS=(--config="${PROJECT_CONFIG}" --no-lock --cached-only)
else
  RESOLUTION_ARGS=(--import-map=/app/import_map.json)
fi

exec deno run \
  --unstable-cron \
  "${RESOLUTION_ARGS[@]}" \
  --allow-net=supervisor \
  --allow-env=SUPERVISOR_TOKEN,LOG_LEVEL \
  --allow-read=/app,/config/typehass,/data \
  --allow-write=/config/typehass,/data \
  --allow-run=git,ssh-keygen,deno \
  /app/src/main.ts

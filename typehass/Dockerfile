# Pinned by version and digest; Renovate bumps both together.
FROM ghcr.io/home-assistant/base:3.24-2026.11.1@sha256:5021aac8a4b7f2a1397e23a9749dfe9f736463ffa471df6b200216c68d530fe6

ENV LOG_LEVEL=info

WORKDIR /app

RUN apk add --no-cache deno

COPY import_map.json /app/import_map.json
COPY src /app/src
COPY run.sh /run.sh

RUN chmod a+x /run.sh

# The version comes only from the build argument: releases pass the tag's
# X.Y.Z, local development passes "dev". There is deliberately no default.
ARG BUILD_VERSION
RUN if [ -z "${BUILD_VERSION}" ]; then \
      echo "BUILD_VERSION build argument is required (e.g. --build-arg BUILD_VERSION=dev)" >&2; \
      exit 1; \
    fi

LABEL \
  io.hass.version="${BUILD_VERSION}" \
  io.hass.type="app" \
  io.hass.arch="aarch64|amd64" \
  org.opencontainers.image.source="https://github.com/JaykeOps/TypeHass"

CMD [ "/run.sh" ]

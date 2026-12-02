# Pinned by version and digest; Renovate bumps both together.
FROM ghcr.io/home-assistant/base:3.24-2026.11.1@sha256:5021aac8a4b7f2a1397e23a9749dfe9f736463ffa471df6b200216c68d530fe6

ENV LOG_LEVEL=info

WORKDIR /app

# Deno is pinned so the same commit always builds the same image. Alpine keeps
# only the newest build of a package in each branch, so an old pin stops
# installing once Alpine updates Deno; Renovate proposes the new pin as a
# fix(deps) PR. When the base image moves to a new Alpine branch, change the
# alpine_3_NN part of depName below to match.
# renovate: datasource=repology depName=alpine_3_24/deno versioning=loose
ARG DENO_VERSION=2.7.4-r2
RUN apk add --no-cache "deno=${DENO_VERSION}"

# Automation deploys fetch the Automation repository over SSH and verify its
# commits' SSH signatures, so the image needs git, ssh and ssh-keygen. Pinned
# the same way as Deno.
# renovate: datasource=repology depName=alpine_3_24/git versioning=loose
ARG GIT_VERSION=2.54.1-r0
# renovate: datasource=repology depName=alpine_3_24/openssh-client-default versioning=loose
ARG OPENSSH_CLIENT_VERSION=10.3_p1-r2
RUN apk add --no-cache \
      "git=${GIT_VERSION}" \
      "openssh-client-default=${OPENSSH_CLIENT_VERSION}"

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

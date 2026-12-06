# Developing the Add-on locally

On `master`, `typehass/config.yaml` has the placeholder `version: "dev"` and sets
`image: "ghcr.io/jaykeops/typehass-{arch}"`. The `dev` image tag is never pushed.
So Home Assistant can't install `master` as it is: the Supervisor tries to pull
`ghcr.io/jaykeops/typehass-<arch>:dev` and fails. That is on purpose (see
[ADR 0001](adr/0001-tag-is-the-version-store-branch.md)). Only Releases, which
come from the `store` branch, can be installed.

The image takes its version only from the `BUILD_VERSION` build argument. It has
no default, and the build fails if you leave it out.

## Build the image

```sh
docker build --build-arg BUILD_VERSION=dev -t typehass:dev typehass/
docker inspect -f '{{index .Config.Labels "io.hass.version"}}' typehass:dev   # dev
```

## Run it in Home Assistant

Use a development Home Assistant instance, not your real one.

1. Copy the `typehass/` directory into the instance's local add-ons folder
   (`/addons/typehass`, for example through the Samba or SSH add-on).
2. In the copy, delete the `image:` line from `config.yaml`. Leave `version: "dev"`
   as it is. Without `image:`, the Supervisor builds the Dockerfile on the device
   and passes the config version as `BUILD_VERSION`, so the local build is
   labelled `dev`.
3. Go to **Settings → Add-ons → Add-on Store**, choose **⋮ → Check for updates**,
   and install **TypeHass** from the **Local add-ons** section.

Don't commit the stripped `config.yaml`. The `image:` key must stay on `master`.

## Run it without Home Assistant

The Add-on talks to the Supervisor, so it doesn't do anything useful by itself.
You can still check that the image starts and that Deno resolves:

```sh
docker run --rm --entrypoint deno typehass:dev --version
```

## Run the PR check

Every PR into `master` runs the `check` Dagger function (`.dagger/`). It runs
`deno check`, `deno fmt --check`, `deno lint` and `deno test` on the Add-on
source and builds the image for linux/amd64 and linux/arm64 with
`BUILD_VERSION=dev`, without pushing. Run the same thing locally from the
repository root:

```sh
dagger call check --source=.
```

Every PR also lints each of its commit messages with commitlint. Check yours
before pushing:

```sh
dagger call lint-commits --from=origin/master
```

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

The checks and tests run with the git, git-crypt, OpenSSH and Deno that
`flake.lock` pins, the same ones as the dev shell. Change them in `flake.nix`'s
`toolchain` list. The check first makes an `mldsa44-ed25519` key and fails if that OpenSSH
can't, since Automation deploys need OpenSSH 10.4+ (ADR 0002).

Every PR also lints each of its commit messages with commitlint. Check yours
before pushing:

```sh
dagger call lint-commits --from=origin/master
```

## Where tests go

Each module keeps its tests in a `test/` folder next to its source:

```text
src/automation_deploy/
├── mod.ts
├── daemon.ts
└── test/
    ├── fixtures.ts       # helpers shared by this module's tests
    ├── deploy_test.ts
    └── publish_test.ts
```

- Name a test file after the behaviour it covers (`publish_test.ts`), not after
  a source file. Most tests drive a module through its public interface, so
  there is often no `publish.ts` to match.
- Keep the `_test.ts` suffix. `deno test` only finds files named `*_test.ts`,
  `*.test.ts` or `test.ts`.
- Put test helpers and fixtures in `test/` as well, never among the source
  files.
- Tests for the **SDK** go in `src/lib/test/`. The SDK sync and the Automation
  deploy copy `src/lib` into the **Automation project** and publish it to the
  **Automation repository**, and they leave out `test/` folders and
  `*_test.ts` files, so the SDK's tests never reach a user.

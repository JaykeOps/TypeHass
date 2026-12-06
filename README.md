# TypeHass

A Home Assistant Add-on for writing automations in TypeScript. You write the
Automation project on your own machine and push signed commits to a private git
repository, the Automation repository. The Add-on runs your automations in a
zero-dependency Deno daemon on Home Assistant, and publishes the SDK and the
types generated from your instance back to the repository, always at the same
version as the Add-on.

## How it works

1. You create an empty, private repository and give the Add-on write access to
   it with a deploy key that the Add-on generates. The Add-on seeds the
   repository with what is in `/config/typehass` today.
2. You clone it, write automations in your own editor, and `git pull` the SDK
   and the generated entity and service types the Add-on commits.
3. You commit, signed with your own post-quantum SSH key
   (`ssh-mldsa44-ed25519`), and push. The Add-on fetches the repository every
   minute (or when you fire the `typehass_deploy` event), verifies that every
   new commit is signed by a key you allowed, type-checks it, and only then
   deploys it and restarts. A commit that fails any of these is refused, and the
   previous deploy keeps running.
4. `sensor.typehass_automation_deploy` and a persistent notification tell you
   how each deploy went.

Home Assistant only makes outbound connections; nothing on it listens for
uploads. A leaked backup or a stolen git-host account isn't enough to run code
in your house, because deploying needs your private signing key, which never
touches Home Assistant. Edits made on Home Assistant are overwritten by the next
deploy: the repository is the only source of truth, and the Add-on runs no
automations until one is configured.

The setup guide, the meaning of each sensor state, and the remaining risks are
in the Add-on's documentation, [typehass/DOCS.md](typehass/DOCS.md), which Home
Assistant also shows on the Add-on's **Documentation** tab. The design is
recorded in
[ADR 0002](docs/adr/0002-deploys-pulled-from-signed-automation-repository.md).

### Upgrading from 0.1

Earlier versions ran whatever you edited in `/config/typehass` on Home
Assistant. This is a breaking change: after updating, the Add-on runs no
automations until you configure an empty, private Automation repository, which
it then seeds with your current automations. Files that a `.gitignore` in
`/config/typehass` excludes are not seeded and are deleted by the next deploy,
so move secrets out first. Follow
[Migrating from TypeHass 0.1](typehass/DOCS.md#migrating-from-typehass-01).

## Install

[![Open your Home Assistant instance and show the add add-on repository dialog with this repository URL pre-filled.](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2FJaykeOps%2FTypeHass%23store)

The badge adds `https://github.com/JaykeOps/TypeHass#store`. The `store` branch
only ever holds released versions, and each one pulls a prebuilt image for your
architecture (amd64 or aarch64). To add it by hand, go to **Settings → Add-ons →
Add-on Store → ⋮ → Repositories** and paste that URL, including `#store`.
Without `#store` the Add-on can't be installed.

## Releases

Merging to `master` releases automatically when the merge contains a `feat`,
`fix` or breaking change: the version comes from the Conventional Commits since
the last `vX.Y.Z` tag. See the changelog on the `store` branch or the GitHub
Releases. The reasoning is in
[ADR 0001](docs/adr/0001-tag-is-the-version-store-branch.md).

## Development

- [docs/development.md](docs/development.md): build the image and run the Add-on
  in a development Home Assistant instance.
- [scripts/wizard/repo-settings.sh](scripts/wizard/repo-settings.sh): the one-off
  repository settings the release flow needs (rulesets, required checks,
  Renovate, public images).

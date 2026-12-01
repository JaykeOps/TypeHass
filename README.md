# TypeHass

A Home Assistant Add-on for writing automations in TypeScript. It runs them in a
zero-dependency Deno daemon and syncs the SDK they are written against into your
Home Assistant config, always at the same version as the Add-on.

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

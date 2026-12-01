# The git tag is the version; Home Assistant reads a release-only `store` branch

Home Assistant never looks at git tags. It reads `version` from `config.yaml` on whatever branch the user added. To publish a version, something has to be committed to that branch. We don't commit the version back to `master`. The `vX.Y.Z` tag is the version, the `config.yaml` version on `master` is the placeholder `dev`, and the release job commits only the files Home Assistant reads (`repository.yaml`, `config.yaml` with the real version, `CHANGELOG.md`, and the Add-on's docs and icons if present) to a separate `store` branch. Users add that branch as `https://github.com/JaykeOps/TypeHass#store`. This way the release runs on the short-lived `GITHUB_TOKEN` and `master`'s branch protection has no exceptions.

## Considered Options

- **A GitHub App with ruleset bypass committing the version to `master`.** Rejected. It needs a long-lived private key stored as a secret, and a ruleset bypass can't be limited to one file. Anything that got hold of the key could push unreviewed code past every `master` rule, and that code would become the next release. Bot commits on `master` would also force every open PR to rebase, because the ruleset requires branches to be up to date.
- **Making `store` the default branch** so users wouldn't need `#store`. Rejected because it disrupts day-to-day development: PRs would target `store` by default, the `~DEFAULT_BRANCH` ruleset would move to `store`, and the repo landing page would show `store`.
- **A Release PR (release-please).** Rejected in favour of releasing on every merge that bumps the version.

## Consequences

- `master` never shows the released version. Look at tags, GitHub Releases or `store`.
- Users' repository URLs contain `#store`, so renaming or removing that branch breaks every installation. The README badge makes `#store` part of the link.
- Adding the bare URL gets `master`, where the `dev` image tag is never pushed, so the install fails loudly instead of building unreleased code on the user's device.
- `store` only moves forward, and a ruleset forbids deleting it or force-pushing. Its history is the history of what users were offered.
- If a run fails after tagging, the next run commits the missing release to `store`, so the fix is always to rerun the workflow.
- Release runs share one concurrency group and are never cancelled once running, but GitHub keeps at most one pending run per group. A burst of merges can cancel a pending run in the middle. Nothing is lost, because the next run releases every commit since the last tag.

# TypeHass

A Home Assistant add-on that runs TypeScript automations, and ships the SDK those automations are written against.

## Language

### Distribution

**Add-on**:
The single versioned unit TypeHass ships to Home Assistant users. The **SDK** travels inside it and always carries the same version.
_Avoid_: App, plugin, integration

**SDK**:
The TypeScript library that the **Add-on** syncs into the user's Home Assistant config so automations can import it. It is never released on its own.
_Avoid_: Library, client

**Release**:
A published version of the **Add-on**: a semver number, a git tag, and prebuilt multi-arch images that Home Assistant users pull as an update. A Release is cut each time a change that bumps the version (a feature, a fix or a breaking change) lands on master. Changes that bump nothing wait for the next one.
_Avoid_: Automation deploy, publish, build

**Store**:
What Home Assistant users add to get the **Add-on**. It only ever shows **Releases**, never unreleased work.
_Avoid_: Channel, repository, master

**Breaking change**:
A change that can break a user's existing automations when they update the **Add-on**, most commonly by removing or changing something in the **SDK**'s public API. It always makes the next **Release** a breaking one.
_Avoid_: Major change

### Automations

**Automation project**:
The user's own TypeScript code that the **Add-on** runs: a single entrypoint, everything it imports, and the dependencies it declares. The **SDK** is not part of it, even though the **Add-on** publishes a copy next to it. It lives in the **Automation repository**, never on Home Assistant first.
_Avoid_: Automations folder, scripts, config

**Automation repository**:
The remote git repository that the user and the **Add-on** share. The user pushes the **Automation project** to it; the **Add-on** publishes the **SDK** to it and takes **Automation deploys** from it. It is the only source of truth for the **Automation project**, and the **Add-on** runs no automations until one is configured.
_Avoid_: Config repo, TypeHass repository, remote

**Automation deploy**:
The **Add-on** bringing a new commit of the **Automation repository** into service: replacing the **Automation project** on Home Assistant with that commit's and restarting the automations. Only work signed by one of the user's allowed keys is ever deployed; anything else is refused and the previous deploy keeps running.
_Avoid_: Sync, push, upload, Release

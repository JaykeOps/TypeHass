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
_Avoid_: Deploy, publish, build

**Store**:
What Home Assistant users add to get the **Add-on**. It only ever shows **Releases**, never unreleased work.
_Avoid_: Channel, repository, master

**Breaking change**:
A change that can break a user's existing automations when they update the **Add-on**, most commonly by removing or changing something in the **SDK**'s public API. It always makes the next **Release** a breaking one.
_Avoid_: Major change

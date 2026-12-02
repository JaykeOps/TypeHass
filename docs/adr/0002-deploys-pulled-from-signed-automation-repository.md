# Automation deploys are pulled from a signed Automation repository

Users write their Automation project on their own machine, so it has to reach Home Assistant somehow. We don't open anything on Home Assistant to receive it. The user and the Add-on share a remote git repository, the Automation repository. The user pushes to it. The Add-on polls it, or deploys when the `typehass_deploy` event is fired, and it publishes the SDK and the generated types to it so the user's editor has them. Home Assistant only ever makes outbound connections. The repository is required and is the only source of truth: the Add-on runs nothing until one is configured, and edits made on Home Assistant are discarded at the next deploy.

Anyone who can push to the repository could run code with the Add-on's Supervisor token, which means they control the house. So the Add-on deploys only commits signed with SSH by a key the user lists in the Add-on's options. Every commit since the last deploy must carry such a signature. The one exception is a commit the Add-on signed itself that changes nothing outside `sdk/`. The Add-on never runs the repository's `sdk/`: it always writes the SDK from its own image and generates the types itself, so `sdk/` in the repository is output only. The Add-on's own signing key is never an allowed signer. It exists only so branch protection can require signed commits.

## Considered Options

- **An upload endpoint in the Add-on, called by a CLI the Add-on serves.** Rejected. A published port puts an endpoint that runs code on the LAN, usually over plain HTTP. Ingress avoids the port and lets Home Assistant check admin rights, but we would still have to get upload handling and archive extraction right ourselves. Git is far better tested.
- **Relying on credential scope and branch protection without signatures.** Rejected. The repository credential sits in the Add-on's options, which go into Home Assistant backups, and backups often end up in cloud storage. Without signatures, a leaked backup would let anyone deploy code. With signatures, the git host and the credential are both untrusted. Deploying needs the user's private key, which never touches Home Assistant.
- **Putting the Add-on's key on the allowed-signer list** so its `sdk/` commits verify like any other. Rejected because that key lives in `/data`, which is backed up next to the credential. A leaked backup would contain everything needed to deploy.
- **Two credentials**: read-only for the Automation project, write access only for wherever the types are published. Rejected. Signatures already stop a leaked credential from deploying anything. Splitting would only prevent the deploy stalls described under Consequences, and it would force the user's editor to fetch the types from a second place.

## Consequences

- Making the repository required is a Breaking change. If the configured repository is empty, the Add-on first commits the current `/config/typehass` into it. It then records that commit as already deployed without verifying it, because it is what is already running.
- The first deploy from a non-empty repository needs the branch tip signed by an allowed key, apart from the Add-on's own `sdk/` commits on top of it.
- Rewriting the branch's history, by a force-push or a reset to an older commit, stops deploys until the user accepts the rewrite by firing `typehass_deploy` with `{"accept_history_rewrite": true}`. The rewritten tip is then verified like a first deploy.
- A merge made in a git host's web UI is signed by the host, not the user, so it is refused. Merge or rebase locally and push signed commits.
- Before switching, the Add-on checks the new commit in a staging directory. If the check fails, the previous commit keeps running. A commit that passes the check but fails when it loads is live; the fix is to push again. The Add-on stays up either way, so it can always receive the fix.
- The Add-on restarts itself through the Supervisor (`/addons/self/restart`). It doesn't exit, because Home Assistant only restarts an exited Add-on when the user has turned on Watchdog, which is off by default.
- Remaining risks with a leaked backup:
  - Someone holding a leaked backup can push commits that are refused, which stalls deploys until the user removes them. The deploy sensor shows this.
  - They can also poison `sdk/` in the repository. That runs on the user's own machine if the user runs their automations there. Branch protection that forbids force-pushes and deletion keeps the history intact.
- The repository must be private. The generated types list every entity in the house: locks, alarms, cameras and presence sensors.
- The Add-on image needs `git`, and the Add-on needs outbound network access to the git host.

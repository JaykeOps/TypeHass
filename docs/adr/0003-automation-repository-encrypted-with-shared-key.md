# The Automation repository is encrypted with a shared Repository encryption key

ADR 0002 protects the integrity of Automation deploys, but the git host, and anyone who gets a copy of the Automation repository, can read all of it. That includes Home Assistant data: the generated types list every entity and service in the house, and the Automation project names the entities it uses and encodes the household's routines. Home Assistant backups are encrypted by default, so the repository is the copy of this data off the box that is normally unencrypted. So every file in the Automation repository except `.gitattributes` is encrypted with git-crypt in symmetric mode, under a Repository encryption key that the user generates and pastes into the Add-on's options. It is mandatory from the first Release with an Automation repository (v0.2.0), with no opt-out: the seed is the first time the Automation project reaches a git host, and plaintext that reaches one can't be taken back. The key is AES-256 and is never wrapped with public-key cryptography, so ciphertext recorded today can't be decrypted later by breaking a public-key algorithm. Commit signatures cover the ciphertext, so deploy safety is unchanged.

Confidentiality has to hold against a git host that attacks on purpose, as integrity already does. A host can inject a commit that removes the encryption rules from `.gitattributes`. git-crypt's README admits this, and we reproduced it: after the user pulls, their next signed commit reaches the host in plaintext. Three defences go with the encryption:

- **The Add-on refuses unencrypted commits.** Every commit since the last deploy, or all reachable history on a first deploy, must have the expected `.gitattributes` and nothing else in plaintext, symlinks included. Otherwise the Add-on refuses the deploy and says so on the deploy sensor.
- **The Add-on guards its own pushes.** It pins the encryption rules outside the repository, checks every blob before it pushes, and publishes `sdk/` only on top of a commit it has verified.
- **The user installs a Clone guard on each clone**, from the setup guide and never from the repository, which the host controls. It pins the encryption rules in `.git/info/attributes`, which takes precedence over `.gitattributes`. A `pre-push` hook refuses any blob that isn't valid git-crypt ciphertext. A `reference-transaction` hook applies the Add-on's signature rule to every incoming commit: the whole history on a fresh clone, where the root may be the Add-on's seed. It also refuses a rewrite of the remote branch unless the new tip is already in a local branch or the user accepts it. git's own `--verify-signatures` can't do this job: it checks only the tip, and `pull --rebase` ignores it.

## Considered Options

- **git-remote-gcrypt**, which encrypts the whole repository, metadata included. Rejected. Every push force-pushes a new root commit, so it can't coexist with force-push protection. With the user and the Add-on both pushing, each can silently drop the other's commits, and every push re-uploads the whole history. Its post-quantum encryption needs GnuPG 2.5, which nixpkgs ships only as experimental.
- **age with post-quantum recipients**, through git-agecrypt and `age-plugin-pq`. Rejected for now, and planned as the successor. Each side would hold its own key, so no secret would cross between the user and Home Assistant, and it works in a prototype. But git-agecrypt is an unaudited hobby tool whose author advises against relying on it. We would move once a maintained git integration exists.
- **Writing our own age-based git filter.** Rejected. It's a lot of security-critical code to own, and it would delay v0.2.0.
- **Encrypting only the generated types**, to the user's post-quantum age key. Rejected. It needs no shared secret, but the Automation project would stay readable to the host.
- **Optional encryption.** Rejected. Refusing any unencrypted file is the Add-on's defence against the downgrade. With an opt-out, that check becomes conditional, and an attacker could try to steer it.
- **SOPS, transcrypt and git-secret.** Rejected. SOPS treats source files as opaque blobs. transcrypt uses unauthenticated AES-CBC with an MD5-derived key. git-secret depends on GnuPG and has had no release since 2022.
- **Self-hosting the repository** leaves nothing in plaintext on a third party. It's documented as an option, not required.
- **Batching the Add-on's publishes** so their timing doesn't show when entities change. Rejected. Timing is metadata, which matters less than contents, and types should be fresh while the user writes an automation for a device they just added.
- **Rotating the key in place.** Rejected. git-crypt can't rotate keys, and history encrypted with the old key stays readable to anyone holding it. Replacing the key means a new Automation repository, which the Add-on seeds from what is deployed.

## Consequences

- **A shared secret now crosses.** Until now only public keys crossed between the user's machine and Home Assistant; now both hold the Repository encryption key. Both places already hold the plaintext. What the key adds: anyone with the key and a copy of the repository can read its whole history, and every later commit until the user moves to a new repository. The key sits in the Add-on's options, so it is in every Home Assistant backup.
- **Setup gains a step.** Without a key the Add-on is `not_configured` and seeds nothing. This is part of v0.2.0's Breaking change. The `repository_encryption_key` option is declared optional in the Add-on's option schema, so that the Supervisor still starts the Add-on without it and the Add-on can show the `not_configured` guidance; the Add-on enforces the key at runtime.
- **Plaintext history means a new repository.** A first deploy from a non-empty repository whose history holds any unencrypted file is refused. The user creates a new repository.
- **The git host's web UI shows ciphertext.** Editing a file there commits plaintext, which the Add-on refuses to deploy, but the host already has it.
- **Every clone needs git-crypt and the Clone guard.** The Clone guard doesn't cover:
  - `git push --no-verify`;
  - a clone without the Clone guard;
  - pushes through the host's web UI or API;
  - a host that stops serving new commits, which the user can spot by comparing their clone with the deploy sensor.
- **What stays readable:** file names, commit messages, file sizes and commit timing. Specifically:
  - The Add-on's own paths and commit messages are fixed.
  - It pads the generated types to fixed size buckets.
  - The setup guide tells users to keep device names out of file names and commit messages.
- **The repository should still be private**, because of that metadata. It's no longer the only thing protecting the contents. This replaces ADR 0002's "The repository must be private" consequence.
- **The Add-on image needs git-crypt.**

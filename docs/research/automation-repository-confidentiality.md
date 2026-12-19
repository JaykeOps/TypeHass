# Automation repository confidentiality

Research notes, 2026-12-19, for the open question on draft PR #37: the security model in
[ADR 0002](../adr/0002-deploys-pulled-from-signed-automation-repository.md) protects the
**integrity** of **Automation deploys**, but it does nothing for **confidentiality**. The git host,
and anyone who gets read access to the **Automation repository** or a clone of it, can read the
**Automation project**, the generated types and all metadata. These notes ask whether repository
encryption fixes that, and what else would.

**Priority, set by the user:** what must be protected is **Home Assistant data**: the contents of
the Automation project, the generated types and the **SDK** as published. Git metadata (authors,
timezones, commit timing, signer keys, the IP address the Add-on polls from) matters less. It's
still listed here, but as secondary, and it doesn't decide the ranking. Where metadata carries Home
Assistant data, such as file names or publish timing that follows the entity registry, it's treated
as in scope.

Sources are primary only: the projects' own READMEs, source code, release notes and specs, RFCs,
git's own documentation, Home Assistant's own documentation, nixpkgs package definitions, and this
repo's code. Repo code is cited as `file:line` links. External code is cited at the commit that was
current on 2026-12-19.

## Summary

- **The Home Assistant data in the repository is the Automation project and the generated types.**
  `sdk/generated/mod.ts` lists every entity ID and every service. The Automation project names the
  entities it uses and encodes the household's routines. Today both sit on the git host in
  plaintext.
- **Home Assistant backups are encrypted by default, so the plaintext repository is now the weakest
  copy of this data off the box.** Home Assistant's own docs say backups are "encrypted by default"
  with SecureTar v3 (XChaCha20-Poly1305, Argon2id), and that backups on Home Assistant Link are
  always encrypted ([Backup emergency kit](https://www.home-assistant.io/more-info/backup-emergency-kit/)).
  The earlier version of this note said a leaked backup exposes everything anyway. That's only true
  for a backup whose encryption was turned off, a copy downloaded through the UI (which decrypts on
  the fly), or a leaked emergency kit. This **strengthens** the case for repository encryption.
- **Recommendation, unchanged: git-crypt in symmetric-key mode, encrypting every file except
  `.gitattributes`, shipped in v0.2.0 or not as a default at all.**
  - It encrypts the contents of both priorities.
  - Its key is AES-256 and is never wrapped with public-key crypto, so "harvest now, decrypt later"
    doesn't apply. age's maintainers make the same point: symmetric encryption "already
    post-quantum".
  - The ML-DSA commit signatures still cover the ciphertext, so integrity is unchanged.
  - Its encryption is deterministic, which fits the Add-on's git logic. I re-ran the prototype on
    0.8.0, and it behaves identically to 0.7.0: same ciphertext for the same key.
- **What git-crypt leaves in plaintext that counts as Home Assistant data** (§2.1.1):
  - The Add-on itself leaks none in names or messages. Its paths and its two commit messages are
    fixed.
  - Files the *user* names after devices are visible to the host, and the seed pushes whatever names
    `/config/typehass` already has.
  - User commit messages are visible.
  - The **exact size** of `sdk/generated/mod.ts`, its size change at each publish, and whether it
    returns to an earlier state are visible.
  - Publish timing follows changes to the entity registry.
  - Most of this can be reduced: name guidance for users, padding the generated file, and batching
    publishes.
- **The `.gitattributes` downgrade is real.** I reproduced it with 0.8.0. A host that injects an
  unsigned commit emptying `.gitattributes` gets the user's next commit in plaintext, including the
  old contents of files the user edits. Users need a verify-before-build check.
- **git-remote-gcrypt loses its main advantage.** Hiding metadata no longer weighs much. It still
  hides file names and per-file sizes, but it remains unusable on a git host: it force-pushes, loses
  commits with two writers, and re-uploads the whole history.
- **Runner-up: age, now tested.** git-agecrypt 0.6.0 with age v1.4.0's `age-plugin-pq` did encrypt
  to an `mlkem768x25519` (hybrid post-quantum) recipient, and a fresh clone decrypted it. It's still
  a hobby tool, and its encryption cache would have to live on the Add-on.
- **The fallback is weaker under the content priority.** Encrypting only the generated types with
  age protects one of the two things that matter and leaves the Automation project in plaintext.
- **Timing:** v0.2.0 is the Release that creates and seeds every Automation repository. Plaintext
  that reaches the host in a seed can't be taken back later.

## 1. Threat model

### 1.1 Home Assistant data in the repository (primary)

| Item | Where it comes from | What it reveals |
| --- | --- | --- |
| `sdk/generated/mod.ts` | The type generator fetches `/api/states` and `/api/services` ([typegen/mod.ts:103-116](../../typehass/src/typegen/mod.ts#L103-L116)). It renders each ID as one array line ([typegen/mod.ts:72-79](../../typehass/src/typegen/mod.ts#L72-L79), [:118-143](../../typehass/src/typegen/mod.ts#L118-L143)). The file is copied into each publish ([managed_paths.ts:24-30](../../typehass/src/automation_deploy/project/managed_paths.ts#L24-L30)). | Every entity ID, so every lock, alarm panel, camera and presence sensor ([ADR 0002](../adr/0002-deploys-pulled-from-signed-automation-repository.md), "The repository must be private"; [DOCS.md:56-59](../../typehass/DOCS.md#L56-L59)). Every service, so which integrations are installed. Only IDs are written, not attributes, areas or friendly names ([typegen/mod.ts:108-116](../../typehass/src/typegen/mod.ts#L108-L116)). |
| The Automation project (`main.ts`, its imports, `deno.json`) | Written by the user. The seed commits everything in `/config/typehass` that isn't ignored ([seed.ts:16-26](../../typehass/src/automation_deploy/seed.ts#L16-L26), [addon_commits.ts:70](../../typehass/src/automation_deploy/git/addon_commits.ts#L70)). | The entity IDs it uses and the household's logic: presence, schedules, alarm arming. Possibly secrets: the guide warns that the seed commits them unless a `.gitignore` excludes them ([DOCS.md:246-254](../../typehass/DOCS.md#L246-L254)). |
| The rest of `sdk/` and `tsconfig.json` | Copied from the Add-on image ([managed_paths.ts:16-32](../../typehass/src/automation_deploy/project/managed_paths.ts#L16-L32), [sdk_sync/mod.ts:33-58](../../typehass/src/sdk_sync/mod.ts#L33-L58)) | Public code, the same for every user of a version. It contains no Home Assistant data. Encrypting it costs nothing and hides the version. |
| User-chosen file names | Free-form; only `main.ts` is fixed ([staging.ts:5](../../typehass/src/automation_deploy/project/staging.ts#L5)) | Device and room names, if users name files after them (for example `garage_door.ts`). See §2.1.1. |
| Publish timing | The Add-on publishes at startup and every time types are regenerated ([automation_deploy/mod.ts:190-199](../../typehass/src/automation_deploy/mod.ts#L190-L199)). Types are regenerated on `entity_registry_updated`, `state_changed` (new entities) and `service_registered` ([typegen/mod.ts:247-260](../../typehass/src/typegen/mod.ts#L247-L260)). | When devices or integrations are added or removed. This is metadata that carries Home Assistant events, so it's treated as in scope. In plaintext, the diff also shows *which* entity. |

### 1.2 Git metadata (secondary)

| Item | Source | Reveals |
| --- | --- | --- |
| Commit authors and dates | git object format. Add-on commits use a fixed identity ([addon_commits.ts:8-11](../../typehass/src/automation_deploy/git/addon_commits.ts#L8-L11)) but real timestamps. | The user's name, email and timezone; activity patterns. |
| Commit messages | User: free-form. Add-on: two fixed strings ([seed.ts:23](../../typehass/src/automation_deploy/seed.ts#L23), [publish.ts:27](../../typehass/src/automation_deploy/publish.ts#L27)). | Whatever users write. Treated as in scope if users mention devices (§2.1.1). |
| Signer public keys | An SSH signature embeds the signer's public key ([PROTOCOL.sshsig](https://github.com/openssh/openssh-portable/blob/master/PROTOCOL.sshsig), `string publickey`), stored in the commit's `gpgsig` header ([gitformat-signature:105-111](https://github.com/git/git/blob/master/Documentation/gitformat-signature.adoc#L105-L111)). | Stable identifiers that link the user's **Allowed signer** key and the **Add-on signing key** to their uses elsewhere. |
| Access pattern | The Add-on polls every `poll_interval_seconds`, 60 by default ([config.yaml:25](../../typehass/config.yaml#L25)) | The home's IP address and when Home Assistant is up. |

### 1.3 Who can read it, and what repository encryption changes

| Adversary | Reads today | With content encryption (git-crypt) |
| --- | --- | --- |
| The git host operator, a breach of it, legal process served on it | Everything | Contents protected. Names, sizes, timing and metadata are still visible (§2.1.1). |
| The user's git-host account and its tokens (PATs, OAuth and GitHub Apps, CI) | Everything | The same as the host. |
| Collaborators, or a repository accidentally made public | Everything | The same as the host. |
| A leaked clone (a laptop backup, a copied `.git`) | Everything | The objects in `.git` are ciphertext, but an unlocked working tree is plaintext. |
| A leaked **Add-on transport key** alone | Everything; it's a read/write deploy key | Contents protected, *unless* the attacker also has the decryption key. |
| A Home Assistant backup | It holds `/config/typehass` and, under **Apps**, the Add-on and its data in `/data` (keys, `options.json`). See the notes after this table. | Unchanged: the backup holds the project in plaintext. A backup that is encrypted (the default) protects both. |
| A signed commit, meaning malicious code the user signed | Everything in `/data` ([DOCS.md:434-440](../../typehass/DOCS.md#L434-L440)) | No change. |
| Someone recording the transport now to decrypt it later | git over SSH. OpenSSH's default key exchange is hybrid post-quantum, `mlkem768x25519-sha256` first ([myproposal.h](https://github.com/openssh/openssh-portable/blob/master/myproposal.h#L27-L41)), when the host supports it. | That protects the transport, not storage. Anything stored on the host has to be post-quantum-safe at rest, which AES-256 is. |

**Notes on Home Assistant backups.**

- **What a backup contains.** "Home Assistant settings … include the config folder", and
  "Automatic backups always include them". "The installed apps and their data are backed up under
  Apps". The recommended automatic backup "backs up everything daily, except media, the share
  folder, and the local apps folder" ([Backups](https://www.home-assistant.io/common-tasks/general/backups/)).
  The Supervisor writes the options to `/data/options.json` ([Supervisor options guide](https://contributors.home-assistant.io/apps/guides/options/)),
  so options are part of the Add-on's backed-up data.
- **Encryption.** Backups are "encrypted by default". Encryption can be turned off for each storage
  location except Home Assistant Link. Downloads from the backup page are "decrypted on the fly"
  unless the user picks the encrypted download ([Backups](https://www.home-assistant.io/common-tasks/general/backups/)).
  The format is SecureTar v3 with XChaCha20-Poly1305 and an Argon2id-derived key. Older backups use
  AES-128. The backup's name, date and Home Assistant version stay unencrypted ([Backup emergency kit](https://www.home-assistant.io/more-info/backup-emergency-kit/)).
- **A correction to the setup guide's wording.** The guide's warning about leaked backups
  ([DOCS.md:414-419](../../typehass/DOCS.md#L414-L419)) and ADR 0002's backup rationale describe a
  backup that can be read. That's true for unencrypted or downloaded backups. Encrypted backups are
  the default. This doesn't weaken ADR 0002, since signatures are needed either way, but the guide
  could say so. That's a follow-up outside this note.

**Conclusion:** with backups encrypted by default, the git host and everything that reads the
repository through it hold **the only routinely unencrypted copy of the Home Assistant data outside
the house**. Repository encryption targets exactly that.

### 1.4 What any solution must keep working

1. **Signature verification.** `git log --format=%G?…` checks every commit since the last deploy
   against the allowed signers ([signatures.ts:28-34](../../typehass/src/automation_deploy/git/signatures.ts#L28-L34)).
   A commit signature covers the commit object, which names the tree, which names the blob
   hashes ([gitformat-signature:105-111](https://github.com/git/git/blob/master/Documentation/gitformat-signature.adoc#L105-L111)).
2. **The Add-on commit rule.** A commit by the Add-on signing key that changes only `sdk/` or
   `tsconfig.json` is accepted. This is checked by **path** ([signatures.ts:54](../../typehass/src/automation_deploy/git/signatures.ts#L54),
   [managed_paths.ts:4-9](../../typehass/src/automation_deploy/project/managed_paths.ts#L4-L9)).
3. **Ancestry and history-rewrite checks** with `merge-base --is-ancestor` ([deploy.ts:148-163](../../typehass/src/automation_deploy/deploy.ts#L148-L163)).
4. **Staging and `deno check`** need plaintext on Home Assistant ([repository.ts:136-146](../../typehass/src/automation_deploy/git/repository.ts#L136-L146),
   [staging.ts:7-56](../../typehass/src/automation_deploy/project/staging.ts#L7-L56)), so the Add-on
   must be able to decrypt the Automation project.
5. **Discarded-edits detection** compares tree blob hashes with `git hash-object --no-filters`
   ([discarded_edits.ts:16-24](../../typehass/src/automation_deploy/project/discarded_edits.ts#L16-L24),
   [repository.ts:125-135](../../typehass/src/automation_deploy/git/repository.ts#L125-L135)), and
   it reads `deno.json` with `git show` ([discarded_edits.ts:37](../../typehass/src/automation_deploy/project/discarded_edits.ts#L37)).
6. **The no-change skip for Add-on commits**, which compares trees ([addon_commits.ts:75-77](../../typehass/src/automation_deploy/git/addon_commits.ts#L75-L77)).
   It only works if encrypting unchanged content gives unchanged blobs.
7. **Two writers.** The user and the Add-on both push, and the Add-on retries when a push is
   rejected as non-fast-forward ([addon_commits.ts:92-107](../../typehass/src/automation_deploy/git/addon_commits.ts#L92-L107)).
   Users turn on "Block force pushes" and "Restrict deletions" ([DOCS.md:202-211](../../typehass/DOCS.md#L202-L211)).
8. **The seed** commits `/config/typehass` as the first commit ([seed.ts:16-26](../../typehass/src/automation_deploy/seed.ts#L16-L26)).
   With encryption on, the seed must already be encrypted.
9. **The user's editor** needs plaintext types and code after `git pull` ([DOCS.md:8-10](../../typehass/DOCS.md#L8-L10)).

## 2. Candidates

### 2.1 git-crypt

**How it works.** git-crypt is a clean/smudge filter. Its crypto is AES-256-CTR with a synthetic
IV: the first 12 bytes of HMAC-SHA1 over the plaintext. That makes it deterministic. The file is
stored as `\0GITCRYPT\0` + IV + ciphertext ([commands.cpp:773-804](https://github.com/AGWA/git-crypt/blob/8c7a90ff38fc9daf41e5f6ccb3f105ee82782231/commands.cpp#L773-L804);
32-byte AES key and 64-byte HMAC key, [key.hpp:41-42](https://github.com/AGWA/git-crypt/blob/8c7a90ff38fc9daf41e5f6ccb3f105ee82782231/key.hpp#L41-L42)).
Decryption recomputes the HMAC and fails with "encrypted file has been tampered with!" on a
mismatch ([commands.cpp:857-862](https://github.com/AGWA/git-crypt/blob/8c7a90ff38fc9daf41e5f6ccb3f105ee82782231/commands.cpp#L857-L862)).
A blob *without* the header is passed through as plaintext, with a warning, and the exit status is
still success ([commands.cpp:887-897](https://github.com/AGWA/git-crypt/blob/8c7a90ff38fc9daf41e5f6ccb3f105ee82782231/commands.cpp#L887-L897)).
I confirmed both behaviours on 0.8.0 (§5).

**What the README says it doesn't hide.** "git-crypt does not encrypt file names, commit messages,
symlink targets, gitlinks, or other metadata", and it "does not hide when a file does or doesn't
change, the length of a file, or the fact that two files are identical" ([README](https://github.com/AGWA/git-crypt/blob/8c7a90ff38fc9daf41e5f6ccb3f105ee82782231/README.md)).

#### 2.1.1 Where Home Assistant data still leaks in plaintext under git-crypt

| Channel | Who writes it | Carries Home Assistant data? | Evidence | Mitigation |
| --- | --- | --- | --- | --- |
| Paths the Add-on writes | The Add-on | **No.** Only `sdk/` and `tsconfig.json` ([managed_paths.ts:4](../../typehass/src/automation_deploy/project/managed_paths.ts#L4)). SDK file names are copied from the image's `src/lib` ([sdk_sync/mod.ts:33-58](../../typehass/src/sdk_sync/mod.ts#L33-L58), [addon.ts:5](../../typehass/src/addon.ts#L5)). The generated file is always `sdk/generated/mod.ts` ([addon.ts:6-7](../../typehass/src/addon.ts#L6-L7), [managed_paths.ts:24-30](../../typehass/src/automation_deploy/project/managed_paths.ts#L24-L30)). Nothing is named after an entity. | Code | None needed. |
| Paths the user writes | The user, and the seed for whatever already exists in `/config/typehass` ([addon_commits.ts:70](../../typehass/src/automation_deploy/git/addon_commits.ts#L70)) | **Yes, if users name files after devices or rooms.** Nothing prevents it, and the seed pushes existing names unchanged. | `git ls-tree` on the "host" listed every name (§5) | Recommend neutral file names in DOCS.md. Optionally, the Add-on could warn when a path contains an entity ID from its own list. |
| Commit messages the Add-on writes | The Add-on | **No.** Exactly two fixed strings: "chore(typehass): seed the Automation repository from Home Assistant" ([seed.ts:23](../../typehass/src/automation_deploy/seed.ts#L23)) and "chore(typehass): publish the SDK and generated types" ([publish.ts:27](../../typehass/src/automation_deploy/publish.ts#L27)). They're passed through as `-m` with no interpolation ([addon_commits.ts:78-89](../../typehass/src/automation_deploy/git/addon_commits.ts#L78-L89)), under a fixed author ([addon_commits.ts:8-11](../../typehass/src/automation_deploy/git/addon_commits.ts#L8-L11)). | Code | Keep them fixed: never interpolate entity or service names into Add-on commit messages. |
| Commit messages the user writes | The user | **Yes, if users mention devices.** | git-crypt README | Document it. |
| Size of `sdk/generated/mod.ts` | The Add-on | **Yes.** The blob is exactly the plaintext length plus a 22-byte header (10-byte marker plus 12-byte IV: [commands.cpp:800-801](https://github.com/AGWA/git-crypt/blob/8c7a90ff38fc9daf41e5f6ccb3f105ee82782231/commands.cpp#L800-L801)), and CTR mode adds nothing. Each ID is one line of `  "<id>",` ([typegen/mod.ts:76-78](../../typehass/src/typegen/mod.ts#L76-L78)). So the size gives the total length of all IDs. Between two publishes, the change gives the summed length of the added or removed IDs, which narrows a new entity down to the IDs of that length. | Code, README | Pad the generated file to a size bucket (for example the next 4 KiB) with a constant comment. That stays deterministic, so the no-change skip still works. |
| Equality of `sdk/generated/mod.ts` across commits | The Add-on | **Yes, partly.** Deterministic encryption means that when the entity and service set returns to an earlier state (a device removed and re-added), the blob ID is *identical* to the earlier one, which the host can see. | README ("the fact that two files are identical"), [commands.cpp:773-792](https://github.com/AGWA/git-crypt/blob/8c7a90ff38fc9daf41e5f6ccb3f105ee82782231/commands.cpp#L773-L792) | Accept it, or add a publish counter to the file. A counter would defeat the no-change skip unless it changes only when the content does. |
| Publish timing | The Add-on | **Yes.** Each publish follows an entity-registry or service event ([typegen/mod.ts:247-260](../../typehass/src/typegen/mod.ts#L247-L260), [automation_deploy/mod.ts:199](../../typehass/src/automation_deploy/mod.ts#L199)). | Code | Batch publishes, for example at most once a day or only at startup, at the cost of fresher types in the editor. |
| `.gitattributes` | The user and the Add-on (seed) | **No**, provided it holds only `* filter=git-crypt diff=git-crypt` and `.gitattributes !filter !diff`. It must stay plaintext (README). | README | Keep it fixed. |
| Symlink targets and gitlinks | The user | Only if the user creates them | README | The Add-on can refuse symlinks, as it already does for `deno.json` ([staging.ts:20-23](../../typehass/src/automation_deploy/project/staging.ts#L20-L23)). |
| Branch name | The user (`repository_branch`) | Unlikely | [config.yaml:23](../../typehass/config.yaml#L23) | None. |
| Anything else the Add-on sends to the host | The Add-on | **No.** It only runs `ls-remote`, `fetch --no-tags` and `push` of its commits ([repository.ts:60-74](../../typehass/src/automation_deploy/git/repository.ts#L60-L74), [:90-92](../../typehass/src/automation_deploy/git/repository.ts#L90-L92)). Deploy status goes to a Home Assistant sensor, not to the repository. | Code | None needed. |

**Other limitations the README states** ([README](https://github.com/AGWA/git-crypt/blob/8c7a90ff38fc9daf41e5f6ccb3f105ee82782231/README.md)):

- no revoking of access, and no key rotation in symmetric mode;
- `.gitattributes` must be in place *before* sensitive files are added;
- "git-crypt cannot be used securely unless the entire repository is protected against tampering".

**Post-quantum status.**

- **Content:** AES-256, with no public-key primitive involved. age's maintainers make the same
  argument for symmetric encryption. They say password-encrypted files "are already post-quantum
  and require no action", and that "Concerns about symmetric key sizes and quantum computers are
  misguided" ([age and post-quantum cryptography](https://age-encryption.org/pq-warning)).
- **Symmetric-key mode:** "GPG is not required, and no files are added to your repository". There is
  nothing for an attacker to harvest.
- **GPG mode** commits the repository key encrypted to OpenPGP keys. That's unacceptable unless those
  keys are post-quantum. RFC 9980 now standardizes post-quantum OpenPGP (§2.2), but GnuPG supports it
  only in the 2.5 development branch, behind `--allow-9980`.

**Signatures.** The commit signs the tree, and the tree names the ciphertext blobs. Swapping a blob
breaks the signature. Even with the git-crypt key, an attacker can't get a signed commit to point at
their ciphertext. Because the encryption is deterministic and authenticated, the Add-on decrypts
exactly the plaintext the user signed. **Integrity is unchanged.**

**How it fits the Add-on** (prototype, §5):

- Staging (item 4) works if the filter is set in `repository.git/config`. That's needed because the
  Add-on's git ignores the global and system config ([repository.ts:34-45](../../typehass/src/automation_deploy/git/repository.ts#L34-L45)).
- Discarded-edits detection (item 5) needs `--attr-source=<tip>` and filtered hashing (`hash-object
  --path=…`), and `cat-file --filters` instead of `git show` ([git(1)](https://github.com/git/git/blob/master/Documentation/git.adoc), `--attr-source`).
- The no-change skip (item 6) keeps working.
- Path rules (items 2 and 3), two writers and branch protection (item 7) are unaffected.
- The seed (item 8) must add `.gitattributes` and encrypt from the first commit.

**Key distribution.** The Add-on needs the symmetric key, a third secret. Either:

- **(a)** The user exports the key and pastes it, base64-encoded, into an Add-on option of type
  `password` ("Text, shown hidden", [Supervisor options guide](https://contributors.home-assistant.io/apps/guides/options/)).
  The Supervisor checks `password` values against Have I Been Pwned using only the first five hex
  characters of the SHA-1 hash, the k-anonymity range API ([pwned.py:11-28](https://github.com/home-assistant/supervisor/blob/fb11748229169ad6853fe73096294ddbb8249272/supervisor/utils/pwned.py#L11-L28)).
  For a random 96-byte key, that leaks nothing useful.
- **(b)** The Add-on generates the key when it seeds and shows it once to the user.

Either way the key lives in `/data`, which is covered by backup encryption (§1.3). It breaks the
ADR's habit that only public keys cross between the user and Home Assistant.

**Availability and maintenance.**

- nixpkgs has git-crypt 0.8.0 ([package.nix](https://github.com/NixOS/nixpkgs/blob/dbc73f323deef2c66d7d1d78ecbb5d9fcf3375f2/pkgs/by-name/gi/git-crypt/package.nix)).
  Debian trixie has 0.7.0.
- 0.8.0's only changes are "Remove OpenSSL 1.0 support, fix compilation with OpenSSL 3" and "Avoid
  use of problematic short GPG key IDs" ([NEWS.md](https://github.com/AGWA/git-crypt/blob/8c7a90ff38fc9daf41e5f6ccb3f105ee82782231/NEWS.md)).
  The two versions produce byte-identical ciphertext (§5).
- Releases: 0.8.0 on 2025-09-24, 0.7.0 on 2022-04-21. There are 130 open issues (GitHub API, read
  2026-12-19). It's slow but stable.

**User workflow.** The user installs git-crypt and runs `git-crypt unlock <keyfile>` once per clone.
After that, everything is transparent.

#### 2.1.2 The `.gitattributes` downgrade (reproduced)

The git host is the adversary, and it can **write**. The user's machine doesn't verify signatures on
pull: the guide says `git pull --rebase` ([DOCS.md:293](../../typehass/DOCS.md#L293)), and
`--verify-signatures` is "Only useful when merging" and only checks the tip ([merge-options](https://github.com/git/git/blob/master/Documentation/merge-options.adoc#L160-L170)).
Filters fail open: a missing filter "is not an error but makes the filter a no-op passthru"
([gitattributes](https://github.com/git/git/blob/master/Documentation/gitattributes.adoc)), and
`filter.<driver>.required` doesn't help when the attribute itself is gone.

**Reproduced with 0.8.0** (§5):

1. The "host" pushed an unsigned commit that empties `.gitattributes`.
2. The user ran `git pull --rebase`.
3. A file the user had committed *before* the pull stayed encrypted, because rebase replays the
   already-cleaned blob.
4. In the user's next commit, an edited `main.ts`, including its **old** content
   (`"lock.front_door"`), and a new `alarm.ts` (`"alarm_control_panel.home"`) reached the host **in
   plaintext**.
5. The Add-on would refuse the range because of the unsigned commit, but by then the data has
   leaked.

**Any filter-based scheme (git-crypt, git-agecrypt) needs a check on the user's machine before it
builds on incoming commits.** For example, TypeHass could ship a pull wrapper or `pre-push` hook
that runs the Add-on's allowed-signer and Add-on-commit checks, or that refuses a push containing
any blob, other than `.gitattributes`, without the `\0GITCRYPT\0` header.

### 2.2 git-remote-gcrypt (whole-repository encryption)

**How it works.** It's a remote helper for `gcrypt::` URLs. Packfiles are encrypted with fresh
random keys, and a manifest is signed and encrypted to the participants' GPG keys. The manifest holds
the branches, the packfile hashes and keys, and the repository ID ([README.rst:192-216](https://github.com/spwhitton/git-remote-gcrypt/blob/a5ff704d071f14b95b6b1fa0caa8cdbf0c6cdadb/README.rst#L192-L216)).
Recipient key IDs are hidden by default ([git-remote-gcrypt:447](https://github.com/spwhitton/git-remote-gcrypt/blob/a5ff704d071f14b95b6b1fa0caa8cdbf0c6cdadb/git-remote-gcrypt#L447)).

**What it hides, re-weighted.** It hides contents, which git-crypt also does, and metadata. **Hiding
metadata was its main advantage, and under the user's priority that advantage is mostly gone.** What
remains relevant is that it also hides the Home-Assistant-bearing channels in §2.1.1: user file
names, user commit messages, and the exact size and equality of `sdk/generated/mod.ts`, because
everything is packed together. Push timing, and so publish timing, stays visible.

**Signatures.** The inner git objects are unchanged, so the Add-on verifies ML-DSA commit signatures
as it does today. gcrypt's own manifest signature isn't post-quantum, but deploy safety doesn't rest
on it ([README.rst:56-65](https://github.com/spwhitton/git-remote-gcrypt/blob/a5ff704d071f14b95b6b1fa0caa8cdbf0c6cdadb/README.rst#L56-L65)).

**Why it doesn't fit a git host:**

- The backend branch "will be overwritten!" ([README.rst:126-133](https://github.com/spwhitton/git-remote-gcrypt/blob/a5ff704d071f14b95b6b1fa0caa8cdbf0c6cdadb/README.rst#L126-L133)).
  The code builds a parentless commit ([git-remote-gcrypt:174](https://github.com/spwhitton/git-remote-gcrypt/blob/a5ff704d071f14b95b6b1fa0caa8cdbf0c6cdadb/git-remote-gcrypt#L174),
  [:198](https://github.com/spwhitton/git-remote-gcrypt/blob/a5ff704d071f14b95b6b1fa0caa8cdbf0c6cdadb/git-remote-gcrypt#L198))
  and runs `git push --quiet -f` ([:277](https://github.com/spwhitton/git-remote-gcrypt/blob/a5ff704d071f14b95b6b1fa0caa8cdbf0c6cdadb/git-remote-gcrypt#L277)).
  So "Block force pushes" can't be on.
- "every git push effectively has a `--force`" ([README.rst:100-108](https://github.com/spwhitton/git-remote-gcrypt/blob/a5ff704d071f14b95b6b1fa0caa8cdbf0c6cdadb/README.rst#L100-L108)).
  With two writers, the user and the Add-on can silently drop each other's commits.
- With a git URL, each push uploads the whole history. The README calls these backends "likely
  suitable only for unusual cases, such as small credential stores" ([README.rst:160-173](https://github.com/spwhitton/git-remote-gcrypt/blob/a5ff704d071f14b95b6b1fa0caa8cdbf0c6cdadb/README.rst#L160-L173)).
- It needs GnuPG and a GPG key for the Add-on.

**Post-quantum status.**

- Packfiles are symmetric (`gpg -c`, [git-remote-gcrypt:339](https://github.com/spwhitton/git-remote-gcrypt/blob/a5ff704d071f14b95b6b1fa0caa8cdbf0c6cdadb/git-remote-gcrypt#L339)).
- The manifest depends on the participants' OpenPGP keys.
  - **RFC 9980, "Post-Quantum Cryptography in OpenPGP"**, is an IETF Standards Track RFC from June
    2026 that extends RFC 9580. It requires conformant implementations to support ML-KEM-768+X25519
    encryption and ML-DSA-65+Ed25519 signatures ([RFC 9980](https://www.rfc-editor.org/rfc/rfc9980),
    §2.1, Tables 1-2). Its composite ML-DSA schemes "MUST be used only with v6 keys" (§5.3.2).
  - GnuPG takes a different path. Its default post-quantum algorithm is the "LibrePGP Kyber"
    variant. RFC 9980 data structures are processed only with `--allow-9980`, which GnuPG says it
    recommends "only … if external policy requirements demand" it (2.5.23). In 9980 mode, `gpg`
    supports ML-KEM *encryption*. ML-DSA signing is listed only for `gpgsm` (2.5.25) ([NEWS](https://github.com/gpg/gnupg/blob/e23132aa353834c3147c2db177d05dfa6f833b40/NEWS)).
  - nixpkgs ships `gnupg` 2.4.9 by default, and 2.5.24 only as `gnupg_25_experimental`
    ([package.nix](https://github.com/NixOS/nixpkgs/blob/dbc73f323deef2c66d7d1d78ecbb5d9fcf3375f2/pkgs/by-name/gn/gnupg_25_experimental/package.nix)).

**Maintenance.** The last tag is `debian/1.5-1`, with commits on 2024-12-29 and 2026-08-15.

**Verdict.** It's not viable on a git host. With a server the user controls, a plain self-hosted git
server (§2.6) is simpler.

### 2.3 age: post-quantum recipients

**The primitive.**

- age v1.3.0 added hybrid ML-KEM-768 + X25519 recipients (`age1pq1…`) ([release v1.3.0](https://github.com/FiloSottile/age/releases/tag/v1.3.0)).
- v1.4.0 makes them the default ([release v1.4.0](https://github.com/FiloSottile/age/releases/tag/v1.4.0)).
- The project's warning page agrees with the release notes, and adds more ([age and post-quantum cryptography](https://age-encryption.org/pq-warning)):
  - It says "you need to re-encrypt files that were encrypted with legacy non-PQ keys".
  - It says "If a file encrypted with legacy non-PQ keys is public or anyway recorded by an
    attacker, you should assume its contents could become compromised in the future regardless of
    whether it is re-encrypted now". For TypeHass, that is the same argument as "encrypt from the
    seed".
  - It says "Future versions of age and rage will block encrypting with legacy non-PQ keys".
  - It lists `ssh-ed25519` and `ssh-rsa` as not post-quantum, and says: "Encrypting to SSH keys is
    over".
  - It says age v1.4.0 warns when encrypting with "plugins that don't actively assert post-quantum
    security".
- The spec says not to mix post-quantum recipients with classical ones ([C2SP age spec](https://github.com/C2SP/C2SP/blob/036496465e60816d209d67dbf550e5f3d7c79d81/age.md)).
- The payload is **randomized** (a fresh 16-byte nonce for every file) and authenticated.
- rage 0.13.0 and typage v0.3.0 (TypeScript, which runs on Deno) support post-quantum recipients
  ([rage](https://github.com/str4d/rage/releases/tag/v0.13.0), [typage](https://github.com/FiloSottile/typage/releases/tag/v0.3.0)).

**The key model** is better than git-crypt's. The Add-on could have its own `age1pq1…` identity and
show its public recipient, like the transport key ([keys.ts:41-48](../../typehass/src/automation_deploy/git/keys.ts#L41-L48)).
No secret would cross between the user and Home Assistant.

**git-agecrypt with post-quantum recipients, tested.**

- git-agecrypt 0.6.0 links the Rust `age` crate at 0.10.1 ([Cargo.lock](https://github.com/vlaci/git-agecrypt/blob/097ea74601e16d0cfddd5812e663ca3e54343e5b/Cargo.lock)),
  which has no native post-quantum support. But it hands unknown recipients to plugins, and
  `age-plugin-pq` "can be placed in $PATH to add support to any version and implementation of age
  that supports plugins" ([plugin-pq.go](https://github.com/FiloSottile/age/blob/27282b6f4feedd127d810e21e119d1ca61fcbadb/extra/age-plugin-pq/plugin-pq.go)).
- **The test worked** (§5). The committed blob's only real recipient stanza was `mlkem768x25519`,
  and `age-inspect` reported "This file uses post-quantum encryption". age 1.4.0 decrypted it with
  the native post-quantum identity. A fresh clone decrypted it through the plugin identity, and
  re-adding an unchanged file didn't change the blob.

**Caveats.**

- The randomized encryption is only stable because of git-agecrypt's local cache in
  `.git/git-agecrypt/` ([README](https://github.com/vlaci/git-agecrypt/blob/097ea74601e16d0cfddd5812e663ca3e54343e5b/README.md),
  "Behind the scenes"). On the Add-on, that cache would have to persist in `/data`. Otherwise every
  publish would re-encrypt `sdk/` and break the no-change skip (item 6), and discarded-edits hashing
  (item 5) would need a plaintext comparison.
- Each file carries about a 1.7 KB post-quantum header (`age-inspect`: 1698 bytes for one recipient,
  §5).
- Two binaries are needed on both machines: a Rust filter and the Go plugin.
- The author writes "you probably shouldn't" use it and that it "hasn't been audited" ([README](https://github.com/vlaci/git-agecrypt/blob/097ea74601e16d0cfddd5812e663ca3e54343e5b/README.md)).
- The downgrade in §2.1.2 applies here too.
- On the plus side, age hides equality: an identical entity set produces a fresh ciphertext unless
  the cache reuses it. Size still leaks.

**SOPS** supports `age1pq1` (v3.13.3, [age/keysource.go](https://github.com/getsops/sops/blob/v3.13.3/age/keysource.go)),
but it handles TypeScript only as BINARY blobs ([README](https://github.com/getsops/sops/blob/main/README.rst)).
That's a poor fit.

**Verdict.** It's now a credible runner-up. The primitive works with post-quantum keys today, but
the git integration is a hobby tool that TypeHass would depend on, on two machines.

### 2.4 transcrypt and git-secret (rejected)

- **transcrypt** uses unauthenticated `aes-256-cbc` with an `-md MD5` password-derived key, and
  falls back to `cat` when decryption fails ([README](https://github.com/elasticdog/transcrypt/blob/1b59c8e505c0f0eb396dce4d36274a12a446e2d6/README.md),
  [transcrypt](https://github.com/elasticdog/transcrypt/blob/1b59c8e505c0f0eb396dce4d36274a12a446e2d6/transcrypt)).
- **git-secret** uses GnuPG with explicit `hide` and `reveal` steps, and its last release was in
  2022 ([README](https://github.com/sobolevn/git-secret/blob/e6d288551a5cff3845a9293c48e94353e561a3f1/README.md)).

### 2.5 Encrypting only the published types, or not publishing them

- **age-encrypt only `sdk/generated/mod.ts` to the user's `age1pq1` recipient.** The Add-on never
  reads back the repository's `sdk/` ([staging.ts:18](../../typehass/src/automation_deploy/project/staging.ts#L18)),
  so it needs only the user's public key: no new secret, and no change to verification.
  - It needs a decrypt step on the user's side.
  - It needs a plaintext comparison instead of the tree comparison (item 6).
  - It adds a dependency to a "zero-dependency" daemon ([config.yaml:5](../../typehass/config.yaml#L5)).
  - **Under the content priority, it protects only one of the two things that matter.** The
    Automation project, with its entity IDs and household logic, stays in plaintext. So does the
    `.gitattributes`-free history.
- **Don't publish the types at all.** The editor would fetch them from Home Assistant instead, which
  ADR 0002 already rejected as "a second place" ([ADR 0002](../adr/0002-deploys-pulled-from-signed-automation-repository.md),
  "Two credentials"). It leaves the project in plaintext.

### 2.6 Self-hosting the Automation repository

A git server the user controls, with deploy keys and branch protection (the guide already names
Gitea: [DOCS.md:26-27](../../typehass/DOCS.md#L26-L27)), removes the third party entirely. That
covers contents and every channel in §2.1.1. It needs no code change, and it can be documented for
users who don't want to depend on encryption.

## 3. Comparison, ranked by protection of Home Assistant data

| Rank | Option | Automation project contents | Generated types and SDK contents | Home Assistant data left in plaintext (§2.1.1) | Post-quantum at rest | Signatures still decide deploys | Works on GitHub with branch protection | Fits the Add-on's git logic | New secret on the Add-on | Metadata hidden (secondary) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Self-hosted git | Not stored with a third party | Not stored with a third party | None | n/a | Yes | n/a | Yes | No | Yes |
| 2 | **git-crypt, symmetric key** | Encrypted | Encrypted | User file names and messages; generated-file size, equality, timing | Yes (AES-256) | Yes | Yes | Yes (verified on 0.8.0) | Yes | No |
| 3 | git-agecrypt + `age-plugin-pq` | Encrypted | Encrypted | User file names and messages; generated-file size, timing | Yes (`mlkem768x25519`, tested) | Yes | Yes | Needs a persistent cache on the Add-on | Yes (age identity) | No |
| 4 | git-remote-gcrypt | Encrypted | Encrypted | Timing only | Only with GnuPG 2.5 / RFC 9980 keys | Yes | **No** | **No** (two writers) | Yes (GPG key) | Yes |
| 5 | age, published types only | **Plaintext** | Encrypted | The whole project | Yes | Yes | Yes | Needs plaintext comparison | **No** | No |
| 6 | git-crypt, GPG mode | Encrypted | Encrypted | As rank 2 | **No** with GnuPG 2.4 | Yes | Yes | Yes | Yes | No |
| 7 | SOPS | Encrypted, but unusable for code | Encrypted | — | Yes | Yes | Yes | **No** | Yes | No |

Self-hosting is ranked first on protection, but it's an infrastructure choice, not something
TypeHass ships. Among the options TypeHass can ship, git-crypt in symmetric mode protects both
content priorities, fits the code, and adds no public-key cryptography.

## 4. Recommendation

The recommendation is unchanged. The content priority sharpens what comes with it.

1. **Decide now whether encryption joins v0.2.0.** Seeding pushes the whole current
   `/config/typehass` ([seed.ts:16-26](../../typehass/src/automation_deploy/seed.ts#L16-L26)).
   Anything that reaches a host in plaintext stays there, and age's guidance says to assume recorded
   plaintext or classical ciphertext is compromised "regardless of whether it is re-encrypted now"
   ([pq-warning](https://age-encryption.org/pq-warning)). Since backups are encrypted by default
   (§1.3), the repository is the main gap.
2. **If yes, use git-crypt in symmetric mode** with `* filter=git-crypt diff=git-crypt` and
   `.gitattributes !filter !diff`, configured before the seed. In detail:
   - Make the key a required `password` option. Set the filter in `repository.git/config`. Use
     `--attr-source` for hashing and `cat-file --filters` to read `deno.json`.
   - The Add-on refuses any tip that has a blob, other than `.gitattributes`, without the git-crypt
     header, and any symlink.
   - **Keep Home Assistant data out of plaintext channels:**
     - Add-on commit messages stay fixed strings.
     - The generated file is padded to size buckets.
     - Consider batching publishes, which trades type freshness against timing.
     - DOCS.md tells users to keep device names out of file names and commit messages, and to rename
       files before the seed.
   - Ship a verify-before-build check for the user's machine (§2.1.2).
   - Never offer GPG mode.
3. **Document self-hosting** as the option with no plaintext channels at all.
4. **Keep age as the planned successor.** It now works with post-quantum keys through
   git-agecrypt and `age-plugin-pq`, and its key model avoids the shared secret. Revisit it when a
   maintained git integration exists, or when TypeHass is ready to own one.
5. **The fallback (age for the types only) is now clearly a half-measure.** It covers the generated
   types but not the Automation project. Use it only if v0.2.0 can't take git-crypt, and say plainly
   in DOCS.md that the project stays readable to the host.

## 5. Prototypes

All of these ran in temporary directories and were deleted afterwards. Nothing is committed. Tools:
git 2.47.3; git-crypt 0.8.0 built from the [0.8.0 tag](https://github.com/AGWA/git-crypt/archive/refs/tags/0.8.0.tar.gz),
and 0.7.0 from Debian; age v1.4.0 [release binaries](https://github.com/FiloSottile/age/releases/tag/v1.4.0),
which include `age-plugin-pq`; git-agecrypt 0.6.0 built with `cargo build --locked` from the
[v0.6.0 tag](https://github.com/vlaci/git-agecrypt/archive/refs/tags/v0.6.0.tar.gz).

**git-crypt in the Add-on's git layout (0.8.0; the results match the earlier 0.7.0 run).**

1. A user repository (`git-crypt init`, `export-key`, `.gitattributes` as in §4, `main.ts` holding
   `"lock.front_door"`) was pushed to a bare "host". There, the blob starts with `\0GITCRYPT\0`.
   `git ls-tree` on the host lists `.gitattributes`, `deno.json` and `main.ts` in clear.
2. The Add-on side was a bare repository run with `GIT_CONFIG_GLOBAL=/dev/null` and
   `GIT_CONFIG_NOSYSTEM=1`, like [repository.ts:34-45](../../typehass/src/automation_deploy/git/repository.ts#L34-L45),
   with the filter (`--key-file`, `required=true`) in its own config.
3. `git --work-tree=<stage> checkout -f <tip> -- .`, as in [repository.ts:136-146](../../typehass/src/automation_deploy/git/repository.ts#L136-L146),
   wrote plaintext.
4. `hash-object --path=main.ts` matched the committed blob only with `--attr-source=<tip>`.
5. `git show <tip>:deno.json` returned ciphertext. `git --attr-source=<tip> cat-file --filters`
   returned plaintext.
6. A staged `sdk/generated/mod.ts` was stored encrypted. Repeating the `add` gave an identical tree
   ID.
7. **Across versions:** 0.7.0 and 0.8.0 produced byte-identical ciphertext for the same input and
   key, and 0.7.0 decrypted 0.8.0's output.
8. **Behaviour checks on 0.8.0:**
   - A flipped ciphertext byte made decryption exit with status 1 and the message "encrypted file has
     been tampered with!".
   - An unencrypted blob was passed through, with a warning and exit status 0.
9. **Downgrade:** reproduced as described in §2.1.2.

**git-agecrypt with `age-plugin-pq`.**

1. `age-keygen` (v1.4.0) generated a post-quantum identity, with a recipient of 1,959 characters.
   `age-plugin-pq -identity` converted the identity to an `AGE-PLUGIN-PQ-1…` plugin identity.
2. `git-agecrypt config add -r <age1pq1…> -p main.ts` and `config add -i <plugin identity>` set up
   the repository. It refuses `-p` for a file that doesn't exist yet.
3. The committed blob is an age file. `age-inspect` listed the recipient types `mlkem768x25519` and
   a random "grease" stanza that the Rust implementation adds, said "This file uses post-quantum
   encryption", and reported a 1698-byte header.
4. `age -d` with the native `AGE-SECRET-KEY-PQ-1…` identity decrypted it. A fresh clone with
   `git-agecrypt init` and the plugin identity checked out plaintext.
5. Re-adding an unchanged file left `git status` clean, thanks to the cache.

## 6. Open questions for the grilling

1. With backups encrypted by default, the git host holds the only routinely unencrypted copy of the
   Home Assistant data off the box. Is that enough to make encryption mandatory in v0.2.0, like
   post-quantum signers?
2. Is a shared symmetric key acceptable, given that it breaks "only public keys cross"? Or is the
   age key model worth waiting for, or building on git-agecrypt and `age-plugin-pq`?
3. Who generates the key: the user, pasted into a `password` option, or the Add-on at seed time?
   How does rotation work, given that git-crypt has none?
4. Should the Add-on pad `sdk/generated/mod.ts`, and to what bucket size? Should publishes be
   batched, and how fresh do types need to be in the editor?
5. Should the Add-on actively warn about device or entity names in file paths, or is documentation
   enough? What about existing 0.1 projects whose file names would be seeded?
6. How does the user's machine verify incoming commits before building on them: a shipped hook, a
   `deno task`, or documentation?
7. Should this be its own spec and ADR 0003, superseding ADR 0002's "The repository must be
   private" consequence? Should DOCS.md's backup risk say that backups are encrypted by default?
8. Glossary: the new key needs a name, for example *Repository key*, next to the **Add-on signing
   key** and **Add-on transport key**.

## 7. What I could not verify

- **The git host's own access logs and data retention**, such as what GitHub keeps about deploy-key
  fetches, weren't researched.
- **Whether nixpkgs' `age` 1.4.0 package installs `age-plugin-pq`.** age's single `go.mod` covers
  `extra/age-plugin-pq`, and the package sets no `subPackages` ([package.nix](https://github.com/NixOS/nixpkgs/blob/dbc73f323deef2c66d7d1d78ecbb5d9fcf3375f2/pkgs/by-name/ag/age/package.nix)),
  so the plugin is probably built, but I didn't build it with Nix.
- **The prototypes ran on x86_64 Debian, not the Add-on's Nix image or aarch64.**
- **Gaps from the first version of this note, now closed:**
  - RFC 9980: fetched; corrected and expanded in §2.2.
  - The age warning page: read; it agrees with the release notes, and its additions are in §2.3.
  - Home Assistant backup contents: read; the backup-leak claim is corrected in §1.3.
  - git-crypt 0.8.0: tested; identical behaviour (§5).
  - git-agecrypt with the post-quantum plugin: tested; works (§5).
  - The Supervisor's Have I Been Pwned check: it sends only a 5-character SHA-1 prefix (§2.1).

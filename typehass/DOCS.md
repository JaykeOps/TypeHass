# TypeHass

TypeHass runs your Home Assistant automations, written in TypeScript, in a Deno
daemon. You write the **Automation project** on your own machine and push it to
a private git repository, the **Automation repository**, encrypted with
git-crypt under a key only you and the Add-on hold. The Add-on polls that
repository, checks that every new commit is signed by one of your post-quantum
SSH keys, type-checks it, and only then deploys it to `/config/typehass` and
restarts. In the other direction, the Add-on commits the **SDK** and the entity
and service types generated from your instance into the repository, so
`git pull` gives your editor full types.

The Automation repository is required. Until you configure one, the Add-on runs
no automations. Files you edit on Home Assistant are overwritten by the next
deploy.

- [Set up the Automation repository](#set-up-the-automation-repository)
- [Migrating from TypeHass 0.1](#migrating-from-typehass-01)
- [Writing automations](#writing-automations)
- [Deploying](#deploying)
- [The deploy sensor](#the-deploy-sensor)
- [What the git host can still see](#what-the-git-host-can-still-see)
- [What the Clone guard doesn't cover](#what-the-clone-guard-doesnt-cover)
- [Moving to a new key and repository](#moving-to-a-new-key-and-repository)
- [Options](#options)
- [Remaining risks](#remaining-risks)

## Set up the Automation repository

The steps use GitHub. GitLab, Gitea and Bitbucket work the same way: they all
have per-repository deploy keys and branch protection.

### 1. Start the Add-on and copy its deploy key

Install and start the Add-on. On its first start it generates two SSH keys in
its private data directory, each with its own job:

- The **transport key** (`ssh-ed25519 AAAA... typehass`) only logs in to the git
  host, to fetch and push. It signs nothing. This is the key you add to the
  repository as its deploy key in step 3. It is Ed25519 because git hosts don't
  accept post-quantum keys for logging in yet.
- The **signing key** (`ssh-mldsa44-ed25519 AAAA... typehass`) only signs the
  Add-on's own commits: the seed and the SDK publishes. You don't add it to the
  git host or to your options, only to the Clone guard in step 9.

Because no repository is configured yet, the Add-on runs no automations, sets
the deploy sensor to `not_configured` and raises a notification titled
**TypeHass automation deploy** that shows the transport key and the
`ssh-keygen -t mldsa44-ed25519` command that creates your post-quantum signing
key (step 4), and the `git-crypt keygen` command that creates the Repository
encryption key (step 5). The Add-on also logs both public keys on every start:
the transport key on the line that starts `Add-on transport key`, and the
signing key on the line that starts `Add-on signing key`.

The private keys never leave the Add-on. Neither key can ever approve a deploy,
even if you list it as an allowed signer.

### 2. Create an empty, private repository

Create a new repository, for example `typehass-automations`, and make it
**private**. Its contents are encrypted (step 5), but its file names, commit
messages, file sizes and the timing of its commits are not (see
[What the git host can still see](#what-the-git-host-can-still-see), which also
covers hosting it yourself).

Leave it **empty**: don't add a README, a licence or a `.gitignore`. When the
repository has no branches at all and the Add-on has never deployed anything
from it, it creates the configured branch with a first commit of what is in
`/config/typehass` (the seed), and treats that commit as already deployed. It
seeds a repository only once: if the repository has other branches but not the
configured one, or the branch disappears after a deploy, the deploy sensor shows
`fetch_failed` with the missing branch in its detail, and nothing is seeded. If
GitHub creates a first commit for you, that commit is signed by GitHub, not by
you, and the Add-on refuses to deploy it (`unsigned_commit`).

### 3. Add the Add-on's transport key as a deploy key with write access

In the repository go to **Settings → Deploy keys → Add deploy key**, paste the
transport key from step 1 (the `ssh-ed25519` one), and tick **Allow write
access**. A deploy key works for this one repository only, so the credential
stored on Home Assistant can't reach your other repositories.

Write access is required: the Add-on pushes the seed commit and later the SDK
and generated types. With a read-only key the seed push is refused, and the
deploy sensor shows `fetch_failed` with the `git push` error in its detail.

### 4. Set up post-quantum commit signing on your machine

Only commits signed by a key you list in the Add-on's options are deployed, and
only post-quantum keys can be listed: composite ML-DSA + Ed25519 keys, of type
`ssh-mldsa44-ed25519`. A signature by such a key can't be forged unless both
ML-DSA and Ed25519 are broken, so a break of RSA or elliptic curves can't get
code deployed in your house. RSA, ECDSA and Ed25519 keys are refused, and so are
hardware-backed FIDO keys (`sk-ssh-ed25519@openssh.com`,
`sk-ecdsa-sha2-nistp256@openssh.com`): no security key does ML-DSA yet. There is
no option to allow them.

Keep the key's private half only on your machine, never on Home Assistant.

You need OpenSSH 10.4 or newer to create the key and to sign with it, and Git
2.34 or newer. Check with `ssh -V`. Two ways to get it:

- The TypeHass repository's dev shell has it. With
  [Nix](https://nixos.org/download/) installed, run `nix develop` in a clone of
  the TypeHass repository, or `nix develop github:JaykeOps/TypeHass` from
  anywhere, and run the commands below in that shell. Git uses the `ssh-keygen`
  on your `PATH` to sign, so commit from that shell too, or put its OpenSSH
  first on your `PATH`.
- Your OS's package manager, if it ships OpenSSH 10.4 or newer. With an older
  one, creating the key fails with `unknown key type mldsa44-ed25519`.

Create the key:

```sh
ssh-keygen -t mldsa44-ed25519 -C "typehass signing" -f ~/.ssh/typehass_signing
```

Its public key, in `~/.ssh/typehass_signing.pub`, starts with
`ssh-mldsa44-ed25519` and is one line of about 1,900 characters. Each signature
adds about 5 KB to a commit.

Tell Git to sign every commit in the repository with it. You configure this in
the clone in step 8, or globally with `--global`:

```sh
git config gpg.format ssh
git config user.signingkey ~/.ssh/typehass_signing.pub
git config commit.gpgsign true
```

To let `git log --show-signature` check signatures locally too, list the same
key in an allowed-signers file (optional; the Add-on does its own checking):

```sh
echo "you@example.com $(cat ~/.ssh/typehass_signing.pub)" >> ~/.ssh/allowed_signers
git config gpg.ssh.allowedSignersFile ~/.ssh/allowed_signers
```

### 5. Create the Repository encryption key

Everything in the Automation repository except `.gitattributes` is encrypted
with [git-crypt](https://github.com/AGWA/git-crypt) in symmetric mode, under a
**Repository encryption key** that you create. The git host, and anyone who gets
a copy of the repository, sees only ciphertext for your Automation project and
the generated types. The key is AES-256 and is never wrapped with public-key
cryptography, so it holds up against quantum computers. Encryption is
mandatory: without a key the Add-on seeds nothing and runs no automations.

Install git-crypt 0.7 or newer on your machine (`apt install git-crypt`,
`brew install git-crypt`, or the TypeHass dev shell from step 4), then create
the key:

```sh
git-crypt keygen ~/typehass-repository.key
```

Keep `~/typehass-repository.key` safe, for example in your password manager. You
need it to unlock every clone, and anyone who has it and a copy of the
repository can read all of it. Never commit it.

Export it base64-encoded, to paste into the Add-on's options in step 6:

```sh
base64 < ~/typehass-repository.key | tr -d '\n'
```

There is no way to change the key of an existing repository. A new key means a
new, empty Automation repository, which the Add-on seeds from what is deployed.

### 6. Configure the Add-on

On the Add-on's **Configuration** tab, set:

- `repository_url`: the repository's SSH URL, for example
  `git@github.com:you/typehass-automations.git`. HTTPS URLs are not supported.
- `repository_branch`: the branch to deploy from, `main` by default.
- `allowed_signers`: one entry per key that may approve a deploy. Paste the
  whole public key line, for example the contents of
  `~/.ssh/typehass_signing.pub`, which starts with `ssh-mldsa44-ed25519`. The
  Add-on deploys nothing until at least one is listed. Don't list the Add-on's
  own keys. The signing key is ignored there, so it never approves a deploy;
  the transport key is an Ed25519 key, so listing it is reported as a
  non-post-quantum key (below).
- `repository_encryption_key`: the base64 output from step 5. It is shown
  hidden. The Add-on keeps the key in its private data and uses it to encrypt
  everything it commits and to decrypt what it deploys.

If `repository_encryption_key` is empty or isn't a git-crypt key, the Add-on
seeds nothing and runs no automations. The deploy sensor shows `not_configured`
with the detail `No Repository encryption key is set.` or
`The Repository encryption key is not a git-crypt key.`, and the notification
shows the commands from step 5.

Before you save, check the file names in `/config/typehass`. The seed (step 7)
is pushed as soon as the Add-on restarts, and file names, unlike file contents,
stay readable to the git host in the repository's history for good. Rename any
file or directory whose name gives away a device, a room or a person, and update
the imports that refer to it (see
[What the git host can still see](#what-the-git-host-can-still-see)).

Save and restart the Add-on. On the first connection it trusts and remembers the
git host's SSH host key.

Only `ssh-mldsa44-ed25519` keys are accepted. Home Assistant refuses to save the
options if an `allowed_signers` entry is any other kind of key. If one is listed
anyway, for example in options saved before an update, the Add-on checks again
when it starts: it runs no automations, sets the deploy sensor to
`not_configured` with the detail
`Allowed signers must be post-quantum; these are not: <keys>`, logs an error
that names the keys, and raises a notification that lists them and shows how to
create a post-quantum key:

```sh
ssh-keygen -t mldsa44-ed25519 -C "typehass signing" -f ~/.ssh/typehass_signing
```

Replace every key it names with a post-quantum key (step 4), sign your commits
with it, and restart the Add-on. A single non-post-quantum key is enough to stop
deploys, even when a post-quantum key is listed next to it.

GitHub and GitLab may not show commits signed with a post-quantum key as
_Verified_, because they may not support ML-DSA signatures yet. That doesn't
matter: the Add-on checks every signature itself, and the git host's badge never
decides what is deployed.

### 7. Let the Add-on seed the repository

As soon as it starts, the Add-on commits the current contents of
`/config/typehass` to the empty branch as
`chore(typehass): seed the Automation repository from Home Assistant`, signed
with its signing key and authored by
`TypeHass <typehass@users.noreply.invalid>`. The seed holds `sdk/`, `deno.json`,
`tsconfig.json` and, if you already had one, your Automation project, all
encrypted, plus a plaintext `.gitattributes` that switches encryption on:

```text
* filter=git-crypt diff=git-crypt
.gitattributes !filter !diff
```

Don't change `.gitattributes`. The Add-on keeps the same rules in its own copy
of the repository and encrypts everything it commits whatever the repository's
`.gitattributes` says. On Home Assistant, `/config/typehass` holds the
decrypted files and no `.gitattributes`. The deploy
sensor shows `ok` with the seed commit as `deployed_commit`. Nothing is
restarted, because the seed is what is already running.

The Add-on refuses to push a seed that would hold a symbolic link, a nested
`.gitattributes` or anything else that isn't a regular file. The deploy sensor
then shows `unencrypted_commit` with the path in its detail, and nothing reaches
the git host.

Only the files that Git would commit are seeded: anything that a `.gitignore` in
`/config/typehass` excludes is left out of the seed, and the next deploy deletes
it from `/config/typehass` (see
[Migrating from TypeHass 0.1](#migrating-from-typehass-01)).

On a fresh install there is no `main.ts` yet, so the sensor goes to
`load_failed` once the Add-on has started. That clears with your first deploy.

### 8. Clone, unlock and protect the branch

```sh
git clone git@github.com:you/typehass-automations.git
cd typehass-automations
git-crypt unlock ~/typehass-repository.key
```

Until you unlock it, the clone holds ciphertext. `git-crypt unlock` decrypts the
files in place and sets the clone up to encrypt what you commit. Unlock every
clone, on every machine, with the same key file.

Run the `git config` commands from step 4 here if you didn't use `--global`.

Then protect the branch. In **Settings → Rules → Rulesets → New branch
ruleset**, target the branch from `repository_branch` (or the default branch),
set enforcement to **Active**, and enable:

- **Restrict deletions**
- **Block force pushes**

This keeps the history intact if the Add-on's credential leaks, because the key
that can push can't rewrite or delete what is already there. Don't add anyone,
including deploy keys, to the bypass list.

Don't enable **Require a pull request before merging**: the Add-on pushes its
SDK commits straight to the branch.

Don't enable **Require signed commits** either. GitHub accepts a commit under
that rule only if it shows as _Verified_, and as step 6 says, it may not verify
post-quantum signatures at all, yours included. Even where it does, it verifies
a signature only when the key is registered as a signing key on a GitHub account
whose verified email is the commit's committer email. The Add-on commits as
`typehass@users.noreply.invalid`, so GitHub won't verify its commits, and the
rule would reject the seed and every SDK commit. You don't need the rule: the
Add-on checks every signature itself, against your `allowed_signers`, and
GitHub's verification never decides what is deployed.

### 9. Install the Clone guard

The git host can serve a commit that switches encryption off, so that your next
commit would go up in plaintext, or slip commits nobody signed under yours. The
Clone guard stops both. Run this script once in every clone, from the clone's
directory after unlocking it. Copy it from this guide, never from the
repository. It needs only git, git-crypt and the OpenSSH from step 4.

The script keeps the encryption rules in the clone's own `.git/info/attributes`,
which beat any `.gitattributes` the host serves, makes `git add` fail rather
than store a file unencrypted, and installs a pre-push hook. The hook refuses a
push, naming the commit and the file, if any outgoing commit changes
`.gitattributes`, holds a symbolic link, a nested `.gitattributes` or a file
that isn't encrypted, or adds a file that doesn't decrypt with your key. Before
it trusts git-crypt to tell an encrypted file from a plaintext one, it checks
that git-crypt runs and tells them apart; if not, it refuses every push.

It also installs a reference-transaction hook, which checks every commit before
`git fetch` or `git pull` moves `origin/main`. Each new commit must be signed by
one of your Allowed signers, or be a single-parent commit signed by the Add-on
signing key that changes only `sdk/` and `tsconfig.json`. The seed, the first
commit, may be signed by the Add-on signing key. Otherwise the fetch fails,
naming the commit and the reason, and `origin/main` stays where it was. When
the script runs, it checks the clone's whole history the same way.

Before running the script, set the keys it trusts: the same keys as
`allowed_signers` in step 6, one per line, and the Add-on signing key, from the
Add-on log line that starts `Add-on signing key`, which the Add-on logs on
every start:

```sh
export TYPEHASS_ALLOWED_SIGNERS="$(cat ~/.ssh/typehass_signing.pub)"
export TYPEHASS_ADDON_SIGNING_KEY='ssh-mldsa44-ed25519 AAAA... typehass'
```

<!-- clone-guard-setup-script -->

```sh
set -eu
: "${TYPEHASS_ALLOWED_SIGNERS:?Set it to your Allowed signers, one public key per line}"
: "${TYPEHASS_ADDON_SIGNING_KEY:?Set it to the Add-on signing key from the Add-on log}"
install_hook() {
  hook=$(git rev-parse --git-path "hooks/$1")
  mkdir -p "${hook%/*}"
  while IFS= read -r line; do printf '%s\n' "$line"; done >"$hook"
  chmod +x "$hook"
}

attributes=$(git rev-parse --git-path info/attributes)
mkdir -p "${attributes%/*}"
printf '%s\n' '* filter=git-crypt diff=git-crypt' '.gitattributes !filter !diff' >"$attributes"
git config filter.git-crypt.required true

guard=$(git rev-parse --git-path clone-guard)
mkdir -p "$guard"
printf '%s\n' "$TYPEHASS_ALLOWED_SIGNERS" | while read -r key; do
  [ -z "$key" ] || printf 'allowed %s\n' "$key"
done >"$guard/allowed_signers"
printf 'typehass %s\n' "$TYPEHASS_ADDON_SIGNING_KEY" >"$guard/addon_signers"
[ -f "$guard/probe.key" ] || git-crypt keygen "$guard/probe.key" >/dev/null
[ -f "$guard/other.key" ] || git-crypt keygen "$guard/other.key" >/dev/null
printf '%s\n' 'Clone guard plaintext probe' |
  git-crypt clean --key-file="$guard/other.key" >"$guard/probe.ciphertext"

install_hook pre-push <<'HOOK'
#!/bin/sh
set -eu
refuse() {
  echo "Clone guard: refusing to push $1: $2" >&2
  exit 1
}
rules=$(git hash-object --no-filters "$(git rev-parse --git-path info/attributes)")
probe=$(git rev-parse --git-path clone-guard/probe.key)
sample=$(git rev-parse --git-path clone-guard/probe.ciphertext)
plaintext='Clone guard plaintext probe'
[ "$(printf '%s\n' "$plaintext" | git-crypt smudge --key-file="$probe" 2>/dev/null)" = "$plaintext" ] &&
  ! git-crypt smudge --key-file="$probe" <"$sample" >/dev/null 2>&1 || {
  echo "Clone guard: refusing to push: git-crypt can't tell plaintext from ciphertext here." \
    "Check that git-crypt runs, then run the setup script again." >&2
  exit 1
}
while read -r local_ref local_sha remote_ref remote_sha; do
  case $local_sha in *[!0]*) ;; *) continue ;; esac
  known=$(git rev-parse -q --verify "$remote_sha^{commit}" || true)
  new=" $(echo $(git rev-list --objects --no-object-names "$local_sha" --not --remotes="$1" $known)) "
  for commit in $(git rev-list "$local_sha" --not --remotes="$1" $known); do
    [ "$(git rev-parse -q --verify "$commit:.gitattributes" || true)" = "$rules" ] ||
      refuse "$commit" ".gitattributes isn't the encryption rules"
    git ls-tree -r --full-tree "$commit" | while read -r mode type blob path; do
      case $path in
        .gitattributes) continue ;;
        */.gitattributes) refuse "$commit" "$path is a nested attributes file" ;;
      esac
      case $mode in
        100644 | 100755) ;;
        *) refuse "$commit" "$path isn't a regular file" ;;
      esac
      ! git cat-file blob "$blob" | git-crypt smudge --key-file="$probe" >/dev/null 2>&1 ||
        refuse "$commit" "$path isn't encrypted"
      case $new in *" $blob "*)
        git cat-file blob "$blob" | git-crypt smudge >/dev/null 2>&1 ||
          refuse "$commit" "$path doesn't decrypt with this clone's key"
      esac
    done || exit 1
  done
done
HOOK

install_hook reference-transaction <<'HOOK'
#!/bin/sh
set -eu
case $1 in prepared | committed) ;; *) exit 0 ;; esac
count() { echo $#; }
guard=$(git rev-parse --git-path clone-guard)
refuse() {
  echo "Clone guard: refusing to fetch $1: $2" >&2
  exit 1
}
status() {
  git -c gpg.ssh.allowedSignersFile="$guard/$1" log -1 --format=%G? "$2"
}
while read -r old new ref; do
  case $ref in refs/remotes/*/HEAD) continue ;; refs/remotes/*) ;; *) continue ;; esac
  case $new in *[!0]*) ;; *) continue ;; esac
  verified=$guard/$ref
  accepted=$(git config typehass.acceptRewrite || true)
  if [ "$1" = committed ]; then
    mkdir -p "${verified%/*}"
    echo "$new" >"$verified"
    [ "$new" != "$accepted" ] || git config --unset typehass.acceptRewrite
    continue
  fi
  last=
  [ ! -f "$verified" ] || read -r last <"$verified"
  if [ -n "$last" ] && ! git merge-base --is-ancestor "$last" "$new" && [ "$new" != "$accepted" ] &&
    [ -z "$(git for-each-ref --points-at "$new" refs/heads)" ]; then
    refuse "$new" "it rewrites ${ref#refs/remotes/}, last verified at $last"
  fi
  for commit in $(git rev-list "$new" --not $last); do
    signed=$(status allowed_signers "$commit")
    [ "$signed" != G ] || continue
    [ "$(status addon_signers "$commit")" = G ] || case $signed in
      N) refuse "$commit" "it isn't signed" ;;
      *) refuse "$commit" "it's signed by a key that isn't an Allowed signer" ;;
    esac
    case $(count $(git log -1 --format=%P "$commit")) in
      0) continue ;;
      1) ;;
      *) refuse "$commit" "it's a merge signed by the Add-on" ;;
    esac
    git diff-tree -r --name-only --no-commit-id --no-renames "$commit" | while read -r path; do
      case $path in
        sdk/* | tsconfig.json) ;;
        *) refuse "$commit" "it's signed by the Add-on but changes $path" ;;
      esac
    done || exit 1
  done
done
HOOK

tips=$(git for-each-ref --format='%(objectname) %(objectname) %(refname)' refs/remotes)
printf '%s\n' "$tips" | "$(git rev-parse --git-path hooks/reference-transaction)" prepared
printf '%s\n' "$tips" | "$(git rev-parse --git-path hooks/reference-transaction)" committed
```

To change the trusted keys later, run the script again with the new values.

The hook also refuses a fetch that rewrites `origin/main` rather than adding to
it, such as the host rolling the branch back to an older commit:

```text
Clone guard: refusing to fetch <commit>: it rewrites origin/main, last verified at <commit>
```

Your own force-push from this clone goes through on its own. If you rewrote the
branch from another machine, inspect the new history with
`git log <commit>`, where `<commit>` is the first one the message names (the
fetch already downloaded it), and accept it once:

```sh
git config typehass.acceptRewrite <commit>
git fetch
```

The accepted history must still pass the signature check. Accept only a rewrite
you made yourself: anything else means the git host changed your history.

The Clone guard protects only the clone it is installed in, and only what passes
through it: see
[What the Clone guard doesn't cover](#what-the-clone-guard-doesnt-cover).

### 10. Make your first deploy

Write `main.ts` (see [Writing automations](#writing-automations)), commit it
signed, and push:

```sh
git add main.ts
git commit -m "Add my first automation"
git push
```

Within `poll_interval_seconds` the Add-on deploys it, restarts, and the sensor
shows `ok` with your commit as `deployed_commit`.

The commit message is readable to the git host, like every file name, so keep
device names out of both.

## Migrating from TypeHass 0.1

Earlier versions ran whatever was in `/config/typehass`, which you edited on
Home Assistant. From this Release, the Automation repository is the only source
of truth. This is a breaking change.

1. **Before you update, check `/config/typehass` for secrets** such as tokens or
   passwords in `.env` or config files. Everything that isn't excluded by a
   `.gitignore` is committed to the repository by the seed. Everything that is
   excluded is not seeded, and the next deploy deletes it from
   `/config/typehass` and lists it in a **TypeHass discarded edits made on Home
   Assistant** notification. So either move secrets out of `/config/typehass`
   (keep them in Home Assistant and read them through it at runtime), or commit
   them deliberately, knowing they then live in the private repository and its
   clones. While you're there, **rename files whose names give away a device,
   a room or a person**, and update the imports that refer to them. The seed
   encrypts file contents but not file names, and names stay in the
   repository's history (see
   [What the git host can still see](#what-the-git-host-can-still-see)).
2. **Create an empty, private repository** (step 2 above). It must be empty so
   the Add-on seeds it with what you have today. If it already has commits,
   nothing is seeded and the first deploy needs the branch tip signed by one of
   your allowed keys. That deploy replaces `/config/typehass` with the commit
   and lists every file it overwrites or deletes there in the discarded-edits
   notification.
3. **Update the Add-on.** It now runs no automations until the repository is
   configured, and shows its transport key, the deploy key, in a notification.
4. **Add the transport key as a deploy key with write access** (step 3).
5. **Create a post-quantum signing key** with OpenSSH 10.4 or newer
   (`ssh-keygen -t mldsa44-ed25519`) and set Git up to sign with it (step 4).
   Only `ssh-mldsa44-ed25519` keys can approve a deploy: an RSA, ECDSA, Ed25519
   or FIDO key you sign with today can't be listed.
6. **Create a Repository encryption key** with git-crypt (step 5). The seed is
   encrypted, so the git host never sees your existing Automation project in
   plaintext. Then **configure the Add-on** with the repository, your
   post-quantum public key and the base64 encryption key (step 6), then restart
   it.
7. The Add-on seeds the repository with your current `/config/typehass` and
   records the seed as deployed, so your automations keep running without you
   signing anything.
8. **Clone the repository, unlock it** with your key file **and protect the
   branch** (step 8).
9. **Install the Clone guard** in the clone (step 9), with your post-quantum
   public key and the Add-on signing key, which the Add-on logs on every
   start. Install it in every clone you make, on every machine. From now on, change the Automation project in
   the repository and push signed commits. Changes made on Home Assistant
   (Samba, SSH, the File Editor) are overwritten by the next deploy and listed
   in the discarded-edits notification.

## Writing automations

The Automation project is the root of the repository:

- `main.ts` is the entrypoint. It must default-export a function, which the
  Add-on calls with a context holding the Home Assistant connection (`ha`) and a
  logger (`logger`).
- `deno.json` holds your import map and dependencies. On deploy the Add-on adds
  the `typehass`, `typehass/`, `typehass/generated` and `typehass/generated/`
  imports, even if you removed them.
- `sdk/` and `tsconfig.json` belong to the Add-on. It ignores whatever a commit
  has there and writes its own SDK, generated types and `tsconfig.json`. It
  commits changes to them as
  `chore(typehass): publish the SDK and generated
  types` after it starts and
  whenever your entities or services change, so run `git pull --rebase` before
  you push. These commits touch nothing else. The Add-on publishes only on top
  of a commit that passes its signature and encryption checks: while the branch
  holds a commit refused as `unsigned_commit`, `unencrypted_commit` or
  `history_rewritten`, it skips the publish, and the deploy sensor shows why.

```ts
import type { TypeHassContext } from "typehass";

export default function ({ logger }: TypeHassContext) {
  logger.info("TypeHass automations loaded");
}
```

Files you delete from the repository are deleted from `/config/typehass` on the
next deploy.

### Dependencies

Declare dependencies in `deno.json`, for example
`"imports": { "@std/datetime": "jsr:@std/datetime@0.225.4" }`. When the Add-on
type-checks a commit, Deno downloads the dependencies it reaches into the
Add-on's cache. At runtime the automations resolve imports through the deployed
`deno.json` and only from that cache, never from a registry. So:

- Pin exact versions. No lockfile is used, and the versions are resolved when
  the commit is deployed.
- Only imports Deno can see while type-checking are cached: static `import`
  statements and `import()` with a string literal. A dependency reached only
  through an `import()` whose specifier is built at runtime is not cached, and
  importing it fails at runtime.
- Automations run with the Add-on's Deno permissions: network access only to
  Home Assistant through the Supervisor, and file access to `/config/typehass`
  and the Add-on's own directories. A dependency that needs other access fails
  when it tries. These limits catch accidents, not malice: see
  [Remaining risks](#remaining-risks).

## Deploying

Pushing is enough: the Add-on fetches the branch every `poll_interval_seconds`.
For every new tip it:

1. refuses it with `history_rewritten` if the last deployed commit is no longer
   in the branch's history;
2. refuses it with `unsigned_commit` unless every commit since the last deploy,
   merge commits included, is signed by one of `allowed_signers` (the Add-on's
   own SDK commits are the only exception);
3. refuses it with `unencrypted_commit` unless every commit since the last
   deploy (on a first deploy, the whole history) keeps `.gitattributes` exactly
   as the Add-on seeded it and everything else encrypted by git-crypt, with no
   symbolic links and no other `.gitattributes` files. A later commit that
   fixes it doesn't help: the git host already has the plaintext;
4. checks it out in a staging directory with the Add-on's SDK and generated
   types, and refuses it with `check_failed` if `deno check main.ts` fails;
5. makes `/config/typehass` match the commit exactly, and restarts.

A refused commit never touches `/config/typehass`: the previous deploy keeps
running. Polls don't check a refused tip again or raise its notification again
until the branch moves; to retry the same tip, for example after changing
`allowed_signers` or a dependency outage, fire `typehass_deploy`.

Merges made in GitHub's web UI (including **Rebase and merge** and **Squash and
merge**) are signed by GitHub or not at all, so they are refused. Merge or
rebase locally and push signed commits.

### Deploy now

To deploy without waiting for the next poll, fire the `typehass_deploy` event.
From **Developer Tools → Events**, enter `typehass_deploy` as the event type and
fire it. From an automation or script:

```yaml
actions:
  - event: typehass_deploy
```

### Accepting a history rewrite

If you rewrite the branch yourself, for example by resetting it to an older
commit or after removing a bad commit with a force-push, deploys stop with
`history_rewritten`. To accept the rewrite, fire `typehass_deploy` with this
event data:

```json
{ "accept_history_rewrite": true }
```

The rewritten tip is then verified like a first deploy: apart from the Add-on's
own commits on top of it, it must be signed by one of your allowed keys.

## The deploy sensor

`sensor.typehass_automation_deploy` shows how the last deploy went. Its
attributes are `deployed_commit` (the commit running now), `candidate_commit`
(the commit that was tried, when it differs) and `detail`.

| State                | Meaning                                                                                                                                                                                                                               | What to do                                                                                                                                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ok`                 | `deployed_commit` is deployed and loaded.                                                                                                                                                                                             | Nothing.                                                                                                                                                                                                                               |
| `not_configured`     | No `repository_url`, no `allowed_signers`, a non-post-quantum key under `allowed_signers` (`detail` starts with `Allowed signers must be post-quantum`), or no valid `repository_encryption_key`. No automations run.                 | Follow the setup steps above. For a non-post-quantum key, replace it with a post-quantum key (step 4). For the key, see step 5.                                                                                                        |
| `fetch_failed`       | The Add-on couldn't fetch the repository, or couldn't push the seed: network, wrong URL, missing or read-only deploy key, a deleted repository, or the configured branch doesn't exist.                                               | Read `detail`. The previous deploy keeps running; the state clears on the next good fetch.                                                                                                                                             |
| `unsigned_commit`    | A commit since the last deploy isn't signed by an allowed key. `detail` names the commit and the key that signed it, if any.                                                                                                          | Re-sign your commits, or add the key to `allowed_signers`. If you didn't push it, see [Remaining risks](#remaining-risks).                                                                                                             |
| `unencrypted_commit` | A commit since the last deploy, or on a first deploy any commit in the history, has a file in plaintext, a changed or missing `.gitattributes`, a symbolic link or a nested `.gitattributes`. `detail` names the commit and the path. | Since the last deploy: reset the branch to `deployed_commit`, commit again from a clone with the Clone guard and force-push. On a first deploy: create a new repository and a new key, because the git host already has the plaintext. |
| `history_rewritten`  | The last deployed commit is no longer in the branch's history (force-push, or reset to an older commit).                                                                                                                              | If you did it, [accept the rewrite](#accepting-a-history-rewrite).                                                                                                                                                                     |
| `check_failed`       | `deno check main.ts` failed for `candidate_commit`. The notification has the errors.                                                                                                                                                  | Fix the errors and push.                                                                                                                                                                                                               |
| `load_failed`        | `deployed_commit` was deployed but threw while loading, so no automations are running. The Add-on keeps polling.                                                                                                                      | Fix it and push. There is no automatic rollback.                                                                                                                                                                                       |

Every state except `ok` raises a persistent notification with the id
`typehass_automation_deploy`, and the next `ok` dismisses it. A separate
notification, `typehass_discarded_edits`, lists files that were changed on Home
Assistant and overwritten by a deploy (on the first deploy into a repository
that wasn't seeded, every file the deploy overwrote or deleted); dismiss it
yourself.

For `unencrypted_commit`, the git host already has the file in plaintext. If it
holds anything sensitive, treat it as exposed and
[move to a new key and repository](#moving-to-a-new-key-and-repository). The
exception is a refused seed, whose `detail` starts with
`Refused to push the seed`: the Add-on checks the seed before pushing it, so
nothing reached the git host. Replace or remove the path it names in
`/config/typehass`, and the next poll seeds the repository.

The sensor isn't stored by Home Assistant, so it is unknown after a Home
Assistant restart until the Add-on sets it again: on its next start or the next
change of state.

## What the git host can still see

git-crypt encrypts the contents of every file except `.gitattributes`. The git
host, and anyone with a copy of the repository, can still read:

- **File and directory names**, in every commit of the history.
- **Commit messages**, and each commit's author, committer and dates.
- **File sizes.** An encrypted file is 22 bytes longer than its plaintext.
- **Timing**: when you push, and when the Add-on publishes the SDK, which it
  does whenever your entities or services change.

The Add-on gives away as little as it can: its file names and commit messages
are fixed, and it pads the generated types to fixed size buckets, so their size
doesn't tell which entity you just added. Your own names are up to you:

- Keep device names, rooms and people out of file names, directory names and
  commit messages. `lights.ts` and `Tune the evening scene` say less than
  `garage_door_lock.ts` and `Unlock the back door when Anna gets home`.
- Rename files before the first seed (step 6). A name that has reached the
  repository stays in its history, and renaming it later doesn't take it back.

Keep the repository private anyway, so that this metadata isn't public.

To leave nothing at all on a third party, host the repository yourself, for
example with Forgejo, Gitea or a plain SSH git server on a machine on your own
network or on a tailnet that Home Assistant can reach. The Add-on needs an SSH
URL and a key with write access, as in step 3. Set up the equivalent of step 8's
branch protection; on a plain git server, run
`git config receive.denyNonFastForwards true` and
`git config receive.denyDeletes true` in the bare repository.

## What the Clone guard doesn't cover

The Clone guard (step 9) checks what passes through the clone it's installed in.
It can't help with:

- **`git push --no-verify`**, which skips the pre-push hook, so nothing stops a
  plaintext file or a changed `.gitattributes` from going up. Don't use it in
  the Automation repository.
- **A clone without the Clone guard.** `git clone` doesn't copy hooks or
  `.git/info/attributes`, so every new clone, on every machine, is unprotected
  until you run the script in it.
- **Edits through the git host's web UI or API.** Anything you type there, a
  file, a commit message or an issue, reaches the host in plaintext. The Add-on
  and the Clone guard refuse such commits, because you didn't sign them, but by
  then the host has already seen them.
- **A git host that stops serving new commits.** The Clone guard and the Add-on
  check every commit they're served, but neither can tell that the host is
  holding commits back, such as yours from another machine or the Add-on's SDK
  publishes, or showing the Add-on an older branch than it shows you. To spot
  it, compare your clone with the deploy sensor: after `git fetch`,
  `git rev-parse origin/main` should match `deployed_commit` once the next poll
  has run. A sensor that stays on an older commit than the one you pushed,
  without a refusal, means the Add-on isn't being served what you are.

## Moving to a new key and repository

There is no way to change the key of an existing repository, and anyone who has
the old key and a copy of the repository can read all of its history. If you
suspect the Repository encryption key has leaked, for example through a
readable backup (see [Remaining risks](#remaining-risks)) or a lost machine with
an unlocked clone, or a sensitive file was refused as `unencrypted_commit`, move
to a new key and a new repository. That protects everything you commit from
then on.

1. **Create a new, empty, private repository** (step 2).
2. **Create a new Repository encryption key** (step 5), replacing the old key
   file.
3. **Add the Add-on's transport key as a deploy key** on the new repository
   (step 3), and **configure the Add-on** with the new `repository_url`, your
   `allowed_signers` and the new key (step 6). Because the Add-on has never
   deployed from that URL and the repository is empty, it seeds the new
   repository with what is deployed in `/config/typehass` and keeps running it. If the old key leaked
   through a readable backup, that backup also holds the Add-on's own keys:
   uninstall and reinstall the Add-on first, which generates new ones, and add
   the new transport key instead.
4. **Clone the new repository, unlock it with the new key and protect the
   branch** (step 8), and **install the Clone guard** (step 9). Copy over any
   work you hadn't deployed yet, without the old `.git` directory, and commit
   it again.
5. **Delete the old repository** on the git host, its clones and the old key
   file. That can't take back copies someone already made, but it leaves fewer
   of them.

## Options

| Option                      | Default | Description                                                                             |
| --------------------------- | ------- | --------------------------------------------------------------------------------------- |
| `repository_url`            |         | SSH URL of the Automation repository.                                                   |
| `repository_branch`         | `main`  | The branch to deploy from and publish the SDK to.                                       |
| `allowed_signers`           | `[]`    | Post-quantum SSH public keys (`ssh-mldsa44-ed25519`) whose signatures approve a deploy. |
| `repository_encryption_key` |         | The Repository encryption key, made by `git-crypt keygen`, base64-encoded. Required.    |
| `poll_interval_seconds`     | `60`    | How often to fetch the repository. At least 10.                                         |

## Remaining risks

Signatures mean a stolen git-host account, a stolen deploy key or a leaked Home
Assistant backup can't get code running in your house. Some risks remain:

- **Home Assistant backups contain the Add-on's keys and the Repository
  encryption key.** The Add-on's private data and options, including its
  transport key, its signing key and `repository_encryption_key`, are part of
  every Home Assistant backup. Backups are encrypted by default, so this matters
  only for a readable one: a backup whose encryption was turned off, one
  downloaded through Home Assistant's UI, which decrypts it, or one whose
  emergency kit leaked. Someone with a readable backup can push to the
  repository. They can't deploy, but:
  - They can **read the Automation repository**, history included: the
    transport key fetches it and the Repository encryption key decrypts it.
    [Move to a new key and repository](#moving-to-a-new-key-and-repository).
  - They can **stall deploys** by pushing commits the Add-on refuses: the sensor
    shows `unsigned_commit` for a commit you didn't make. Every commit since the
    last deploy must be signed, so to recover you remove their commits:
    temporarily turn off **Block force pushes**, reset the branch to the
    `deployed_commit` and force-push, and turn the rule back on. (If you reset
    to an older commit than that, also
    [accept the rewrite](#accepting-a-history-rewrite).) Then replace the
    Add-on's keys: uninstall and reinstall the Add-on, which generates new ones,
    and swap the deploy key for the new transport key.
  - They can **poison `sdk/`** with commits signed by the Add-on's signing key.
    The Add-on never runs the repository's `sdk/`, but your machine does if you
    run or test your automations locally. Look at commits authored by `TypeHass`
    before you run code from the repository on your machine. Branch protection
    that forbids force pushes and deletion stops them from destroying your
    history.
- **A signed commit is fully trusted code.** Automations run in the Add-on's own
  process, with all of its permissions and its Supervisor token. Those
  permissions include running `deno` (`--allow-run=deno`), which effectively
  grants everything: a commit can start an unrestricted `deno` subprocess, and
  it can read the Add-on's private data in `/data`, including its SSH keys.
  Signing a commit, or a dependency it pins, is trusting it with your house.
- **The git host sees the repository's metadata**: file names, commit messages,
  sizes and timing. Keep the repository private, and keep names that give away
  your house out of it (see
  [What the git host can still see](#what-the-git-host-can-still-see)).
- **A deploy that passes `deno check` can still fail when it loads**, and it is
  live: no automations run until you push a fix.
- **Anyone who can fire events in Home Assistant can trigger a deploy**, or
  accept a history rewrite. Neither lets them deploy anything you didn't sign.
- **The git host's SSH host key is trusted on first use.** It is remembered from
  the first connection; a later mismatch makes fetches fail with `fetch_failed`.

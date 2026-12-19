import type { DiscardedEdit } from "../project/discarded_edits.ts";
import { ENTRYPOINT } from "../project/staging.ts";
import { CREATE_POST_QUANTUM_KEY } from "../git/keys.ts";
import { CREATE_REPOSITORY_ENCRYPTION_KEY, EXPORT_REPOSITORY_ENCRYPTION_KEY } from "../git/encryption.ts";

const CREATE_SIGNING_KEY = `${CREATE_POST_QUANTUM_KEY} -C "typehass signing" -f ~/.ssh/typehass_signing`;

const REPOSITORY_ENCRYPTION_KEY_COMMANDS = [
  "   ```",
  `   ${CREATE_REPOSITORY_ENCRYPTION_KEY}`,
  `   ${EXPORT_REPOSITORY_ENCRYPTION_KEY}`,
  "   ```",
];

export function repositoryEncryptionKeyLog(problem: string): string {
  return `${problem}; nothing is seeded and no automations run. Create a Repository encryption key with \`${CREATE_REPOSITORY_ENCRYPTION_KEY}\`, and paste the output of \`${EXPORT_REPOSITORY_ENCRYPTION_KEY}\` into repository_encryption_key.`;
}

export function notConfiguredMessage(
  missing: string,
  transportKey: string,
): string {
  return [
    `${missing}, so TypeHass runs no automations. To set up the Automation repository:`,
    "",
    "1. Create an empty, private git repository.",
    "2. Add this public key to it as a deploy key with write access:",
    "",
    "   ```",
    `   ${transportKey}`,
    "   ```",
    "",
    "3. Create your own post-quantum signing key with OpenSSH 10.4 or later. Only composite ML-DSA keys (`ssh-mldsa44-ed25519`) can be allowed signers:",
    "",
    "   ```",
    `   ${CREATE_SIGNING_KEY}`,
    "   ```",
    "",
    "4. Create a Repository encryption key with git-crypt, which encrypts everything in the Automation repository, and print it base64-encoded:",
    "",
    ...REPOSITORY_ENCRYPTION_KEY_COMMANDS,
    "",
    "5. In the Add-on's options, set `repository_url` to the repository's SSH URL, list your signing key's public key under `allowed_signers`, and paste the base64 key into `repository_encryption_key`.",
    "6. Restart the Add-on.",
  ].join("\n");
}

export function repositoryEncryptionKeyMessage(problem: string): string {
  return [
    `${problem}, so TypeHass seeds nothing and runs no automations. Everything in the Automation repository is encrypted with git-crypt under this key. To create one:`,
    "",
    "1. On your machine, create the key with git-crypt and print it base64-encoded. Keep the key file safe: you need it to unlock every clone.",
    "",
    ...REPOSITORY_ENCRYPTION_KEY_COMMANDS,
    "",
    "2. Paste the output into the Add-on's `repository_encryption_key` option.",
    "3. Restart the Add-on.",
  ].join("\n");
}

export function nonPostQuantumSignersMessage(options: {
  keys: string[];
  transportKey: string;
}): string {
  return [
    "These keys under `allowed_signers` are not post-quantum, so TypeHass runs no automations:",
    "",
    ...options.keys.map((key) => `- \`${key}\``),
    "",
    "Only composite ML-DSA keys (`ssh-mldsa44-ed25519`) can be allowed signers, so that a break of RSA or elliptic curves can't forge a deploy. To fix it:",
    "",
    "1. Create a post-quantum signing key with OpenSSH 10.4 or later:",
    "",
    "   ```",
    `   ${CREATE_SIGNING_KEY}`,
    "   ```",
    "",
    "2. Sign your commits with it, and list its public key under `allowed_signers` instead of the keys above.",
    "3. Restart the Add-on.",
    "",
    "The Add-on's deploy key for the Automation repository is:",
    "",
    "```",
    options.transportKey,
    "```",
  ].join("\n");
}

export function fetchFailedMessage(branch: string, error: string): string {
  return `Couldn't fetch branch \`${branch}\` of the Automation repository. The previous deploy keeps running.\n\n${
    codeBlock(error)
  }`;
}

export function loadFailedMessage(commit: string, error: string): string {
  return `\`${commit}\` failed to load, so no automations are running.\n\n${
    codeBlock(error)
  }\n\nPush a fixed, signed commit to deploy it.`;
}

export function historyRewrittenMessage(options: {
  tip: string;
  branch: string;
  deployed: string;
}): string {
  const { tip, branch, deployed } = options;
  return `Refused to deploy \`${tip}\`: the history of branch \`${branch}\` was rewritten since \`${deployed}\` was deployed, by a force-push or a reset to an older commit. The previous deploy keeps running.\n\nTo deploy it anyway, fire the \`typehass_deploy\` event (for example from Developer Tools > Events) with this event data:\n\n\`\`\`json\n{"accept_history_rewrite": true}\n\`\`\`\n\nThe tip must then be signed by one of the allowed signers, apart from the Add-on's own commits on top of it.`;
}

export function unsignedCommitMessage(options: {
  tip: string;
  reason: string;
  fromLastDeploy: boolean;
}): string {
  return `Refused to deploy \`${options.tip}\`. ${options.reason}.\n\n${
    options.fromLastDeploy
      ? "Every commit since the last deploy must be signed by one of the allowed signers in the Add-on's options."
      : "Apart from the Add-on's own commits on top of it, the tip must be signed by one of the allowed signers in the Add-on's options."
  }`;
}

export function unencryptedCommitMessage(options: {
  tip: string;
  detail: string;
  fromLastDeploy: boolean;
}): string {
  const refused =
    `Refused to deploy \`${options.tip}\`. ${options.detail}. The previous deploy keeps running.\n\nEverything in the Automation repository except its attributes file must be encrypted with git-crypt, with no symbolic links and no other attributes files. The git host already has this file in plaintext.`;
  return options.fromLastDeploy
    ? `${refused}\n\nEvery commit since the last deploy must be encrypted, so a later commit that fixes it isn't enough. Reset the branch to the deployed commit, commit your changes again from a clone with the Clone guard installed, and force-push. If the file holds anything sensitive, treat it as exposed and move to a new Repository encryption key and a new Automation repository.`
    : `${refused}\n\nThe history of this Automation repository already exposes it, and rewriting the history can't take it back from the git host. Create a new, empty, private Automation repository, set \`repository_url\` to it, generate a new Repository encryption key, and restart the Add-on.`;
}

export function unencryptedSeedMessage(unencrypted: { detail: string; path: string }): string {
  return `Refused to seed the Automation repository. ${unencrypted.detail}. Nothing was pushed, so the git host hasn't seen it, and the Automation project keeps running as it is.\n\nEverything in the Automation repository except its attributes file must be encrypted with git-crypt, with no symbolic links, no other attributes files and only regular files. Replace or remove \`${unencrypted.path}\` in \`/config/typehass\`. The Add-on tries to seed again on its next poll.`;
}

export function unstageableMessage(tip: string, reason: string): string {
  return `Refused to deploy \`${tip}\`: ${reason}. The previous deploy keeps running.`;
}

export function checkFailedMessage(tip: string, output: string): string {
  return `Refused to deploy \`${tip}\` because \`deno check ${ENTRYPOINT}\` failed. The previous deploy keeps running.\n\n${
    codeBlock(output)
  }`;
}

export function discardedEditsMessage(options: {
  edits: DiscardedEdit[];
  tip: string;
  withoutBaseline: boolean;
}): string {
  const list = options.edits
    .map((edit) => `- \`${edit.path}\` (${edit.change})`)
    .join("\n");
  const intro = options.withoutBaseline
    ? `Deploying \`${options.tip}\` replaced these files, which were in the Automation project on Home Assistant and differ from the commit:`
    : `Deploying \`${options.tip}\` replaced these files, which had been changed on Home Assistant since the last deploy:`;
  return `${intro}\n\n${list}\n\nThe Automation repository is the only source of truth for the Automation project. Make the change there instead.`;
}

function codeBlock(text: string): string {
  const longestFence = Math.max(
    2,
    ...(text.match(/`+/g) ?? []).map((fence) => fence.length),
  );
  const fence = "`".repeat(longestFence + 1);
  return `${fence}\n${text.trim()}\n${fence}`;
}

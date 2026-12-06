/** The Markdown of every notification the Automation deploy module raises. */
import type { DiscardedEdit } from "../project/discarded_edits.ts";
import { ENTRYPOINT } from "../project/staging.ts";
import { CREATE_POST_QUANTUM_KEY } from "../git/keys.ts";

/** The full command that creates a signing key an Allowed signer may use. */
const CREATE_SIGNING_KEY = `${CREATE_POST_QUANTUM_KEY} -C "typehass signing" -f ~/.ssh/typehass_signing`;

export function notConfiguredMessage(
  missing: string,
  publicKey: string,
): string {
  return [
    `${missing}, so TypeHass runs no automations. To set up the Automation repository:`,
    "",
    "1. Create an empty, private git repository.",
    "2. Add this public key to it as a deploy key with write access:",
    "",
    "   ```",
    `   ${publicKey}`,
    "   ```",
    "",
    "3. Create your own post-quantum signing key with OpenSSH 10.4 or later. Only composite ML-DSA keys (`ssh-mldsa44-ed25519`) can be allowed signers:",
    "",
    "   ```",
    `   ${CREATE_SIGNING_KEY}`,
    "   ```",
    "",
    "4. In the Add-on's options, set `repository_url` to the repository's SSH URL and list your signing key's public key under `allowed_signers`.",
    "5. Restart the Add-on.",
  ].join("\n");
}

export function classicalSignersMessage(options: {
  /** The Classical keys listed under `allowed_signers`. */
  keys: string[];
  /** The command that creates a post-quantum key. */
  createKey: string;
  /** The Add-on's deploy key. */
  publicKey: string;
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
    `   ${options.createKey} -C "typehass signing" -f ~/.ssh/typehass_signing`,
    "   ```",
    "",
    "2. Sign your commits with it, and list its public key under `allowed_signers` instead of the keys above.",
    "3. Restart the Add-on.",
    "",
    "The Add-on's deploy key for the Automation repository is:",
    "",
    "```",
    options.publicKey,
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
  /** Why the commit doesn't count as signed. */
  reason: string;
  /** Whether the commits since the last deploy were verified. */
  fromLastDeploy: boolean;
}): string {
  return `Refused to deploy \`${options.tip}\`. ${options.reason}.\n\n${
    options.fromLastDeploy
      ? "Every commit since the last deploy must be signed by one of the allowed signers in the Add-on's options."
      : "Apart from the Add-on's own commits on top of it, the tip must be signed by one of the allowed signers in the Add-on's options."
  }`;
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
  /** Whether there was no last deploy to compare the files with. */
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

/** A Markdown code block that the text can't break out of. */
function codeBlock(text: string): string {
  const longestFence = Math.max(
    2,
    ...(text.match(/`+/g) ?? []).map((fence) => fence.length),
  );
  const fence = "`".repeat(longestFence + 1);
  return `${fence}\n${text.trim()}\n${fence}`;
}

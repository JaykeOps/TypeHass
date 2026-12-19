import { errorMessage } from "../../addon.ts";
import type { Logger } from "../../lib/ha_logger.ts";
import { run } from "../system/command.ts";
import { exists, ignoreNotFound } from "../system/fs.ts";
import { findUnencryptedCommit, type UnencryptedCommit } from "./encrypted_history.ts";
import { ATTRIBUTES_FILE, ENCRYPTION_RULES } from "./encryption.ts";
import { ADDON_SIGNING_KEY, addonKeyFile } from "./keys.ts";
import type { Repository } from "./repository.ts";

const ADDON_IDENTITY = {
  name: "TypeHass",
  email: "typehass@users.noreply.invalid",
};
const PUSH_ATTEMPTS = 5;

export class UnencryptedPushRefused extends Error {
  constructor(readonly unencrypted: UnencryptedCommit) {
    super(`Refused to push ${unencrypted.commit}: ${unencrypted.detail}`);
  }
}

export type AddonCommitter = {
  commit(options: {
    parent: string | undefined;
    sourceDir: string;
    paths?: string[];
    overlay?: { sourceDir: string; paths: string[] };
    message: string;
  }): Promise<string | undefined>;
  commitAndPush(
    url: string,
    build: (parent: string | undefined) => Promise<string | undefined>,
  ): Promise<string | undefined>;
};

export function createAddonCommitter(options: {
  repository: Repository;
  dataDir: string;
  logger: Logger;
}): AddonCommitter {
  const { repository, logger } = options;

  return {
    async commit({ parent, sourceDir, paths, overlay, message }) {
      const env = {
        ...repository.env,
        GIT_INDEX_FILE: `${options.dataDir}/commit.index`,
        GIT_AUTHOR_NAME: ADDON_IDENTITY.name,
        GIT_AUTHOR_EMAIL: ADDON_IDENTITY.email,
        GIT_COMMITTER_NAME: ADDON_IDENTITY.name,
        GIT_COMMITTER_EMAIL: ADDON_IDENTITY.email,
      };
      const gitIn = (workTree: string) => (...args: string[]) =>
        run("git", [
          `--git-dir=${repository.dir}`,
          `--work-tree=${workTree}`,
          ...args,
        ], { env, cwd: workTree });
      const indexGit = gitIn(sourceDir);

      await Deno.remove(env.GIT_INDEX_FILE).catch(ignoreNotFound);
      await indexGit("read-tree", ...(parent ? [parent] : ["--empty"]));
      if (paths) {
        await indexGit(
          "rm",
          "-r",
          "-q",
          "-f",
          "--cached",
          "--ignore-unmatch",
          "--",
          ...paths,
        );
        const present = [];
        for (const path of paths) {
          if (await exists(`${sourceDir}/${path}`)) present.push(path);
        }
        if (present.length > 0) await indexGit("add", "-f", "--", ...present);
      } else {
        await indexGit("add", "-A");
      }
      if (overlay && overlay.paths.length > 0) {
        await gitIn(overlay.sourceDir)("add", "-f", "--", ...overlay.paths);
      }
      if (parent === undefined) {
        const attributes = await run("git", [`--git-dir=${repository.dir}`, "hash-object", "-w", "--stdin"], {
          env,
          stdin: ENCRYPTION_RULES,
        });
        await indexGit("update-index", "--add", "--cacheinfo", `100644,${attributes},${ATTRIBUTES_FILE}`);
      }
      const tree = await indexGit("write-tree");
      await Deno.remove(env.GIT_INDEX_FILE).catch(ignoreNotFound);

      if (parent && tree === await repository.treeOf(parent)) {
        return undefined;
      }
      return await indexGit(
        "-c",
        "gpg.format=ssh",
        "-c",
        `user.signingkey=${addonKeyFile(options.dataDir, ADDON_SIGNING_KEY)}`,
        "commit-tree",
        "-S",
        ...(parent ? ["-p", parent] : []),
        "-m",
        message,
        tree,
      );
    },

    async commitAndPush(url, build) {
      for (let attempt = 1;; attempt++) {
        const parent = await repository.fetchTipIfPresent(url);
        const commit = await build(parent);
        if (!commit) return undefined;
        const unencrypted = await findUnencryptedCommit(repository, parent, commit);
        if (unencrypted) throw new UnencryptedPushRefused(unencrypted);
        try {
          await repository.push(url, commit);
          return commit;
        } catch (error) {
          if (attempt >= PUSH_ATTEMPTS) throw error;
          logger.info(
            `Push of ${commit} was rejected; fetching and retrying (${attempt}/${PUSH_ATTEMPTS})`,
            errorMessage(error),
          );
        }
      }
    },
  };
}

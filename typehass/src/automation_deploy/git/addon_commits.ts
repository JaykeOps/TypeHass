/**
 * The Add-on's own commits: built from files on disk, signed with the
 * Add-on's key as TypeHass, and pushed without ever losing a race.
 */
import { errorMessage } from "../../addon.ts";
import type { Logger } from "../../lib/ha_logger.ts";
import { run } from "../system/command.ts";
import { exists, ignoreNotFound } from "../system/fs.ts";
import { ADDON_SIGNING_KEY, addonKeyFile } from "./keys.ts";
import type { Repository } from "./repository.ts";

/** The author and committer of the Add-on's own commits. */
const ADDON_IDENTITY = {
  name: "TypeHass",
  email: "typehass@users.noreply.invalid",
};
/** How often a commit-and-push retries after losing a race with a push. */
const PUSH_ATTEMPTS = 5;

export type AddonCommitter = {
  /**
   * Commit files from `sourceDir` on top of `parent`, signed by the Add-on
   * as TypeHass. With `paths`, only those paths change and everything else
   * is kept from `parent`; without, the commit holds all of `sourceDir`
   * (`.gitignore` respected). With no `parent`, it's a root commit. Returns
   * undefined when the result would be identical to `parent`.
   */
  commit(options: {
    parent: string | undefined;
    sourceDir: string;
    paths?: string[];
    message: string;
  }): Promise<string | undefined>;
  /**
   * Build a commit with `build` on top of the branch tip (undefined while
   * the branch doesn't exist) and push it. If a push lands in between,
   * fetch and build it again on the new tip, so neither side is lost.
   * Returns the pushed commit, or undefined when `build` made none.
   */
  commitAndPush(
    url: string,
    build: (parent: string | undefined) => Promise<string | undefined>,
  ): Promise<string | undefined>;
};

export function createAddonCommitter(options: {
  repository: Repository;
  /** Where the temporary index lives. */
  dataDir: string;
  logger: Logger;
}): AddonCommitter {
  const { repository, logger } = options;

  return {
    async commit({ parent, sourceDir, paths, message }) {
      const env = {
        ...repository.env,
        GIT_INDEX_FILE: `${options.dataDir}/commit.index`,
        GIT_AUTHOR_NAME: ADDON_IDENTITY.name,
        GIT_AUTHOR_EMAIL: ADDON_IDENTITY.email,
        GIT_COMMITTER_NAME: ADDON_IDENTITY.name,
        GIT_COMMITTER_EMAIL: ADDON_IDENTITY.email,
      };
      // Run from inside the work tree so pathspecs resolve against it.
      const indexGit = (...args: string[]) =>
        run("git", [
          `--git-dir=${repository.dir}`,
          `--work-tree=${sourceDir}`,
          ...args,
        ], { env, cwd: sourceDir });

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
        const commit = await build(await repository.fetchTipIfPresent(url));
        if (!commit) return undefined;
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

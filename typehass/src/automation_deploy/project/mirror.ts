/** Making the Automation project on Home Assistant match a staged commit. */
import { MANAGED_PATHS } from "./managed_paths.ts";

/**
 * Make `targetDir` match `sourceDir`: copy every regular file and delete
 * anything not in the source, except the Add-on-managed paths. Symlinks from
 * the commit are never followed or copied, and symlinks in the target are
 * deleted rather than written through.
 */
export async function mirror(
  sourceDir: string,
  targetDir: string,
): Promise<void> {
  await deleteMissing(sourceDir, targetDir, "");
  await copyFiles(sourceDir, targetDir);
}

async function deleteMissing(
  sourceDir: string,
  targetDir: string,
  prefix: string,
): Promise<void> {
  for await (const entry of Deno.readDir(`${targetDir}/${prefix}`)) {
    const path = `${prefix}${entry.name}`;
    if (MANAGED_PATHS.includes(path) && !entry.isSymlink) continue;
    const source = await Deno.lstat(`${sourceDir}/${path}`).catch(() => null);

    if (entry.isDirectory && source?.isDirectory) {
      await deleteMissing(sourceDir, targetDir, `${path}/`);
    } else if (
      !source || source.isSymlink || entry.isSymlink ||
      source.isDirectory !== entry.isDirectory
    ) {
      await Deno.remove(`${targetDir}/${path}`, { recursive: true });
    }
  }
}

async function copyFiles(sourceDir: string, targetDir: string): Promise<void> {
  await Deno.mkdir(targetDir, { recursive: true });
  for await (const entry of Deno.readDir(sourceDir)) {
    const source = `${sourceDir}/${entry.name}`;
    const target = `${targetDir}/${entry.name}`;
    if (entry.isDirectory) {
      await copyFiles(source, target);
    } else if (entry.isFile) {
      await Deno.copyFile(source, target);
    }
  }
}

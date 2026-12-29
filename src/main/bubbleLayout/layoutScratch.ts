import {
  lstat,
  mkdtemp,
  opendir,
  readFile,
  readdir,
  rm,
  rmdir,
  statfs,
  unlink,
  writeFile,
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { isProcessAliveFailClosed } from "../dataRootInstanceLock";

const ownerFile = ".layout-owner";
const scratchName = /^mgt-layout-v2-([1-9][0-9]{0,9})-[a-zA-Z0-9]{6}$/u;

function owner(name: string) {
  return JSON.stringify({ host: hostname(), name, uid: process.getuid?.() });
}

export async function createLayoutScratch() {
  const dir = await mkdtemp(join(tmpdir(), `mgt-layout-v2-${process.pid}-`));
  try {
    await writeFile(join(dir, ownerFile), owner(basename(dir)), {
      flag: "wx",
      mode: 0o600,
    });
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}

export async function layoutScratchAvailableBytes() {
  const space = await statfs(tmpdir());
  return space.bavail * space.bsize;
}

async function isOwnedDirectory(dir: string, name: string) {
  const folder = await lstat(dir);
  if (!folder.isDirectory() || folder.isSymbolicLink()) return false;
  if (process.getuid && folder.uid !== process.getuid()) return false;
  const marker = join(dir, ownerFile);
  const expected = owner(name);
  const meta = await lstat(marker);
  if (
    !meta.isFile() ||
    meta.isSymbolicLink() ||
    meta.size !== Buffer.byteLength(expected)
  )
    return false;
  return (await readFile(marker, "utf8")) === expected;
}

async function removeInterruptedLayout(dir: string, name: string) {
  if (!(await isOwnedDirectory(dir, name))) return;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (
      !entry.isFile() ||
      entry.isSymbolicLink() ||
      (entry.name !== ownerFile && !/^[0-9]+\.bin$/u.test(entry.name))
    )
      return;
  }
  // Never recursively remove a folder discovered by scanning a shared temp
  // root. Unknown files appearing after the inventory must also survive.
  for (const entry of entries) {
    if (entry.name !== ownerFile) await unlink(join(dir, entry.name));
  }
  await unlink(join(dir, ownerFile));
  await rmdir(dir);
}

/** An active process, an opaque owner or a foreign file must always win.
 * Older unmarked mgt-layout-* directories cannot be attributed safely. */
export async function cleanupInterruptedLayouts() {
  const root = tmpdir();
  const entries = await opendir(root);
  for await (const entry of entries) {
    const match = scratchName.exec(entry.name);
    if (!match || !entry.isDirectory() || entry.isSymbolicLink()) continue;
    const pid = Number(match[1]);
    if (pid > 0x7fffffff || isProcessAliveFailClosed(pid)) continue;
    const dir = join(root, entry.name);
    try {
      await removeInterruptedLayout(dir, entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        console.warn(
          "Could not inspect interrupted layout scratch files",
          error,
        );
    }
  }
}

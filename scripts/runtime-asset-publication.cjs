// @ts-check
const fs = require("node:fs");
const {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
} = fs;
const { dirname, join, relative } = require("node:path");

/** @param {string} root @param {string} dest */
function checkRuntimePath(root, dest) {
  const parts = relative(root, dest).split(/[\\/]/);
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const entry = lstatSync(current, { throwIfNoEntry: false });
    if (!entry) break;
    if (!entry.isDirectory() || entry.isSymbolicLink())
      throw new Error(`Runtime output must be a real directory: ${current}`);
  }
}

/** @param {string} root @param {string} source @param {import("node:fs").BigIntStats} identity */
function checkStagedDirectory(root, source, identity) {
  checkRuntimePath(root, source);
  const current = lstatSync(source, { bigint: true });
  if (
    identity.dev !== current.dev ||
    identity.ino !== current.ino ||
    identity.birthtimeNs !== current.birthtimeNs
  )
    throw new Error(`Runtime stage was replaced: ${source}`);
}

/**
 * Windows can briefly hold the just-created directory open. Retry only
 * the verified incoming tree, never a backup move, rollback or deletion.
 * @param {string} root
 * @param {string} source
 * @param {import("node:fs").BigIntStats} identity
 * @param {string} target
 */
function publishStage(root, source, identity, target) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(source, target);
      return;
    } catch (error) {
      if (
        process.platform !== "win32" ||
        attempt >= 2 ||
        /** @type {NodeJS.ErrnoException} */ (error)?.code !== "EPERM" ||
        !identity.ino ||
        lstatSync(target, { throwIfNoEntry: false })
      )
        throw error;
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)),
        0,
        0,
        15 * (attempt + 1),
      );
      checkStagedDirectory(root, source, identity);
      checkRuntimePath(root, dirname(target));
      if (lstatSync(target, { throwIfNoEntry: false })) throw error;
    }
  }
}

/**
 * @param {string} root
 * @param {string} parent
 * @param {string} outputDir
 * @param {(staged: string) => void} prepare
 */
function publishRuntimeAssets(root, parent, outputDir, prepare) {
  checkRuntimePath(root, outputDir);
  checkRuntimePath(root, parent);
  mkdirSync(parent, { recursive: true });
  const scratch = mkdtempSync(join(parent, "stage-app-runtime-"));
  const staged = join(scratch, "new");
  const previous = join(scratch, "previous");
  let preserve = false;
  let identity;
  try {
    mkdirSync(staged);
    identity = lstatSync(staged, { bigint: true });
    prepare(staged);
    checkStagedDirectory(root, staged, identity);
    mkdirSync(dirname(outputDir), { recursive: true });
    checkRuntimePath(root, outputDir);
    const replaced = existsSync(outputDir);
    if (replaced) fs.renameSync(outputDir, previous);
    try {
      publishStage(root, staged, identity, outputDir);
    } catch (error) {
      if (replaced) {
        preserve = true;
        checkRuntimePath(root, previous);
        checkRuntimePath(root, dirname(outputDir));
        if (lstatSync(outputDir, { throwIfNoEntry: false })) throw error;
        fs.renameSync(previous, outputDir);
        preserve = false;
      }
      throw error;
    }
  } finally {
    if (preserve)
      console.error(
        `[prepare-runtime] Original runtime preserved in ${previous}`,
      );
    else {
      try {
        checkRuntimePath(root, scratch);
        if (identity && lstatSync(staged, { throwIfNoEntry: false }))
          checkStagedDirectory(root, staged, identity);
        emptyDirectory(scratch);
        rmdirSync(scratch);
      } catch (error) {
        console.warn(
          `[prepare-runtime] Temporary runtime files still in use: ${scratch}`,
          error,
        );
      }
    }
  }
  return outputDir;
}

/** @param {string} directory */
function emptyDirectory(directory) {
  if (!existsSync(directory)) {
    return;
  }
  const metadata = lstatSync(directory);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error(`Runtime output must be a real directory: ${directory}`);
  }
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      emptyDirectory(entryPath);
      rmdirSync(entryPath);
      continue;
    }
    unlinkSync(entryPath);
  }
}

module.exports = { publishRuntimeAssets };

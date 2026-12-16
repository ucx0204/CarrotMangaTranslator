// @ts-check
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { existsSync, lstatSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { copyFile, mkdir, rename, rm } = require("node:fs/promises");
const { assertRealGeneratedPath } = require("./compile-electron.cjs");
const {
  downloadHfFileWithProgress,
} = require("../src/main/runtime/transport/hf-download.cjs");
const manifest = require("../src/main/inpainting/sevenZip.json");

/** @param {string} file */
function verified(file) {
  return (
    existsSync(file) &&
    lstatSync(file).isFile() &&
    lstatSync(file).size === manifest.bytes &&
    createHash("sha256").update(readFileSync(file)).digest("hex") ===
      manifest.sha256
  );
}

/** @param {string} root */
function verifySevenZip(root) {
  const dir = join(root, "tools", "7zip");
  const tool = join(dir, "7zr.exe");
  if (
    !verified(tool) ||
    !readFileSync(join(dir, "License.txt"), "utf8").includes("Igor Pavlov")
  )
    throw new Error("Invalid 7zr.exe or missing 7-Zip notice");
  const info = spawnSync(tool, ["i"], {
    windowsHide: true,
    encoding: "utf8",
    timeout: 15_000,
  });
  if (
    info.status !== 0 ||
    !info.stdout.includes(manifest.version) ||
    !info.stdout.includes("LZMA2") ||
    !info.stdout.includes("BCJ2")
  )
    throw new Error("7-Zip codec verification failed");
}

async function prepareSevenZip() {
  if (process.platform !== "win32") return;
  const root = join(__dirname, "..");
  const tool = join(root, "tools", "7zip", "7zr.exe");
  assertRealGeneratedPath(root, tool);
  if (!verified(tool)) {
    const file = "7zr.exe";
    const destination = join(root, ".tmp", "7zip", manifest.version, file);
    assertRealGeneratedPath(root, destination);
    if (!verified(destination))
      await downloadHfFileWithProgress({
        url: `https://github.com/ip7z/7zip/releases/download/${manifest.version}/7zr.exe`,
        file,
        destination,
        label: "7-Zip " + manifest.version,
        minimumBytes: manifest.bytes,
        maximumBytes: manifest.bytes,
        expectedSha256: manifest.sha256,
      });
    const stage = tool + "." + process.pid + ".tmp";
    assertRealGeneratedPath(root, stage);
    await mkdir(join(root, "tools", "7zip"), { recursive: true });
    try {
      await copyFile(destination, stage);
      if (!verified(stage)) throw new Error("7-Zip verification failed");
      await rename(stage, tool);
    } finally {
      await rm(stage, { force: true });
    }
  }
  verifySevenZip(root);
  console.log("[7-Zip] verified " + manifest.version);
}

if (require.main === module)
  prepareSevenZip().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
module.exports = { prepareSevenZip, verifySevenZip };

// @ts-check
const { spawnSync } = require("node:child_process");
const { copyFileSync, existsSync, readdirSync } = require("node:fs");
const { join } = require("node:path");

const libraryName =
  process.platform === "win32" && process.arch === "x64"
    ? "carrot_raster.dll"
    : process.platform === "darwin" && process.arch === "arm64"
      ? "libcarrot_raster.dylib"
      : null;

/** @param {string} root */
function rasterCoreInputs(root) {
  const crate = join(root, "tools", "carrot-raster");
  if (!libraryName || !existsSync(join(crate, "Cargo.toml"))) return [];
  return [
    join(root, "scripts", "stage-raster-core.cjs"),
    join(crate, "Cargo.toml"),
    join(crate, "Cargo.lock"),
    ...readdirSync(join(crate, "src"), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".rs"))
      .map((entry) => join(entry.parentPath, entry.name))
      .sort(),
  ];
}

/**
 * Only source builds use Cargo. The end user's installation is self contained.
 * @param {string} root
 * @param {string} outputDir
 */
function stageRasterCore(root, outputDir) {
  if (!libraryName || !rasterCoreInputs(root).length) return;
  const cwd = join(root, "tools", "carrot-raster");
  const built = spawnSync(
    "cargo",
    ["build", "--release", "--locked", "--offline", "--target-dir", "target"],
    {
      cwd,
      windowsHide: true,
      encoding: "utf8",
    },
  );
  if (
    built.error &&
    "code" in built.error &&
    built.error.code === "ENOENT" &&
    !process.env.CI
  ) {
    console.warn(
      "[raster] Cargo unavailable. Using portable image operations in this build.",
    );
    return;
  }
  if (built.error) throw built.error;
  if (built.status !== 0)
    throw new Error("Raster build failed: " + built.stderr.trim());
  copyFileSync(
    join(cwd, "target", "release", libraryName),
    join(outputDir, libraryName),
  );
}

module.exports = { rasterCoreInputs, stageRasterCore };

// @ts-check
const { existsSync, readdirSync } = require("node:fs");
const { dirname, join } = require("node:path");

function binaryName() {
  return process.platform === "win32" ? "llama-server.exe" : "llama-server";
}

/**
 * @param {string} toolsDir
 * @returns {string[]}
 */
function bundledServerCandidates(toolsDir) {
  const serverBinary = binaryName();
  const rocmTargets = [
    "gfx120X",
    "gfx1151",
    "gfx1150",
    "gfx110X",
    "gfx103X",
    "gfx90a",
    "gfx908",
  ];
  const knownRuntimeDirs = [
    "llama-b12977-metal-arm64",
    "beellama-v0.5.1-metal-arm64",
    "beellama-v0.5.1-hip-radeon",
    "beellama-v0.5.1-cuda13.5",
    "beellama-v0.4.7-cuda12.4",
    ...rocmTargets.map((target) => "lemonade-llama-b1405-rocm-" + target),
    "llama-b12977-vulkan",
    "llama-b12977-cuda13.5",
    "llama-b12977-cuda12.4",
    "llama-b11146-metal-arm64",
    "beellama-v0.4.7-metal-arm64",
    "beellama-v0.4.7-hip-radeon",
    "beellama-v0.4.7-cuda13.3",
    ...rocmTargets.map((target) => "lemonade-llama-b1338-rocm-" + target),
    "llama-b11146-vulkan",
    "llama-b11146-cuda13.4",
    "llama-b11146-cuda12.4",
    "llama-b10621-metal-arm64",
    "beellama-v0.3.1-metal-arm64",
    "llama-b9547-metal-arm64",
    "beellama-v0.3.1-hip-radeon",
    "beellama-v0.2.0-cuda13.1",
    "beellama-v0.2.0-cuda12.4",
    ...rocmTargets.map((target) => "lemonade-llama-b1317-rocm-" + target),
    ...rocmTargets.map((target) => "lemonade-llama-b1316-rocm-" + target),
    ...rocmTargets.map((target) => "lemonade-llama-b1291-rocm-" + target),
    "llama-b9547-vulkan",
    "llama-b9547-cuda13.3",
    "llama-b9547-cuda12.4",
    "llama-b9553-cuda13.3",
    "llama-b9553-cuda12.4",
    "llama-b10621-cuda13.3",
    "llama-b10621-cuda12.4",
    "llama-b10621-vulkan",
    "llama-b9360-cuda13.1",
    "llama-b8833-cuda12.4",
    "llama-b8808-cuda12",
  ];
  const candidates = [
    ...knownRuntimeDirs.map((runtimeDir) =>
      join(toolsDir, runtimeDir, serverBinary),
    ),
    join(toolsDir, serverBinary),
  ];

  for (const runtimeDir of listRuntimeDirs(toolsDir)) {
    candidates.push(join(toolsDir, runtimeDir, serverBinary));
  }

  return uniquePaths(candidates);
}

/** @param {string} serverPath */
function hasCudaBackend(serverPath) {
  const runtimeDir = dirname(serverPath);
  return ["ggml-cuda.dll", "ggml-cuda-cu12.dll", "ggml-cuda-cu13.dll"].some(
    (fileName) => existsSync(join(runtimeDir, fileName)),
  );
}

/** @param {string} serverPath */
function hasRocmBackend(serverPath) {
  const runtimeDir = dirname(serverPath);
  return [
    "ggml-hip.dll",
    "ggml-rocm.dll",
    "libggml-hip.so",
    "libggml-rocm.so",
  ].some((fileName) => existsSync(join(runtimeDir, fileName)));
}

/** @param {string} serverPath */
function hasVulkanBackend(serverPath) {
  const runtimeDir = dirname(serverPath);
  return ["ggml-vulkan.dll", "libggml-vulkan.so"].some((fileName) =>
    existsSync(join(runtimeDir, fileName)),
  );
}

/** @param {string} serverPath */
function hasMetalBackend(serverPath) {
  const runtimeDir = dirname(serverPath);
  return [
    "libggml-metal.dylib",
    "libggml-metal.0.dylib",
    "libggml-metal.1.dylib",
    "ggml-metal.metal",
    "default.metallib",
  ].some((fileName) => existsSync(join(runtimeDir, fileName)));
}

/** @param {string} serverPath */
function hasGpuBackend(serverPath) {
  return (
    hasCudaBackend(serverPath) ||
    hasRocmBackend(serverPath) ||
    hasVulkanBackend(serverPath) ||
    hasMetalBackend(serverPath)
  );
}

/** @param {string} toolsDir */
function resolveBundledServerPath(toolsDir) {
  const candidates = bundledServerCandidates(toolsDir).filter((candidate) =>
    existsSync(candidate),
  );
  return (
    candidates.find((candidate) => hasGpuBackend(candidate)) ??
    candidates[0] ??
    bundledServerCandidates(toolsDir)[0]
  );
}

/**
 * @param {string} toolsDir
 * @returns {string[]}
 */
function listRuntimeDirs(toolsDir) {
  try {
    return readdirSync(toolsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (_error) {
    return [];
  }
}

/**
 * @param {string[]} paths
 * @returns {string[]}
 */
function uniquePaths(paths) {
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const result = [];
  for (const candidate of paths) {
    if (seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    result.push(candidate);
  }
  return result;
}

module.exports = {
  bundledServerCandidates,
  hasCudaBackend,
  hasGpuBackend,
  hasMetalBackend,
  hasRocmBackend,
  hasVulkanBackend,
  resolveBundledServerPath,
};

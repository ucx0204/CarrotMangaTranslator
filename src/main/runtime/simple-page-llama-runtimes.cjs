// @ts-check
const {
  BEELLAMA_HIP_RADEON_ARCHIVE_CONTRACT,
} = require("./model/llama-runtime-archive-policy.cjs");
const {
  SPEED_LLAMA_RUNTIME_CUDA12,
  SPEED_LLAMA_RUNTIME_CUDA13,
  SPEED_LLAMA_RUNTIME_METAL_ARM64,
  SPEED_LLAMA_RUNTIME_VULKAN,
} = require("./model/speed-llama-runtime-contracts.cjs");
const {
  resolveLemonadeLlamaRuntimeRocm,
  resolveSpeedLemonadeLlamaRuntimeRocm,
} = require("./model/lemonade-llama-runtime-contracts.cjs");
// Retain the CUDA 12.4 build for legacy DFlash on older NVIDIA drivers.
const BEELLAMA_LLAMA_RUNTIME_CUDA12 = {
  id: "beellama-v0.4.7-cuda12.4",
  kind: "beellama",
  backend: "cuda",
  dir: "beellama-v0.4.7-cuda12.4",
  archive: "beellama-v0.4.7-bin-win-cuda-12.4-x64.zip",
  url: "https://github.com/Anbeeld/beellama.cpp/releases/download/v0.4.7/beellama-v0.4.7-bin-win-cuda-12.4-x64.zip",
  archives: [
    {
      archive: "beellama-v0.4.7-bin-win-cuda-12.4-x64.zip",
      url: "https://github.com/Anbeeld/beellama.cpp/releases/download/v0.4.7/beellama-v0.4.7-bin-win-cuda-12.4-x64.zip",
      sha256:
        "f3ccc98aaabd06e4e0b8ef26628d486d9e95564ada71efcff9f9a07d2137623a",
      expectedBytes: 1239910667,
    },
    {
      archive: "beellama-v0.4.7-cudart-win-cuda-12.4-x64.zip",
      url: "https://github.com/Anbeeld/beellama.cpp/releases/download/v0.4.7/beellama-v0.4.7-cudart-win-cuda-12.4-x64.zip",
      sha256:
        "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6",
      expectedBytes: 391443627,
    },
  ],
  requiredFiles: [
    "llama-server.exe",
    "llama-server-impl.dll",
    ["ggml-cuda.dll", "ggml-cuda-cu12.dll"],
    ["cublas64_12.dll"],
    ["cublasLt64_12.dll"],
    ["cudart64_12.dll"],
  ],
};

const BEELLAMA_LLAMA_RUNTIME_CUDA13 = {
  id: "beellama-v0.5.1-cuda13.5",
  kind: "beellama",
  backend: "cuda",
  dir: "beellama-v0.5.1-cuda13.5",
  archive: "beellama-v0.5.1-bin-win-cuda-13.5-x64.zip",
  url: "https://github.com/Anbeeld/beellama.cpp/releases/download/v0.5.1/beellama-v0.5.1-bin-win-cuda-13.5-x64.zip",
  archives: [
    {
      archive: "beellama-v0.5.1-bin-win-cuda-13.5-x64.zip",
      url: "https://github.com/Anbeeld/beellama.cpp/releases/download/v0.5.1/beellama-v0.5.1-bin-win-cuda-13.5-x64.zip",
      sha256:
        "1069a0b7467670fe8f049f9b2abf35b2115eb18a7dd212246393e54ecee0bcc7",
      expectedBytes: 742374580,
    },
    {
      archive: "beellama-v0.5.1-cudart-win-cuda-13.5-x64.zip",
      url: "https://github.com/Anbeeld/beellama.cpp/releases/download/v0.5.1/beellama-v0.5.1-cudart-win-cuda-13.5-x64.zip",
      sha256:
        "c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba",
      expectedBytes: 426314199,
    },
  ],
  requiredFiles: [
    "llama-server.exe",
    "llama-server-impl.dll",
    ["ggml-cuda.dll", "ggml-cuda-cu13.dll"],
    ["cublas64_13.dll", "cublas64_12.dll"],
    ["cublasLt64_13.dll", "cublasLt64_12.dll"],
    ["cudart64_13.dll", "cudart64_12.dll"],
  ],
};

const BEELLAMA_LLAMA_RUNTIME_HIP_RADEON = {
  id: BEELLAMA_HIP_RADEON_ARCHIVE_CONTRACT.runtimeId,
  kind: BEELLAMA_HIP_RADEON_ARCHIVE_CONTRACT.runtimeKind,
  backend: BEELLAMA_HIP_RADEON_ARCHIVE_CONTRACT.backend,
  dir: "beellama-v0.5.1-hip-radeon",
  archive: BEELLAMA_HIP_RADEON_ARCHIVE_CONTRACT.archive,
  url: BEELLAMA_HIP_RADEON_ARCHIVE_CONTRACT.url,
  archives: [
    {
      archive: BEELLAMA_HIP_RADEON_ARCHIVE_CONTRACT.archive,
      url: BEELLAMA_HIP_RADEON_ARCHIVE_CONTRACT.url,
      sha256: BEELLAMA_HIP_RADEON_ARCHIVE_CONTRACT.sha256,
      expectedBytes: BEELLAMA_HIP_RADEON_ARCHIVE_CONTRACT.bytes,
    },
  ],
  requiredFiles: [
    "llama-server.exe",
    "llama-server-impl.dll",
    "llama.dll",
    "ggml-hip.dll",
    "rocblas.dll",
    ["libhipblas.dll", "hipblas.dll"],
    "libhipblaslt.dll",
  ],
};

const MAINLINE_LLAMA_RUNTIME_CUDA12 = SPEED_LLAMA_RUNTIME_CUDA12;

const MAINLINE_LLAMA_RUNTIME_CUDA13 = SPEED_LLAMA_RUNTIME_CUDA13;

const MAINLINE_LLAMA_RUNTIME_VULKAN = SPEED_LLAMA_RUNTIME_VULKAN;

const MAINLINE_LLAMA_RUNTIME_METAL_ARM64 = SPEED_LLAMA_RUNTIME_METAL_ARM64;

const BEELLAMA_LLAMA_RUNTIME_METAL_ARM64 = {
  id: "beellama-v0.5.1-metal-arm64",
  kind: "beellama-metal",
  backend: "metal",
  platform: "darwin",
  arch: "arm64",
  dir: "beellama-v0.5.1-metal-arm64",
  archive: "beellama-v0.5.1-bin-macos-arm64.tar.gz",
  url: "https://github.com/Anbeeld/beellama.cpp/releases/download/v0.5.1/beellama-v0.5.1-bin-macos-arm64.tar.gz",
  archives: [
    {
      archive: "beellama-v0.5.1-bin-macos-arm64.tar.gz",
      url: "https://github.com/Anbeeld/beellama.cpp/releases/download/v0.5.1/beellama-v0.5.1-bin-macos-arm64.tar.gz",
      sha256:
        "14bc9a4afd7dd64280d4ac536a3fc81fa360fefcd7e317e4e8b9472debcba583",
      expectedBytes: 13927823,
      type: "tar.gz",
      stripComponents: 1,
    },
  ],
  requiredFiles: [
    "llama-server",
    ["libggml.dylib", "libggml-base.dylib"],
    ["libggml-metal.dylib", "libggml-metal.0.dylib", "libggml-metal.1.dylib"],
    ["libllama.dylib", "libllama.0.dylib", "libllama.1.dylib"],
  ],
};

// Immutable central-directory audit of the pinned Windows runtime archives.
// These are selected output paths after the same flatten/preserve rules used
// by shouldExtractLlamaRuntimeFile. Keeping the exact maxima here lets the
// managed-tools resolver choose a short root before downloading gigabytes.
/** @type {Readonly<Record<string, number>>} */
const WINDOWS_LLAMA_RUNTIME_MAX_RELATIVE_PATH_LENGTH = Object.freeze({
  "beellama-v0.2.0-cuda12.4": 17,
  "beellama-v0.2.0-cuda13.1": 17,
  "beellama-v0.3.1-hip-radeon": 127,
  "llama-b9553-cuda12.4": 28,
  "llama-b9553-cuda13.3": 28,
  "llama-b9547-vulkan": 28,
  "llama-b10621-cuda12.4": 28,
  "llama-b10621-cuda13.3": 28,
  "llama-b10621-vulkan": 28,
  "lemonade-llama-b1291-rocm-gfx103X": 130,
  "lemonade-llama-b1291-rocm-gfx110X": 115,
  "lemonade-llama-b1291-rocm-gfx1150": 123,
  "lemonade-llama-b1291-rocm-gfx1151": 123,
  "lemonade-llama-b1291-rocm-gfx120X": 127,
  "lemonade-llama-b1291-rocm-gfx908": 122,
  "lemonade-llama-b1291-rocm-gfx90a": 137,
  "lemonade-llama-b1317-rocm-gfx103X": 102,
  "lemonade-llama-b1317-rocm-gfx110X": 122,
  "lemonade-llama-b1317-rocm-gfx1150": 122,
  "lemonade-llama-b1317-rocm-gfx1151": 122,
  "lemonade-llama-b1317-rocm-gfx120X": 134,
  "lemonade-llama-b1317-rocm-gfx908": 121,
  "lemonade-llama-b1317-rocm-gfx90a": 137,
  "lemonade-llama-b1316-rocm-gfx103X": 102,
  "lemonade-llama-b1316-rocm-gfx110X": 128,
  "lemonade-llama-b1316-rocm-gfx1150": 128,
  "lemonade-llama-b1316-rocm-gfx1151": 128,
  "lemonade-llama-b1316-rocm-gfx120X": 140,
  "lemonade-llama-b1316-rocm-gfx908": 127,
  "lemonade-llama-b1316-rocm-gfx90a": 137,
  "beellama-v0.4.7-cuda12.4": 28,
  "beellama-v0.4.7-cuda13.3": 28,
  "beellama-v0.4.7-hip-radeon": 127,
  "llama-b11146-cuda12.4": 28,
  "llama-b11146-cuda13.4": 28,
  "llama-b11146-vulkan": 28,
  "llama-b11146-cpu-x64": 28,
  "lemonade-llama-b1338-rocm-gfx103X": 102,
  "lemonade-llama-b1338-rocm-gfx1150": 122,
  "lemonade-llama-b1338-rocm-gfx110X": 122,
  "lemonade-llama-b1338-rocm-gfx1151": 122,
  "lemonade-llama-b1338-rocm-gfx908": 121,
  "lemonade-llama-b1338-rocm-gfx90a": 137,
  "lemonade-llama-b1338-rocm-gfx120X": 134,
  "beellama-v0.5.1-cuda13.5": 28,
  "beellama-v0.5.1-hip-radeon": 127,
  "llama-b12977-cuda12.4": 28,
  "llama-b12977-cuda13.5": 28,
  "llama-b12977-vulkan": 28,
  "llama-b12977-cpu-x64": 28,
  "lemonade-llama-b1405-rocm-gfx103X": 102,
  "lemonade-llama-b1405-rocm-gfx1150": 141,
  "lemonade-llama-b1405-rocm-gfx110X": 122,
  "lemonade-llama-b1405-rocm-gfx1151": 141,
  "lemonade-llama-b1405-rocm-gfx908": 121,
  "lemonade-llama-b1405-rocm-gfx90a": 137,
  "lemonade-llama-b1405-rocm-gfx120X": 134,
});

const LLAMA_RUNTIME_MARKER_FILE = ".mgt-runtime.json";
const LLAMA_RUNTIME_FILES = new Set([
  "LICENSE",
  "llama-cli",
  "llama-server",
  "llama-server.exe",
  "rpc-server.exe",
]);

/**
 * @param {string} fileName
 * @param {string} [relativePath]
 * @returns {boolean}
 */
function shouldExtractLlamaRuntimeFile(fileName, relativePath = fileName) {
  const normalizedRelativePath = String(relativePath ?? fileName ?? "")
    .replace(/\\/g, "/")
    .toLowerCase();
  if (
    (normalizedRelativePath.startsWith("rocblas/") ||
      normalizedRelativePath.startsWith("hipblaslt/")) &&
    /\.(?:dat|co|hsaco)$/i.test(normalizedRelativePath)
  ) {
    return true;
  }
  return (
    LLAMA_RUNTIME_FILES.has(fileName) ||
    /\.(?:dll|so|dylib|metal|metallib)$/i.test(String(fileName ?? ""))
  );
}

/** @param {{ id?: unknown; requiredFiles?: Array<string | string[]> } | null | undefined} runtime */
function resolveWindowsLlamaRuntimeMaxRelativePathLength(runtime) {
  const pinnedMaximum =
    WINDOWS_LLAMA_RUNTIME_MAX_RELATIVE_PATH_LENGTH[String(runtime?.id || "")];
  if (pinnedMaximum) return pinnedMaximum;
  const requiredFiles = Array.isArray(runtime?.requiredFiles)
    ? runtime.requiredFiles.flatMap((entry) =>
        Array.isArray(entry) ? entry : [entry],
      )
    : [];
  return Math.max(
    255,
    LLAMA_RUNTIME_MARKER_FILE.length,
    ...requiredFiles.map((fileName) => String(fileName).length),
  );
}

module.exports = {
  BEELLAMA_LLAMA_RUNTIME_CUDA12,
  BEELLAMA_LLAMA_RUNTIME_CUDA13,
  BEELLAMA_LLAMA_RUNTIME_HIP_RADEON,
  BEELLAMA_LLAMA_RUNTIME_METAL_ARM64,
  LLAMA_RUNTIME_MARKER_FILE,
  MAINLINE_LLAMA_RUNTIME_CUDA12,
  MAINLINE_LLAMA_RUNTIME_CUDA13,
  MAINLINE_LLAMA_RUNTIME_VULKAN,
  MAINLINE_LLAMA_RUNTIME_METAL_ARM64,
  SPEED_LLAMA_RUNTIME_CUDA12,
  SPEED_LLAMA_RUNTIME_CUDA13,
  SPEED_LLAMA_RUNTIME_VULKAN,
  SPEED_LLAMA_RUNTIME_METAL_ARM64,
  resolveLemonadeLlamaRuntimeRocm,
  resolveSpeedLemonadeLlamaRuntimeRocm,
  resolveWindowsLlamaRuntimeMaxRelativePathLength,
  shouldExtractLlamaRuntimeFile,
};

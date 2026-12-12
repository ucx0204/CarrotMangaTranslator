// @ts-check

// Both model families use audited b1405 assets; gfx103X has no hipBLASLt kernel subtree.
const LEMONADE_CONTRACT = Object.freeze({
  release: "b1405",
  hipblasltKernelExemptTargets: Object.freeze(["gfx103X"]),
  sha256ByTarget: Object.freeze({
    gfx103X: "9bf5bf002667d5c24d82bbe4a3fa8aa907d6d28a818b5c7e72d4042f1c8c3981",
    gfx1150: "33f3ec557df10c7baafd3d9c4f177b6d3dbcbe5bf9fdc6b09736044a2186d9d2",
    gfx110X: "c9c49efda72dc79c01372c4c28ebae2c05f6a1bfbdaad1c02dad0aaf802c467a",
    gfx1151: "b098bc316944c0880f6dc429ca03addd971f2772053b4c1d75d161231d99b105",
    gfx908: "7246e46c3bb289e92843d9dfdcf634933e7f43be0cebaeb4998ba5ac913d270c",
    gfx90a: "8d8b1ff3c4cb4cadb328b5f18fbc78e949337bc2eb7702e252be9b2eb6b53b15",
    gfx120X: "0beed5b90a086dd475be20b92a2e0ced2294d9caa45f3868fbc34a6e1cb18272",
  }),
  bytesByTarget: Object.freeze({
    gfx103X: 537734007,
    gfx1150: 200660045,
    gfx110X: 559350354,
    gfx1151: 203857901,
    gfx908: 235661881,
    gfx90a: 346934909,
    gfx120X: 698427411,
  }),
});

/** @param {unknown} target */
function resolveLemonadeLlamaRuntimeRocm(target) {
  return resolvePinnedLemonadeRuntime(target, LEMONADE_CONTRACT);
}

/** @param {unknown} target */
function resolveSpeedLemonadeLlamaRuntimeRocm(target) {
  return resolvePinnedLemonadeRuntime(target, LEMONADE_CONTRACT);
}

/**
 * @param {unknown} target
 * @param {{ release: string; hipblasltKernelExemptTargets: readonly string[]; sha256ByTarget: Readonly<Record<string, string>>; bytesByTarget: Readonly<Record<string, number>> }} contract
 */
function resolvePinnedLemonadeRuntime(target, contract) {
  const normalized = String(target || "").trim();
  if (!normalized) throw new Error("AMD ROCm GPU target is required.");
  const sha256 = contract.sha256ByTarget[normalized];
  const expectedBytes = contract.bytesByTarget[normalized];
  if (!sha256 || !expectedBytes) {
    throw new Error(
      `No pinned llama ROCm runtime exists for target: ${normalized}`,
    );
  }
  const archive = `llama-${contract.release}-windows-rocm-${normalized}-x64.zip`;
  const baseUrl = `https://github.com/lemonade-sdk/llamacpp-rocm/releases/download/${contract.release}`;
  return {
    id: `lemonade-llama-${contract.release}-rocm-${normalized}`,
    kind: "lemonade-rocm",
    backend: "rocm",
    dir: `lemonade-llama-${contract.release}-rocm-${normalized}`,
    archive,
    url: `${baseUrl}/${archive}`,
    archives: [
      { archive, url: `${baseUrl}/${archive}`, sha256, expectedBytes },
    ],
    requiresHipblasltKernels:
      !contract.hipblasltKernelExemptTargets.includes(normalized),
    requiredFiles: [
      "llama-server.exe",
      ["llama-server-impl.dll", "llama.dll"],
      ["amdhip64.dll", "amdhip64_7.dll"],
      ["ggml-hip.dll", "ggml-rocm.dll", "libggml-hip.so", "libggml-rocm.so"],
      "hipblas.dll",
      "rocblas.dll",
    ],
  };
}

module.exports = {
  resolveLemonadeLlamaRuntimeRocm,
  resolveSpeedLemonadeLlamaRuntimeRocm,
};

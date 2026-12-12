// @ts-check

// llama.cpp v1.1.1 and its official binary tag b12977 resolve to the same
// commit. Keep CUDA 12.4 for older NVIDIA GPUs/drivers; CUDA 13.5 is a
// separate profile. New immutable directories never replace cached binaries.
const SPEED_LLAMA_RUNTIME_CUDA12 = {
  id: "llama-b12977-cuda12.4",
  kind: "mainline",
  backend: "cuda",
  dir: "llama-b12977-cuda12.4",
  archive: "llama-b12977-bin-win-cuda-12.4-x64.zip",
  url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip",
  archives: [
    {
      archive: "llama-b12977-bin-win-cuda-12.4-x64.zip",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cuda-12.4-x64.zip",
      sha256:
        "0a95aeee1a1289fb88b982f40885d9a404a5d924d127c8f8b75e6242a24a9591",
      expectedBytes: 375547503,
    },
    {
      archive: "cudart-llama-bin-win-cuda-12.4-x64.zip",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/cudart-llama-bin-win-cuda-12.4-x64.zip",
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

const SPEED_LLAMA_RUNTIME_CUDA13 = {
  id: "llama-b12977-cuda13.5",
  kind: "mainline",
  backend: "cuda",
  dir: "llama-b12977-cuda13.5",
  archive: "llama-b12977-bin-win-cuda-13.5-x64.zip",
  url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cuda-13.5-x64.zip",
  archives: [
    {
      archive: "llama-b12977-bin-win-cuda-13.5-x64.zip",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cuda-13.5-x64.zip",
      sha256:
        "9498ee96fc0f1864422d0d9cc82edb0d5e604e3dc1b4dc80560d356a5d623a6e",
      expectedBytes: 234761095,
    },
    {
      archive: "cudart-llama-bin-win-cuda-13.5-x64.zip",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/cudart-llama-bin-win-cuda-13.5-x64.zip",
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

const SPEED_LLAMA_RUNTIME_VULKAN = {
  id: "llama-b12977-vulkan",
  kind: "mainline",
  backend: "vulkan",
  dir: "llama-b12977-vulkan",
  archive: "llama-b12977-bin-win-vulkan-x64.zip",
  url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-vulkan-x64.zip",
  archives: [
    {
      archive: "llama-b12977-bin-win-vulkan-x64.zip",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-vulkan-x64.zip",
      sha256:
        "7eb25d19b6279242eadcd6bca45a1ffb2660b7de7fe074014ae6e2dc739c511f",
      expectedBytes: 38599391,
    },
  ],
  requiredFiles: [
    "llama-server.exe",
    "llama-server-impl.dll",
    ["ggml-vulkan.dll", "libggml-vulkan.so"],
  ],
};

const SPEED_LLAMA_RUNTIME_METAL_ARM64 = {
  id: "llama-b12977-metal-arm64",
  kind: "mainline-metal",
  backend: "metal",
  platform: "darwin",
  arch: "arm64",
  dir: "llama-b12977-metal-arm64",
  archive: "llama-b12977-bin-macos-arm64.tar.gz",
  url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-macos-arm64.tar.gz",
  archives: [
    {
      archive: "llama-b12977-bin-macos-arm64.tar.gz",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-macos-arm64.tar.gz",
      sha256:
        "3eca6041c3a4e1a42c56136c34b88c55f5dc52028b8947f3e688548de1d7b1c9",
      expectedBytes: 17066377,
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

const SPEED_LLAMA_RUNTIME_CPU = {
  id: "llama-b12977-cpu-x64",
  kind: "mainline",
  backend: "cpu",
  dir: "llama-b12977-cpu-x64",
  archives: [
    {
      archive: "llama-b12977-bin-win-cpu-x64.zip",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cpu-x64.zip",
      sha256:
        "1c61e1b217253870cd32b1f8b066c8d9873776b30a3f26720f33468361dd78f8",
      expectedBytes: 25598865,
    },
  ],
  requiredFiles: ["llama-server.exe", "llama-server-impl.dll", "ggml-base.dll"],
};

module.exports = {
  SPEED_LLAMA_RUNTIME_CPU,
  SPEED_LLAMA_RUNTIME_CUDA12,
  SPEED_LLAMA_RUNTIME_CUDA13,
  SPEED_LLAMA_RUNTIME_METAL_ARM64,
  SPEED_LLAMA_RUNTIME_VULKAN,
};

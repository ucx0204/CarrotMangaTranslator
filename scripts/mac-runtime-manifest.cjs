// @ts-check

const MAC_RUNTIME_MANIFEST = Object.freeze({
  platform: "darwin",
  arch: "arm64",
  minimumSystemVersion: "14.0",
  python: Object.freeze({
    version: "3.12.16",
    build: "20261211",
    archive:
      "cpython-3.12.16+20261211-aarch64-apple-darwin-install_only.tar.gz",
    url: "https://github.com/astral-sh/python-build-standalone/releases/download/20261211/cpython-3.12.16%2B20261211-aarch64-apple-darwin-install_only.tar.gz",
    sha256: "d23c2f686408b109ed02e3ad3aa23cbd7dcc2da2cc98b52a7992f1b368a74d97",
  }),
  ocrPackages: Object.freeze([
    "paddlepaddle==3.3.1",
    "paddleocr[doc-parser]==3.8.0",
  ]),
  ocrRequirements: Object.freeze({
    file: "requirements-mac-arm64.lock",
    sha256: "13852138fb520ecb8141ec34ebc0f55e1649cdbd36599153082795c0bf32873f",
    packageCount: 101,
    pythonVersion: "3.12",
    platform: "macosx_14_0_arm64",
  }),
  llamaRuntimes: Object.freeze([
    Object.freeze({
      id: "llama-b12977-metal-arm64",
      archive: "llama-b12977-bin-macos-arm64.tar.gz",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-macos-arm64.tar.gz",
      sha256:
        "3eca6041c3a4e1a42c56136c34b88c55f5dc52028b8947f3e688548de1d7b1c9",
    }),
    Object.freeze({
      id: "beellama-v0.5.1-metal-arm64",
      archive: "beellama-v0.5.1-bin-macos-arm64.tar.gz",
      url: "https://github.com/Anbeeld/beellama.cpp/releases/download/v0.5.1/beellama-v0.5.1-bin-macos-arm64.tar.gz",
      sha256:
        "14bc9a4afd7dd64280d4ac536a3fc81fa360fefcd7e317e4e8b9472debcba583",
    }),
  ]),
});

module.exports = { MAC_RUNTIME_MANIFEST };

"use strict";

const BUBBLE_FIT_GATE_BENCHMARK_RUNTIME_PINS = Object.freeze({
  packageName: "onnxruntime-web",
  packageVersion: "1.31.1",
  entry: Object.freeze({
    file: "ort.node.min.js",
    sha256: "c42472bfa6c72844228246c58be7f2f11cafb8f3fa1b7ddf366bc9318cb1da89",
    sizeBytes: 29279,
  }),
  wasmModule: Object.freeze({
    file: "ort-wasm-simd-threaded.mjs",
    sha256: "30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3",
    sizeBytes: 24738,
  }),
  wasmBinary: Object.freeze({
    file: "ort-wasm-simd-threaded.wasm",
    sha256: "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",
    sizeBytes: 14848852,
  }),
});

module.exports = { BUBBLE_FIT_GATE_BENCHMARK_RUNTIME_PINS };

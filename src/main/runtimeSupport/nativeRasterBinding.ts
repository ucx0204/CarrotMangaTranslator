import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { loadRuntimeModuleFromDirectory } from "../runtimeModuleLoader";

type NativeRaster = {
  chapterBlocks?: (
    source: Uint8Array,
    bytes: number,
    slots: Uint32Array,
    capacity: number,
  ) => number;
  bytePlanes: (
    source: Uint8Array,
    output: Uint8Array,
    bytes: number,
    inverse: number,
  ) => number;
  letteringGray: (
    source: Uint8Array,
    bytes: number,
    stride: number,
    width: number,
    output: Uint8Array,
    pixels: number,
  ) => number;
  patternSamples: (
    source: Uint8Array,
    bytes: number,
    stride: number,
    width: number,
    step: number,
    grid: Float32Array,
    pixels: number,
    samples: Float64Array,
    count: number,
    histogram: Uint32Array,
    bins: number,
  ) => number;
  patternInk: (
    source: Uint8Array,
    bytes: number,
    stride: number,
    width: number,
    grid: Float32Array,
    mask: Uint8Array,
    pixels: number,
    limits: Float64Array,
    size: number,
  ) => number;
  colorScanlines: (
    source: Uint8Array,
    sourceLength: number,
    output: Uint8Array,
    outputLength: number,
    width: number,
    channels: number,
  ) => number;
  rgbaScanlines: (
    source: Uint8Array,
    sourceLength: number,
    output: Uint8Array,
    outputLength: number,
    width: number,
  ) => number;
  scanlines: (
    source: Uint8Array,
    sourceLength: number,
    output: Uint8Array,
    outputLength: number,
    width: number,
    decode: number,
  ) => number;
  distance: (
    mask: Uint8Array,
    target: Uint16Array,
    length: number,
    width: number,
    inverse: number,
  ) => number;
  maskDistance: (
    mask: Uint8Array,
    target: Float32Array,
    length: number,
    width: number,
  ) => number;
  disk: (
    mask: Uint8Array,
    target: Uint8Array,
    length: number,
    width: number,
    radius: number,
  ) => number;
  difference: (
    before: Uint8Array,
    after: Uint8Array,
    target: Uint8Array,
    length: number,
  ) => number;
};
type NativeFfi = typeof import("koffi", {
  with: { "resolution-mode": "import" },
});

// The only native entry point is the app's own build output. Neither a
// library directory nor a model download is a candidate for loading code.
function rasterBinary() {
  return process.platform === "win32" && process.arch === "x64"
    ? "carrot_raster.dll"
    : process.platform === "darwin" && process.arch === "arm64"
      ? "libcarrot_raster.dylib"
      : undefined;
}

function connectNativeRaster(): NativeRaster | null {
  const binary = rasterBinary();
  if (!binary) return null;
  // Node workers and ELECTRON_RUN_AS_NODE have no Electron app singleton.
  // Resolve from the compiled module, including in unpacked ASAR workers.
  const root = join(__dirname, "../../..");
  const packaged = ["app.asar", "app.asar.unpacked"].includes(basename(root));
  const runtime = packaged
    ? join(root, "../app-runtime")
    : join(__dirname, "../../app-runtime");
  const file = join(runtime, binary);
  if (!existsSync(file)) return null;
  const ffi = (
    packaged || existsSync(join(runtime, "koffi.node"))
      ? loadRuntimeModuleFromDirectory(runtime, "nativeFfi")
      : require("koffi")
  ) as NativeFfi;
  const lib = ffi.load(file);
  try {
    const abi = lib.func("uint32_t carrot_raster_abi(void)")();
    if (abi !== 7 && abi !== 8)
      throw new Error("Unsupported Carrot raster ABI");
    return {
      // ABI 7 has the same pixel kernels, but no chapter indexer.
      chapterBlocks:
        abi === 8
          ? lib.func(
              "uint32_t carrot_chapter_blocks(const uint8_t *, size_t, uint32_t *, size_t)",
            )
          : undefined,
      bytePlanes: lib.func(
        "uint32_t carrot_byte_planes(const uint8_t *, uint8_t *, size_t, uint32_t)",
      ),
      letteringGray: lib.func(
        "uint32_t carrot_lettering_gray(const uint8_t *, size_t, size_t, size_t, uint8_t *, size_t)",
      ),
      patternSamples: lib.func(
        "uint32_t carrot_pattern_samples(const uint8_t *, size_t, size_t, size_t, size_t, float *, size_t, double *, size_t, uint32_t *, size_t)",
      ),
      patternInk: lib.func(
        "int32_t carrot_pattern_ink(const uint8_t *, size_t, size_t, size_t, const float *, uint8_t *, size_t, const double *, size_t)",
      ),
      colorScanlines: lib.func(
        "uint32_t carrot_color_scanlines(const uint8_t *, size_t, uint8_t *, size_t, size_t, uint32_t)",
      ),
      rgbaScanlines: lib.func(
        "uint32_t carrot_rgba_scanlines(const uint8_t *, size_t, uint8_t *, size_t, size_t)",
      ),
      scanlines: lib.func(
        "uint32_t carrot_mask_scanlines(const uint8_t *, size_t, uint8_t *, size_t, size_t, uint32_t)",
      ),
      distance: lib.func(
        "uint32_t carrot_ink_distances(const uint8_t *, uint16_t *, size_t, size_t, uint32_t)",
      ),
      maskDistance: lib.func(
        "uint32_t carrot_mask_distances(const uint8_t *, float *, size_t, size_t)",
      ),
      disk: lib.func(
        "uint32_t carrot_dilate_disk(const uint8_t *, uint8_t *, size_t, size_t, size_t)",
      ),
      difference: lib.func(
        "uint32_t carrot_bitmap_difference(const uint8_t *, const uint8_t *, uint8_t *, size_t)",
      ),
    };
  } catch (error) {
    lib.unload();
    throw error;
  }
}

// Koffi calls are synchronous. Never give Rust an aliased, resizable or
// concurrently writable view. All operations fill preallocated JS memory.
export function isPrivateView(view: Uint8Array | Uint16Array | Float32Array) {
  const memory = view.buffer;
  return (
    memory instanceof ArrayBuffer &&
    !("resizable" in memory && memory.resizable)
  );
}

export function separate(
  source: Uint8Array,
  output: Uint8Array | Uint16Array | Float32Array,
) {
  return (
    source instanceof Uint8Array &&
    isPrivateView(source) &&
    source.buffer !== output.buffer
  );
}

export function eligibleGrid(
  mask: Uint8Array,
  width: number,
  output: Uint8Array | Uint16Array | Float32Array,
) {
  const n = mask.length;
  return (
    !rasterDisabled() &&
    n >= 1024 &&
    n === output.length &&
    Number.isSafeInteger(width) &&
    width > 0 &&
    n % width === 0 &&
    isPrivateView(output) &&
    separate(mask, output)
  );
}

let raster: NativeRaster | undefined | null;
export function rasterDisabled() {
  return raster === null;
}

export function acquireRaster() {
  if (raster === undefined) {
    try {
      raster = connectNativeRaster();
    } catch (error) {
      disableRaster(error);
    }
  }
  return raster;
}

export function disableRaster(error: unknown) {
  raster = null;
  process.emitWarning("Using the portable image operations.", {
    code: "CARROT_RASTER_LOAD",
    detail: error instanceof Error ? error.message : String(error),
  });
  return false;
}

// A failed index scan only affects list loading. Preserve all pixel kernels
// for existing workers and new editor operations in this process.
export function disableChapterScan(runtime: NativeRaster, error: unknown) {
  delete runtime.chapterBlocks;
  process.emitWarning("Reading full chapter records for the library list.", {
    code: "CARROT_CHAPTER_INDEX",
    detail: error instanceof Error ? error.message : String(error),
  });
}

import { bindRasterStages } from "./nativeRasterStages";
import type { NativeRasterBase } from "./nativeRasterBase";
import type { NativeRasterKernels } from "./nativeRasterKernels";
import type { NativeRasterExtended } from "./nativeRasterExtended";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { loadRuntimeModuleFromDirectory } from "../runtimeModuleLoader";

type NativeRaster = NativeRasterBase &
  NativeRasterExtended &
  NativeRasterKernels &
  ReturnType<typeof bindRasterStages>;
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

function analysisRaster(
  lib: ReturnType<NativeFfi["load"]>,
): NativeRasterKernels {
  return {
    fitRegistration: lib.func(
      "uint32_t carrot_fit_registration(const float *, const float *, size_t, size_t, const uint32_t *, size_t, const uint8_t *, size_t, double *, size_t)",
    ),
    compositeRegistered: lib.func(
      "uint32_t carrot_composite_registered(uint8_t *, size_t, const uint8_t *, size_t, const uint32_t *, size_t, const double *, size_t, const uint8_t *, size_t, const double *, size_t)",
    ),
    ownershipField: lib.func(
      "int32_t carrot_ownership_field(const float *, size_t, size_t, const double *, size_t, float *, double *, size_t)",
    ),
    partitionMask: lib.func(
      "int32_t carrot_partition_mask(const uint8_t *, uint8_t *, size_t, size_t, const double *, size_t, const float *, size_t, const double *, size_t)",
    ),
    layoutMask: lib.func(
      "uint32_t carrot_layout_mask(const float *, size_t, size_t, double, double, float *, size_t)",
    ),
    clipLogits: lib.func(
      "uint32_t carrot_clip_logits(float *, size_t, size_t, double, double, double, double)",
    ),
    claimLogits: lib.func(
      "uint32_t carrot_claim_logits(float *, uint8_t *, size_t)",
    ),
    mergeLogits: lib.func(
      "uint32_t carrot_merge_logits(float *, const float *, size_t)",
    ),
    losslessCut: lib.func(
      "int32_t carrot_lossless_cut(const uint8_t *, const uint8_t *, const uint8_t *, size_t, const double *, size_t, double *, size_t)",
    ),
    detectionMask: lib.func(
      "int32_t carrot_detection_mask(const float *, uint8_t *, size_t, size_t, double, double, uint32_t *, size_t)",
    ),
    maskProfile: lib.func(
      "uint32_t carrot_mask_profile(const uint8_t *, size_t, size_t, double *, size_t)",
    ),
    maskIntersection: lib.func(
      "int32_t carrot_mask_intersection(const uint8_t *, const uint8_t *, size_t)",
    ),
    maskUnion: lib.func(
      "uint32_t carrot_mask_union(const uint8_t *, uint8_t *, size_t)",
    ),
    expressionCells: lib.func(
      "uint32_t carrot_expression_cells(const int32_t *, size_t, size_t, const uint32_t *, size_t, float *, size_t)",
    ),
    textureCells: lib.func(
      "uint32_t carrot_texture_cells(const uint8_t *, size_t, size_t, uint32_t, const uint32_t *, size_t, float *, size_t)",
    ),
    alignInk: lib.func(
      "int32_t carrot_align_ink(const uint8_t *, uint8_t *, size_t, size_t, double)",
    ),
    growAlpha: lib.func(
      "uint32_t carrot_grow_alpha(const uint8_t *, uint8_t *, size_t, size_t, size_t)",
    ),
    followInk: lib.func(
      "uint32_t carrot_follow_ink(const uint8_t *, const uint8_t *, uint8_t *, size_t, size_t, double)",
    ),
    glyphSupport: lib.func(
      "int32_t carrot_glyph_support(const uint8_t *, size_t, size_t, const double *, size_t, float *, size_t)",
    ),
    balloonFlood: lib.func(
      "uint32_t carrot_balloon_flood(const uint8_t *, size_t, size_t, const uint32_t *, size_t, const double *, size_t, uint8_t *, size_t, double *, size_t)",
    ),
    poissonPlan: lib.func(
      "uint32_t carrot_poisson_plan(const int32_t *, size_t, size_t, int32_t *, size_t)",
    ),
    poissonStep: lib.func(
      "int32_t carrot_poisson_step(const int32_t *, size_t, float *, const float *, size_t)",
    ),
    printedKeyline: lib.func(
      "int32_t carrot_printed_keyline(const uint8_t *, const float *, uint8_t *, size_t, size_t, uint32_t)",
    ),
    flatDialogue: lib.func(
      "int32_t carrot_flat_dialogue(const uint8_t *, size_t, const uint32_t *, size_t, uint8_t *, size_t, uint8_t *, size_t)",
    ),
  };
}

function extendedRaster(
  lib: ReturnType<NativeFfi["load"]>,
): NativeRasterExtended {
  return {
    fitPaper: lib.func(
      "int32_t carrot_fit_paper(const uint8_t *, size_t, size_t, size_t, size_t, size_t, size_t, size_t, uint8_t *, size_t, uint8_t *, size_t, double *, size_t)",
    ),
    printedPigment: lib.func(
      "int32_t carrot_printed_pigment(const uint8_t *, size_t, size_t, uint8_t *)",
    ),
    projectMask: lib.func(
      "uint32_t carrot_project_mask(const uint8_t *, size_t, uint8_t *, size_t, const uint32_t *, size_t)",
    ),
    maskBounds: lib.func(
      "int32_t carrot_mask_bounds(const uint8_t *, size_t, size_t, uint32_t *, size_t)",
    ),
    instanceMask: lib.func(
      "int32_t carrot_instance_mask(const float *, size_t, uint8_t *, size_t, const uint32_t *, size_t)",
    ),
    alphaPlan: lib.func(
      "int32_t carrot_alpha_plan(size_t, size_t, const uint32_t *, size_t, uint32_t *, size_t)",
    ),
    alphaLayer: lib.func(
      "uint32_t carrot_alpha_layer(const uint32_t *, size_t, const uint32_t *, size_t, float *, size_t, const uint8_t *, size_t, const uint8_t *, size_t, const uint8_t *, size_t)",
    ),
    blendSparse: lib.func(
      "uint32_t carrot_blend_sparse(uint8_t *, const uint8_t *, size_t, size_t, const uint32_t *, size_t, const float *, size_t, const uint8_t *, size_t)",
    ),
    blendBinary: lib.func(
      "uint32_t carrot_blend_binary(uint8_t *, const uint8_t *, size_t, const uint8_t *, size_t)",
    ),
    blendPatch: lib.func(
      "uint32_t carrot_blend_patch(uint8_t *, size_t, const uint8_t *, size_t, const uint8_t *, size_t, const uint8_t *, size_t, const uint32_t *, size_t)",
    ),
    square: lib.func(
      "uint32_t carrot_dilate_square(const uint8_t *, uint8_t *, size_t, size_t, size_t)",
    ),
    detectorInput: lib.func(
      "uint32_t carrot_detector_input(const uint8_t *, size_t, float *, size_t, const uint32_t *, size_t, size_t, size_t)",
    ),
    fontInk: lib.func(
      "int32_t carrot_font_ink(const uint8_t *, size_t, size_t, uint32_t, uint8_t *, int32_t *, size_t, uint32_t *, size_t)",
    ),
    fontMorphology: lib.func(
      "uint32_t carrot_font_morphology(const uint8_t *, size_t, size_t, double *, size_t)",
    ),
    fontForeground: lib.func(
      "int32_t carrot_font_foreground(const uint8_t *, size_t, size_t, uint8_t *, size_t)",
    ),
    fontView: lib.func(
      "uint32_t carrot_font_view(const uint8_t *, size_t, size_t, const double *, size_t, float *, size_t)",
    ),
    balloonMask: lib.func(
      "uint32_t carrot_balloon_mask(const uint8_t *, uint8_t *, size_t, size_t, uint32_t)",
    ),
    balloonDistances: lib.func(
      "uint32_t carrot_balloon_distances(const uint8_t *, float *, size_t, size_t)",
    ),
    fontCore: lib.func(
      "uint32_t carrot_font_core(const uint8_t *, size_t, size_t, size_t, uint8_t *, size_t, uint32_t *, size_t)",
    ),
    maskComponents: lib.func(
      "int32_t carrot_mask_components(const uint8_t *, size_t, size_t, uint32_t, size_t, uint32_t *, size_t)",
    ),
    printedGlyphs: lib.func(
      "int32_t carrot_printed_glyphs(const uint8_t *, size_t, size_t, size_t, const uint8_t *, size_t, size_t, uint32_t *, size_t)",
    ),
  };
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
    if (![7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].includes(abi))
      throw new Error("Unsupported Carrot raster ABI");
    return {
      ...(abi >= 10
        ? bindRasterStages(lib, abi, disableRaster, isPrivateView)
        : {}),
      ...(abi >= 9 ? { ...extendedRaster(lib), ...analysisRaster(lib) } : {}),
      // ABI 7 has the same pixel kernels, but no chapter indexer.
      chapterBlocks:
        abi >= 8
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
export function isPrivateView(
  view:
    | Float64Array
    | Int32Array
    | Uint32Array
    | Uint8Array
    | Uint16Array
    | Float32Array,
) {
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

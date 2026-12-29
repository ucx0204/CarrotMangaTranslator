import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { loadRuntimeModuleFromDirectory } from "../runtimeModuleLoader";

type NativeRaster = {
  distance: (
    mask: Uint8Array,
    target: Uint16Array,
    length: number,
    width: number,
    inverse: number,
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
function connect(): NativeRaster | null {
  const binary =
    process.platform === "win32" && process.arch === "x64"
      ? "carrot_raster.dll"
      : process.platform === "darwin" && process.arch === "arm64"
        ? "libcarrot_raster.dylib"
        : undefined;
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
  if (lib.func("uint32_t carrot_raster_abi(void)")() !== 1) {
    lib.unload();
    throw new Error("Unsupported Carrot raster ABI");
  }
  return {
    distance: lib.func(
      "uint32_t carrot_ink_distances(const uint8_t *, uint16_t *, size_t, size_t, uint32_t)",
    ),
    difference: lib.func(
      "uint32_t carrot_bitmap_difference(const uint8_t *, const uint8_t *, uint8_t *, size_t)",
    ),
  };
}

// Koffi calls are synchronous. Never give Rust an aliased, resizable or
// concurrently writable view. Both operations fill preallocated JS memory.
function local(view: Uint8Array | Uint16Array) {
  const memory = view.buffer;
  return (
    memory instanceof ArrayBuffer &&
    !("resizable" in memory && memory.resizable)
  );
}

let raster: NativeRaster | undefined | null;
function binding() {
  if (raster === undefined) raster = connect();
  return raster;
}

function separate(source: Uint8Array, output: Uint8Array | Uint16Array) {
  return (
    source instanceof Uint8Array &&
    local(source) &&
    source.buffer !== output.buffer
  );
}

function disable(error: unknown) {
  raster = null;
  process.emitWarning("Using the portable image operations.", {
    code: "CARROT_RASTER_LOAD",
    detail: error instanceof Error ? error.message : String(error),
  });
  return false;
}

export function tryInkDistances(
  mask: Uint8Array,
  width: number,
  output: Uint16Array,
  inside: boolean,
) {
  const n = mask.length;
  if (
    raster === null ||
    n < 1024 ||
    n !== output.length ||
    !Number.isSafeInteger(width) ||
    width <= 0 ||
    n % width ||
    !(output instanceof Uint16Array) ||
    !local(output) ||
    !separate(mask, output)
  )
    return false;
  try {
    return binding()?.distance(mask, output, n, width, Number(inside)) === 1;
  } catch (error) {
    return disable(error);
  }
}

export function tryBitmapDifference(
  before: Buffer,
  after: Buffer,
  mask: Uint8Array,
) {
  const n = mask.length;
  if (
    raster === null ||
    n < 16384 ||
    before.length < n * 4 ||
    after.length < n * 4 ||
    !(mask instanceof Uint8Array) ||
    !local(mask) ||
    !separate(before, mask) ||
    !separate(after, mask)
  )
    return false;
  try {
    return binding()?.difference(before, after, mask, n) === 1;
  } catch (error) {
    return disable(error);
  }
}

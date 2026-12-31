const { readdirSync } = require("node:fs");
const { dirname, resolve } = require("node:path");
const { Worker: NodeWorker } = require("node:worker_threads");

const EXPECTED_BACKENDS =
  process.platform === "win32" ? ["cpu", "dml"] : ["cpu"];

/**
 * Loads the native runtime from app.asar and verifies that the packaged
 * target binary exposes the expected execution providers and that the font
 * proxy resolves the same staged runtime both on the main thread and worker.
 *
 * @param {string} runtimeEntryPath
 * @param {string} nativeRuntimeModulePath
 * @param {string} crossScriptProxyModulePath
 * @param {{ log?: (message: string) => void }} [options]
 */
async function smokePackagedOnnxNodeRuntime(
  runtimeEntryPath,
  nativeRuntimeModulePath,
  crossScriptProxyModulePath,
  options = {},
) {
  if (
    !runtimeEntryPath ||
    !nativeRuntimeModulePath ||
    !crossScriptProxyModulePath
  ) {
    throw new Error(
      "Packaged onnxruntime-node entry, shared loader, and font proxy module paths are required.",
    );
  }
  const packagedDistFiles = readdirSync(dirname(runtimeEntryPath)).sort();
  if (!packagedDistFiles.includes("index.js")) {
    throw new Error(
      `Packaged onnxruntime-node entry is missing: ${packagedDistFiles.join(", ")}`,
    );
  }
  /**
   * @type {{
   *   env?: { versions?: { node?: string } };
   *   listSupportedBackends: () => { name: string; bundled: boolean }[];
   * }}
   */
  const ort = require(runtimeEntryPath);
  if (ort.env?.versions?.node !== "1.31.1") {
    throw new Error(
      `Unexpected packaged onnxruntime-node version: ${String(ort.env?.versions?.node)}`,
    );
  }
  const supported = new Set(
    ort
      .listSupportedBackends()
      .filter((backend) => backend.bundled)
      .map((backend) => backend.name),
  );
  for (const backend of EXPECTED_BACKENDS) {
    if (!supported.has(backend)) {
      throw new Error(`Packaged ONNX backend is missing: ${backend}`);
    }
  }
  const wrapper = require(nativeRuntimeModulePath);
  if (wrapper.onnxRuntimeNode !== ort) {
    throw new Error(
      "Packaged native ONNX loader did not resolve the staged runtime.",
    );
  }
  if (
    resolve(wrapper.resolvePackagedOnnxRuntimeNodeEntry()) !==
    resolve(runtimeEntryPath)
  ) {
    throw new Error("Packaged native ONNX entry path drifted.");
  }
  const proxy = require(crossScriptProxyModulePath);
  if (typeof proxy.inferCrossScriptProxyPage !== "function") {
    throw new Error(
      "Packaged font cross-script proxy could not load the staged native runtime.",
    );
  }
  await assertWorkerCanLoadCrossScriptProxy(crossScriptProxyModulePath);
  smokePackagedRaster(
    resolve(dirname(nativeRuntimeModulePath), "nativeRaster.js"),
  );
  options.log?.(
    `packaged-onnx-node-runtime-ok:${EXPECTED_BACKENDS.join(",")},font-proxy`,
  );
}

/** Also check the real packaged FFI bridge, including nonzero byte offsets.
 * @param {string} modulePath
 */
function smokePackagedRaster(modulePath) {
  const raster = require(modulePath);
  const pixels = 128 * 128;
  const before = Buffer.alloc(pixels * 4 + 7).subarray(7);
  const after = Buffer.alloc(pixels * 4 + 3, 2).subarray(3);
  const changed = new Uint8Array(pixels);
  after[3] = 3;
  after[after.length - 2] = 255;
  if (
    !raster.tryBitmapDifference(before, after, changed) ||
    changed[0] !== 1 ||
    changed[1] !== 0 ||
    changed[pixels - 1] !== 1
  ) {
    throw new Error("Packaged native bitmap comparison failed");
  }
  const distance = new Uint16Array(pixels);
  changed[0] = 255;
  if (
    !raster.tryInkDistances(changed, 128, distance, false) ||
    distance[0] !== 0 ||
    distance[1] !== 4096 ||
    distance[129] !== 17
  ) {
    throw new Error("Packaged native distance transform failed");
  }
  const page = new Float32Array(pixels);
  const halo = new Uint8Array(pixels);
  if (
    !raster.tryMaskDistances(changed, 128, page) ||
    page[129] !== Math.fround(Math.SQRT2) ||
    page[1] !== 1 ||
    !raster.tryDilateDisk(changed, 128, 1, halo) ||
    halo[128] !== 1 ||
    halo[129] !== 0 ||
    halo[pixels - 2] !== 1
  )
    throw new Error("Packaged native page mask transform failed");
  const rows = raster.transformMaskScanlines(pixels, 128, halo, "filter");
  const restored =
    rows && raster.transformMaskScanlines(pixels, 128, () => rows, "unfilter");
  if (
    !restored ||
    restored.length !== halo.length ||
    !halo.every((v, i) => v === restored[i])
  )
    throw new Error("Packaged native mask PNG filters failed");

  // Same transparent pixel throughout. The first row selects Sub and all
  // subsequent rows select Up. Invisible RGB must not be premultiplied.
  const sample = Buffer.from([17, 63, 251, 0]);
  after.fill(sample);
  const rgba = raster.filterRgbaScanlines(after, 128);
  verifyPackagedRgbaScanlines(rgba, after, raster.unfilterColorScanlines);
  verifyPackagedPatternMasks(modulePath);
  verifyPackagedBytePlanes(modulePath);
  verifyPackagedChapterIndex(modulePath);
  verifyPackagedRegions(dirname(modulePath));
  verifyPackagedPrint(dirname(modulePath));
  verifyPackagedPageChannels(modulePath);
  verifyPackagedReadingProof(modulePath);
  verifyPackagedReadingContext(modulePath);
}

/** @param {string} modulePath */
function verifyPackagedReadingContext(modulePath) {
  const mark = require(modulePath).rasterStage("markReading");
  const pixels = Buffer.alloc(64 * 64 * 4, 11);
  const left = 4 * (8 * 64 + 8);
  const interior = left + 4 * 65;
  if (
    mark?.(64, Uint32Array.of(8, 8, 18, 26, 4), pixels) !== 1 ||
    pixels[left - 16] !== 11 ||
    pixels[left - 12] !== 143 ||
    !pixels
      .subarray(interior, interior + 4)
      .equals(Buffer.from([45, 40, 9, 255]))
  ) {
    throw new Error("Packaged native reading context failed");
  }
}

/** @param {string} modulePath */
function verifyPackagedReadingProof(modulePath) {
  const verify = require(modulePath).rasterStage("readingProof");
  const side = 96,
    n = side * side;
  const scan = Buffer.alloc(n * 4, 255),
    select = new Uint8Array(n).fill(1);
  for (const x of [7, 33, 64]) {
    for (let y = 16; y < 64; y++)
      for (let dx = 0; dx < 8; dx++) {
        const start = 4 * (y * side + x + dx);
        scan.fill(21, start, start + 3);
      }
  }
  const counts = new Uint32Array(9),
    retained = 8 * 48 * 3;
  if (
    verify?.(side, scan, scan, select, select, counts) !== 1 ||
    counts[0] !== n ||
    counts[1] !== retained ||
    counts[5] !== 3 ||
    counts[7] !== 3 ||
    counts[8] !== retained
  )
    throw new Error("Packaged native reading verification failed");
}
/** @param {string} modulePath */
function verifyPackagedPageChannels(modulePath) {
  const stage = require(modulePath).rasterStage;
  const channels = stage("pageChannels");
  const preview = stage("previewGray");
  const pixels = Buffer.alloc(128 * 128 * 4, 255);
  const gray = channels?.(128, pixels);
  pixels.fill(19, pixels.length - 4, pixels.length - 1);
  const rows = Buffer.alloc(129 * 128, 123);
  if (
    preview?.(128, pixels, rows) !== 1 ||
    rows[0] !== 0 ||
    rows[1] !== 255 ||
    rows.at(-1) !== 19
  ) {
    throw new Error("Packaged native gray preview failed");
  }
  pixels[pixels.length - 2] = 254;
  const rgb = channels?.(128, pixels);
  pixels[pixels.length - 1] = 254;
  if (gray !== 1 || rgb !== 3 || channels?.(128, pixels) !== 0) {
    throw new Error("Packaged native page channel detection failed");
  }
}

/** @param {string} directory */
function verifyPackagedPrint(directory) {
  const print = require(resolve(directory, "nativePrint.js"));
  const frame = { x: 2, y: 1, w: 64, h: 60 };
  const bitmap = Buffer.alloc(68 * 64 * 4);
  bitmap.fill(Buffer.from([17, 63, 251, 127]));
  const tone = print.tryPrintTone(bitmap, 68, frame);
  const level = (29 * 17 + 150 * 63 + 77 * 251) / 256;
  if (
    !tone ||
    tone.length !== 64 * 60 ||
    tone[0] !== level ||
    tone[tone.length - 1] !== level
  )
    throw new Error("Packaged native tone crop failed");
  tone.fill(0);
  tone[16 * 64 + 10] = 144;
  const blurred = print.trySmoothTone(tone, frame);
  if (
    !blurred ||
    blurred[16 * 64 + 10] !== 16 ||
    blurred[18 * 64 + 11] !== 3 ||
    tone[16 * 64 + 10] !== 144
  )
    throw new Error("Packaged native print filter failed");
}

/** @param {string} directory */
function verifyPackagedRegions(directory) {
  const regions = require(resolve(directory, "nativeOcrRegions.js"));
  const { tryVisitComponents } = require(
    resolve(directory, "nativeMaskComponents.js"),
  );
  const width = 64,
    height = 64;
  const logits = new Float32Array(width * height + 3).subarray(3);
  logits.fill(1, 65, 68);
  logits[130] = 1;
  logits[4095] = 1;
  const region = regions.tryDetectionMask({ width, height, logits }, 0, 1.25);
  if (
    !region ||
    region.area !== 5 ||
    region.box.join() !== "1,1,64,64" ||
    regions.tryMaskIntersection(region.mask, region.mask) !== 5
  )
    throw new Error("Packaged native OCR region projection failed");
  /** @type {number[]} */
  const areas = [];
  if (
    !tryVisitComponents(
      region.mask,
      width,
      height,
      2,
      /** @param {readonly number[]} runs @param {number} area */
      (runs, area) => areas.push(runs.length, area),
      4,
    ) ||
    areas.join() !== "4,4"
  )
    throw new Error("Packaged native component ranges failed");
}

/** @param {string} modulePath */
function verifyPackagedPatternMasks(modulePath) {
  const raster = require(modulePath);
  const page = Buffer.alloc(128 * 128 * 4 + 7, 220).subarray(7);
  const box = { x: 3, y: 5, w: 121, h: 99 };
  const start = 4 * (box.y * 128 + box.x);
  const end = start + 4 * ((box.h - 1) * 128 + box.w - 1);
  page.fill(0, start, start + 4);
  page.fill(Buffer.from([255, 0, 0, 255]), end, end + 4);
  const sample = raster.tryPatternSamples(page, 128, box, 2);
  if (
    !sample ||
    sample.redSamples[0] !== 2 ||
    sample.blueSamples[255] !== 1 ||
    sample.luminanceSamples.length !== 3050 ||
    sample.luminanceSamples[0] !== 0 ||
    sample.luminances[box.w * box.h - 1] !== Math.fround(255 * 0.114)
  )
    throw new Error("Packaged native BGRA pattern samples failed");
  const ink = raster.tryPatternInk(page, 128, box, sample.luminances, {
    darkCutoff: 100,
    brightCutoff: 244,
    edgeThreshold: 18,
    medianColor: { r: 220, g: 220, b: 220 },
    minimumColorDistance: 34,
  });
  if (
    ink?.count !== 2 ||
    ink.mask[0] !== 1 ||
    ink.mask[ink.mask.length - 1] !== 1
  )
    throw new Error("Packaged native pattern mask failed");
  page.fill(Buffer.from([128, 0, 0, 4]), start, start + 4);
  const gray = raster.tryLetteringGray(page, 128, box);
  if (
    !gray ||
    gray.length !== box.w * box.h ||
    gray[0] !== 15 ||
    gray[1] !== 220 ||
    gray[gray.length - 1] !== 29
  )
    throw new Error("Packaged native lettering lightness failed");
}

/** @param {string} modulePath */
function verifyPackagedBytePlanes(modulePath) {
  const raster = require(modulePath);
  const bytes = Buffer.alloc(32771).subarray(3);
  const packed = Buffer.alloc(bytes.length),
    result = Buffer.alloc(bytes.length);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = (i * 37 + Math.floor(i / 11)) % 251;
  const before = Buffer.from(bytes);
  if (
    !raster.tryBytePlanes(bytes, packed, false) ||
    !before.every(
      (value, i) =>
        value === packed[(i % 4) * (bytes.length / 4) + Math.floor(i / 4)],
    ) ||
    !raster.tryBytePlanes(packed, result, true) ||
    !result.equals(before) ||
    !bytes.equals(before)
  )
    throw new Error("Packaged native layout cache byte permutation failed");
}

/** @param {string} modulePath */
function verifyPackagedChapterIndex(modulePath) {
  const raster = require(modulePath);
  const prefix = '{"pages":[{"blocks":[]},{"title":"소리","blocks":';
  const blocks = JSON.stringify([
    { data: "data:image/png;base64," + "A".repeat(128 * 1024) },
  ]);
  const json = prefix + blocks + "}]}";
  const source = Buffer.from(json);
  const ranges = raster.tryChapterBlockRanges(source);
  if (
    !ranges ||
    ranges.length !== 2 ||
    ranges[0] !== Buffer.byteLength(prefix) ||
    ranges[1] !== Buffer.byteLength(prefix + blocks) ||
    !source.equals(Buffer.from(json)) ||
    raster.tryChapterBlockRanges(Buffer.from(json + "!")) !== undefined
  )
    throw new Error("Packaged native chapter ranges failed");
}

/**
 * @param {Uint8Array | undefined} rgba
 * @param {Buffer} after
 * @param {(w: number, h: number, channels: 3 | 4, read: (size: number) => Uint8Array | undefined) => Buffer | undefined} decode
 */
function verifyPackagedRgbaScanlines(rgba, after, decode) {
  const sample = after.subarray(0, 4);
  const expected = Buffer.alloc(128 * (128 * 4 + 1));
  expected[0] = 1;
  sample.copy(expected, 1);
  for (let y = 1; y < 128; y++) expected[y * (128 * 4 + 1)] = 2;
  if (!rgba || !expected.equals(rgba))
    throw new Error("Packaged native RGBA PNG filters failed");
  const roundTrip = decode(128, 128, 4, () => rgba);
  if (!roundTrip || !roundTrip.equals(after))
    throw new Error("Packaged RGBA PNG decoding failed");
  const rgb = Buffer.alloc(128 * (128 * 3 + 1));
  rgb[0] = 1;
  sample.copy(rgb, 1, 0, 3);
  for (let y = 1; y < 128; y++) rgb[y * (128 * 3 + 1)] = 2;
  const opaque = decode(128, 128, 3, () => rgb);
  after.fill(Buffer.from([17, 63, 251, 255]));
  if (!opaque || !opaque.equals(after))
    throw new Error("Packaged RGB PNG decoding failed");
}

/**
 * @param {string} crossScriptProxyModulePath
 * @returns {Promise<void>}
 */
function assertWorkerCanLoadCrossScriptProxy(crossScriptProxyModulePath) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const worker = new NodeWorker(
      `
        const { parentPort, workerData } = require("node:worker_threads");
        try {
          const proxy = require(workerData.crossScriptProxyModulePath);
          parentPort.postMessage({
            ok: typeof proxy.inferCrossScriptProxyPage === "function",
            resourcesPath: process.resourcesPath ?? null,
          });
        } catch (error) {
          parentPort.postMessage({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      `,
      { eval: true, workerData: { crossScriptProxyModulePath } },
    );
    /** @param {Error} [error] */
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      void worker.terminate();
      if (error) rejectPromise(error);
      else resolvePromise();
    };
    const timeout = setTimeout(
      () => finish(new Error("Packaged font proxy worker smoke timed out.")),
      15_000,
    );
    worker.once("message", (message) => {
      if (message?.ok === true && typeof message.resourcesPath === "string") {
        finish();
        return;
      }
      finish(
        new Error(
          `Packaged font proxy worker failed to load the native runtime: ${String(message?.error ?? "missing resourcesPath")}`,
        ),
      );
    });
    worker.once("error", finish);
    worker.once("exit", (code) => {
      if (!settled) {
        finish(
          new Error(`Packaged font proxy worker exited before ready: ${code}`),
        );
      }
    });
  });
}

async function main() {
  await smokePackagedOnnxNodeRuntime(
    process.argv[2],
    process.argv[3],
    process.argv[4],
    {
      log: (message) => console.log(message),
    },
  );
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { smokePackagedOnnxNodeRuntime };

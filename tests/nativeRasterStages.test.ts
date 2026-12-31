import { PNG } from "pngjs";
import {
  tryWritePagePng,
  tryWriteReferencePng,
  readRgbaPng,
} from "../src/main/runtimeSupport/rasterPng";
import { afterEach, expect, it, vi } from "vitest";
import { consumeMaskRuns } from "../src/main/maskRowRuns";
import * as binding from "../src/main/runtimeSupport/nativeRasterBinding";
import * as letters from "../src/main/runtimeSupport/nativeLettering";
import * as paper from "../src/main/runtimeSupport/nativePaper";
import * as windows from "../src/main/runtimeSupport/nativeWindows";
import * as ocr from "../src/main/runtimeSupport/nativeOcrRegions";
import * as font from "../src/main/runtimeSupport/nativeFontPixels";
import {
  tryLargestBubble,
  tryBubbleExtents,
  tryBubbleGutter,
  tryBalloonMark,
} from "../src/main/runtimeSupport/nativeOwnership";
import {
  tryCropMaskRuns,
  tryCroppedMasks,
} from "../src/main/runtimeSupport/nativeMaskComponents";
import {
  useRuntime,
  raster as page,
  size as image,
  n,
  width,
  height,
  frame as bounds,
  word,
} from "./nativeRasterCompare.fixture";

afterEach(() => {
  vi.restoreAllMocks();
});
const mask = () => new Uint8Array(n);

it("rejects partial RGBA rows and incompatible sound canvases before touching an output", () => {
  const acquire = vi.spyOn(binding, "acquireRaster").mockReturnValue(null);
  const a = { ...image, data: page().fill(17) },
    short = { ...a, data: a.data.subarray(1) },
    tall = { width: width / 2, height: height * 2, data: page().fill(23) };
  const matte = {
    paper: [255, 255, 255] as [number, number, number],
    noise: 1,
    threshold: 7,
    distances: mask(),
  };
  expect(letters.tryLetterBorder(short)).toBeUndefined();
  expect(letters.tryLetterAlpha(short)).toBeUndefined();
  expect(letters.tryLetterMatte(short)).toBeUndefined();
  expect(
    letters.trySeparateLetters(short, matte, false, tall.data),
  ).toBeUndefined();
  expect(
    letters.tryLetterBounds(mask().subarray(1), width, height, 128),
  ).toBeUndefined();
  expect(letters.tryLetterStyle(short)).toBeUndefined();
  expect(letters.tryLetterHoles(short)).toBeUndefined();
  expect(letters.tryLetterEdges(short, true, false, false)).toBeUndefined();
  expect(letters.tryLetterCoverage(a, tall, false, "sound")).toBeUndefined();
  expect(letters.tryJoinedLetters(a, tall, 2, 10)).toBeUndefined();
  expect(letters.tryPrintDetail(a, tall)).toBeUndefined();
  expect(letters.trySoundOrientation(a, tall)).toBeUndefined();
  expect(letters.trySoundReflect(a, 1, tall)).toBe(false);
  expect(tall.data.every((v) => v === 23)).toBe(true);
  expect(acquire).not.toHaveBeenCalled();
});

it("distinguishes empty lettering, coverage rejection and an unavailable measurement", () => {
  const img = { ...image, data: page() };
  useRuntime({
    letterBounds: () => 0,
    separateLetters: () => 3,
    letterEdges: () => 12001,
    letterMatte: () => undefined,
    letterStyle: () => undefined,
  });
  expect(letters.tryLetterBounds(mask(), width, height, 128)).toBeNull();
  expect(
    letters.trySeparateLetters(
      img,
      { paper: [92, 92, 92], noise: 2, threshold: 15, distances: mask() },
      false,
      page(),
    ),
  ).toBe("coverage");
  expect(letters.tryLetterMatte(img)).toBeUndefined();
  expect(letters.tryLetterEdges(img, false, false, false)).toBeUndefined();
  expect(letters.tryLetterStyle(img)).toBeUndefined();
  useRuntime({
    letterStyle(_w, _src, _angles, stats) {
      stats.set([30, 31, 32, -1, 0, 0, 2.5], 15);
      return 1;
    },
  });
  expect(letters.tryLetterStyle(img)).toMatchObject({
    rim: null,
    stroke: 2.5,
    stats: { ink: [[30, 31, 32]] },
  });
});

it("does not return partial crops from invalid run lists, counts or component bounds", () => {
  const cropRuns = vi.fn(() => 1);
  const ink = mask().fill(1);
  const bad = Array<number>(128).fill(1);
  bad[48] = -1;
  useRuntime({ cropRuns, croppedMasks: () => Number.MAX_SAFE_INTEGER });
  expect(tryCropMaskRuns(bad, width, bounds)).toBeUndefined();
  expect(cropRuns).not.toHaveBeenCalled();
  expect(tryCroppedMasks(ink, width, height, 1)).toBeUndefined();
  const big = new Uint8Array(512 * 512);
  useRuntime({
    croppedMasks(_w, _mask, _min, words) {
      words.set([0, 0, 2, 2, 4, 511, 511, 2, 2, 1]);
      return 2;
    },
  });
  expect(tryCroppedMasks(big, 512, 512, 1)).toBeUndefined();
  expect(ink.every((v) => v === 1)).toBe(true);
  const visit = vi.fn();
  consumeMaskRuns(ink, 0, 64, 8, 1, visit);
  expect(visit).not.toHaveBeenCalled();
});

it("refuses a detection with incomplete logits or an invalid tail record", () => {
  const policy = [1, 2, 3, 4];
  const detect = { ...image, logits: new Float32Array(n) },
    box: [number, number, number, number] = [0, 0, 30, 36],
    shape = { imageWidth: width, imageHeight: height };
  const measure = (data = detect) =>
    ocr.tryTextDetection(data, box, shape, policy);
  const textMask = vi.fn(() => undefined);
  useRuntime({ textMask });
  expect(measure({ ...detect, height: height + 1 })).toBeUndefined();
  expect(textMask).not.toHaveBeenCalled();
  expect(measure()).toBeUndefined();
  expect(textMask).toHaveBeenCalledOnce();
  useRuntime({ textMask: () => 102 });
  expect(measure()).toBeUndefined();
  useRuntime({
    textMask(_w, _logits, _params, _mask, stats) {
      stats[7] = 2;
      return 2;
    },
  });
  expect(measure()).toBeUndefined();
  const subject = {
    mask: mask().subarray(2),
    maskWidth: width,
    maskHeight: height,
    pageWidth: width,
    pageHeight: height,
  };
  expect(
    ocr.tryTailOverlap(subject, mask(), box, 0, {
      before: 9,
      after: 11,
      weakLow: true,
      weakArea: 3,
    }),
  ).toBeUndefined();
  expect(
    ocr.tryRetainMaskSide(mask(), width, height, 1, 1.5, 7, true),
  ).toBeUndefined();
});

it("rejects impossible merged bounds and preserves prior edits if a gutter cannot be measured", () => {
  useRuntime({
    windowUnion(_w, _a, _b, _frames, _data, words) {
      words.set([0, 0, width, height + 1]);
      return 1;
    },
    bubbleGutter: () => undefined,
  });
  const region = { bounds, width, height, area: n, mask: mask() };
  const a = { source: region, mask: mask(), changed: true },
    b = { ...a, mask: mask(), changed: false };
  expect(tryBubbleGutter(a, b, 2)).toBe(false);
  expect([a.changed, b.changed]).toEqual([true, false]);
  expect(tryBalloonMark(page(), width, -2, 0, 32, 32)).toBeUndefined();
  expect(
    windows.tryWindowUnion(
      { bounds, data: a.mask },
      { bounds, data: b.mask },
      bounds,
    ),
  ).toBeUndefined();
  expect(
    windows.tryBubbleSpans(
      {
        version: 1,
        direction: "vertical",
        confidence: 1,
        insetRatio: 0,
        regions: [],
      },
      bounds,
      word,
      new Uint8Array(1),
    ),
  ).toBeUndefined();
});

it("retains the original page when a paper region lies outside the available samples", () => {
  const original = page().fill(245),
    data = mask(),
    pixels = new Uint8Array(n * 3),
    patch = { bounds, data, pixels };
  useRuntime({
    duotone: () => 1,
    paperLettering: () => 0,
    clipPaper(_w, _page, _data, _pixels, _layout, boundary) {
      expect(boundary.length).toBe(1);
      return 0;
    },
  });
  expect(
    paper.tryGradientInk(mask().subarray(1), bounds, word),
  ).toBeUndefined();
  expect(
    paper.tryPaperRinging(
      { ...patch, original, ink: mask(), stride: width },
      { ...word, y: -1 },
    ),
  ).toBe(false);
  expect(
    paper.tryDuotone(original, width, bounds, { ...word, h: 0 }),
  ).toBeUndefined();
  expect(
    paper.tryPaperLettering(original, width, bounds, { ...word, x: -1 }),
  ).toBeUndefined();
  expect(paper.tryPaperLettering(original, width, bounds, word)).toBeNull();
  expect(paper.tryClipPaper(patch, mask(), undefined, original, width)).toBe(
    false,
  );
  expect(original.every((v) => v === 245)).toBe(true);
});

it("ignores unknown font channel counts and avoids allocating filter taps for rejected samples", () => {
  const rgb = { ...image, data: new Uint8Array(3 * n) },
    part = { x1: 2, y1: 7, x2: 10, y2: 18 };
  const cropBgra = vi.fn(() => 4),
    taps = vi.fn(() => new Float64Array(1));
  useRuntime({ cropBgra });
  expect(
    font.tryFontCrop(page(), width, part, new Uint8Array(12)),
  ).toBeUndefined();
  expect(cropBgra).not.toHaveBeenCalled();
  expect(
    font.tryFontCrop(page(), width, part, new Uint8Array(1024)),
  ).toBeUndefined();
  expect(cropBgra).toHaveBeenCalledOnce();
  expect(
    font.trySampleFont(
      { ...rgb, data: rgb.data.subarray(1) },
      new Float32Array(16),
      4,
      4,
      1,
      taps,
    ),
  ).toBe(false);
  expect(taps).not.toHaveBeenCalled();
});

it("keeps a second colour when the background belongs to an outlined sound", () => {
  const img = { ...image, data: page() };
  useRuntime({
    letterStyle(_w, _src, _angles, out) {
      out.set([19, 22, 22, 227, 226, 220, 1.75], 15);
      return 1;
    },
  });
  expect(letters.tryLetterStyle(img)).toMatchObject({
    rim: [227, 226, 220],
    stroke: 1.75,
    stats: {
      ink: [
        [19, 22, 22],
        [227, 226, 220],
      ],
    },
  });
});

it("discards scratch planes when a native stage cannot finish the measurement", () => {
  const shape = { bounds, data: mask().fill(1) };
  const unavailable = () => undefined;
  useRuntime({
    letterAlpha: unavailable,
    soundLabels: (_width, _plane, _config, _ids, areas) => areas.length,
    cropRuns: unavailable,
    croppedMasks: unavailable,
    windowIntersection: unavailable,
    windowSpans: unavailable,
    largestBubble: unavailable,
  });
  expect(letters.tryLetterAlpha({ ...image, data: page() })).toBeUndefined();
  expect(letters.trySoundLabels(shape.data, width, false, 1)).toBeUndefined();
  const rows = Array.from({ length: height }, (_, i) => [
    width * i,
    width * (i + 1),
  ]).flat();
  expect(tryCropMaskRuns(rows, width, bounds)).toBeUndefined();
  expect(tryCroppedMasks(shape.data, width, height, 1)).toBeUndefined();
  expect(tryLargestBubble(shape.data, width, height)).toBeUndefined();
  expect(tryLargestBubble(shape.data, width, height - 1)).toBeUndefined();
  expect(tryBubbleExtents(shape.data, width - 1, height)).toBeUndefined();
  expect(windows.tryWindowIntersection(shape, shape)).toBeUndefined();
  expect(
    windows.tryWindowIntersection(shape, { bounds, data: mask().subarray(2) }),
  ).toBeUndefined();
  const spans = [{ inlineStart: 0, inlineEnd: 1, blockStart: 0, blockEnd: 1 }];
  expect(
    windows.tryBubbleSpans(
      {
        version: 1,
        direction: "vertical",
        confidence: 1,
        insetRatio: 0,
        regions: [{ spans }],
      },
      bounds,
      word,
      mask(),
    ),
  ).toBeUndefined();
  expect(shape.data.every((v) => v === 1)).toBe(true);
});

it("discards partial page encoding and untrusted reference geometry before falling back", async () => {
  const width = 192,
    height = 160,
    size = { width, height },
    src = Buffer.alloc(width * height * 4, 255);
  useRuntime({
    pageChannels: () => 1,
    pageScanlines: () => 0,
    referenceRows: () => undefined,
    grayRgba: () => undefined,
  });
  expect(await tryWritePagePng(src, width, height - 1)).toBeUndefined();
  expect(await tryWritePagePng(src, width, height)).toBeUndefined();
  expect(
    tryWriteReferencePng(src, size, { x: 0, y: 0, ...size }),
  ).toBeUndefined();
  const crop = { x: 0, y: 0, width: 110, height: 110 };
  for (const key of Object.keys(crop))
    expect(
      tryWriteReferencePng(src, size, { ...crop, [key]: 1.5 }),
    ).toBeUndefined();
  const bytes = PNG.sync.write(
    Object.assign(new PNG(), { ...size, data: src }),
    { colorType: 0 },
  );
  expect(readRgbaPng(bytes).data.equals(src)).toBe(true);
});

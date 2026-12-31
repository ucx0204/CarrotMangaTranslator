import { afterEach, expect, it, vi } from "vitest";
import {
  tryStripRows,
  tryStripGutter,
} from "../src/main/runtimeSupport/nativeLayoutMask";
import { tryGlyphCandidates } from "../src/main/runtimeSupport/nativeMaskComponents";
import {
  tryOwnershipField,
  tryBubbleGutter,
  sharedClaimPlan,
} from "../src/main/runtimeSupport/nativeOwnership";
import { prepareOwnerWindow } from "../src/main/runtimeSupport/nativeReadingLayoutOwners";
import { tryReadingRegions } from "../src/main/runtimeSupport/nativeReadingLayoutRegions";
import { PNG } from "pngjs";
import { tryLayerBitmap } from "../src/main/pipeline/ideogramLetteringLayerContrast";
import {
  tryInnerRim,
  tryPaperCalibration,
  trySolidStock,
  trySoftenTint,
} from "../src/main/runtimeSupport/nativeEdgeTone";
import { trySceneLines } from "../src/main/runtimeSupport/nativeSoundPaper";
import {
  tryScreenDots,
  tryScreenSample,
  tryScreenTilt,
} from "../src/main/runtimeSupport/nativeScreenInk";
import { planAxis } from "../src/main/runtimeSupport/nativeFontAxes";
import {
  useRuntime,
  raster,
  width,
  height,
  frame,
  word,
  n,
} from "./nativeRasterCompare.fixture";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";

afterEach(() => vi.restoreAllMocks());

it("keeps a strip on the host when dimensions, row indices or the response are invalid", () => {
  const trim = vi.fn(() => 0),
    find = vi.fn(() => 2);
  useRuntime({ stripRows: trim, stripGutter: find });
  const logits = new Float32Array(n);
  expect(
    tryStripRows({ width, height, logits: new Float32Array(1) }),
  ).toBeUndefined();
  expect(tryStripRows({ width: 0, height, logits })).toBeUndefined();
  expect(tryStripRows({ width: width + 1, height, logits })).toBeUndefined();
  expect(trim).not.toHaveBeenCalled();
  expect(tryStripRows({ width, height, logits })).toBeUndefined();
  expect(trim).toHaveBeenCalledOnce();
  const pixels = raster();
  expect(tryStripGutter(pixels, width, height - 1, 3, 4)).toBeUndefined();
  expect(tryStripGutter(pixels, width, height, 1.5, 4)).toBeUndefined();
  expect(tryStripGutter(pixels, width, height, 1, -2)).toBeUndefined();
  expect(find).not.toHaveBeenCalled();
  expect(tryStripGutter(pixels, width, height, 1, 2)).toBe(1);
});

it("discards rejected output buffers and keeps the source pixels", () => {
  const convert = vi.fn(() => 0);
  const solve = vi.fn(() => -1);
  useRuntime({ layerBitmap: convert, ownershipField: solve });
  const layer = new PNG({ width, height });
  layer.data.fill(99);
  expect(tryLayerBitmap(layer)).toBeUndefined();
  expect(convert).toHaveBeenCalledOnce();
  expect(layer.data.every((v) => v === 99)).toBe(true);
  const grid = { width, height, logits: new Float32Array(n) };
  expect(tryOwnershipField(grid, [word, frame], 1, 1, 0)).toBeUndefined();
  expect(solve).toHaveBeenCalledOnce();
});

it("refuses tone matching on a partial mask and caps the rim workspace", () => {
  const read = vi.fn(() => 1);
  useRuntime({ edgeRim: read, solidStock: read, softenTint: read });
  const original = raster(),
    pixels = Buffer.from(original);
  const crop = { width, height, original, stencil: new Uint8Array(n - 1) };
  expect(tryInnerRim(crop, original, pixels, 2, 1, n)).toBeUndefined();
  expect(tryPaperCalibration(crop, original, pixels)).toBeUndefined();
  expect(trySolidStock(crop)).toBeUndefined();
  expect(trySoftenTint(crop, frame, pixels)).toBeUndefined();
  const valid = { ...crop, stencil: new Uint8Array(n) };
  expect(tryInnerRim(valid, original, pixels, 2, 1, 48_001)).toBeUndefined();
  expect(trySoftenTint(valid, { ...frame, w: -1 }, pixels)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(pixels.equals(original)).toBe(true);
});

it("keeps small or ambiguous reading ownership separate from full page claims", () => {
  const reader = vi.fn(() => 1),
    split = vi.fn(() => 1);
  useRuntime({ readingMask: reader, bubbleGutter: split });
  const grid = { width: 64, height: 64, logits: new Float32Array(4096) };
  expect(prepareOwnerWindow(grid, [word, frame])).toBeUndefined();
  const detection = makeFilledDetection("text", 0, [0, 0, 42, 23]);
  detection.mask = {
    ...grid,
    strip: { y: 0, height: 222, first: 4, rows: 92 },
  };
  expect(
    tryReadingRegions(
      { imageWidth: width, imageHeight: height, detections: [detection] },
      [],
      [],
      () => "unused",
    ),
  ).toBeUndefined();
  expect(reader).not.toHaveBeenCalled();
  expect(sharedClaimPlan(undefined, [])).toBeUndefined();
  expect(
    sharedClaimPlan(
      {
        sharedGroupId: "pair",
        clipBox: word,
        ownerBox: word,
        competingOwnerBoxes: [frame],
        competingBubbleBoxes: [],
        scope: "full",
        gapPx: 1,
        ownerCount: 2,
      },
      [],
    ),
  ).toBeUndefined();
  const mask = new Uint8Array(n),
    source = { bounds: frame, width, height, area: n, mask };
  const copy = { source, mask: mask.slice(), changed: false };
  expect(tryBubbleGutter({ ...copy, mask: mask.subarray(1) }, copy, 2)).toBe(
    false,
  );
  expect(tryBubbleGutter(copy, { ...copy, mask: mask.subarray(1) }, 2)).toBe(
    false,
  );
  expect(split).not.toHaveBeenCalled();
  expect(copy.changed).toBe(false);
});

it("does not draw an unverified scene repair or interpret a small mask as a glyph grid", () => {
  const pixels = raster();
  const stencil = new Uint8Array(n);
  const page = { width, height, original: pixels, stencil };
  const restore = vi.fn(() => 0),
    visit = vi.fn();
  useRuntime({ restoreSceneLines: restore, glyphCandidates: () => undefined });
  expect(trySceneLines({ ...page, height: height - 1 })).toBeUndefined();
  expect(
    trySceneLines({ ...page, original: pixels.subarray(4) }),
  ).toBeUndefined();
  expect(
    trySceneLines({
      ...page,
      width: 1025,
      height: 1025,
      stencil: new Uint8Array(1025 ** 2),
    }),
  ).toBeUndefined();
  expect(restore).not.toHaveBeenCalled();
  expect(trySceneLines(page)).toBeUndefined();
  expect(restore).toHaveBeenCalledOnce();
  const region = { bounds: frame, data: stencil };
  for (const w of [4, frame.w])
    expect(
      tryGlyphCandidates(
        pixels,
        width,
        { ...frame, w },
        region,
        undefined,
        visit,
      ),
    ).toBe(false);
  expect(visit).not.toHaveBeenCalled();
});

it("separates a rejected dot screen from an unsupported or truncated sample", () => {
  const source = raster();
  const sample = vi.fn(() => 0);
  useRuntime({ screenSample: sample, screenDotSample: () => 0 });
  const outside = { ...frame, x: -1, indices: Uint32Array.of(0) };
  const bank = new Float64Array(16);
  expect(tryScreenSample(width, source, outside, bank, bank)).toBeUndefined();
  expect(tryScreenTilt(width, outside)).toBeUndefined();
  expect(sample).not.toHaveBeenCalled();
  expect(
    tryScreenSample(width, source, { ...outside, x: 0 }, bank, bank),
  ).toBeNull();
  const queue = new Uint32Array(n),
    wave = { rate: 0.2, ph1: 0, ph2: 1 };
  const probe = (size: number, length: number) =>
    tryScreenDots(
      width,
      source,
      new Uint8Array(size),
      queue.subarray(0, length),
      wave,
      new Uint32Array(256),
      new Uint32Array(256),
    );
  expect(probe(n, 1)).toBeUndefined();
  expect(probe(n - 1, n)).toBeUndefined();
  expect(probe(n, n)).toBeNull();
});

it("evicts old font filters under pressure and never caches a truncated plan", () => {
  const taps = () => new Float64Array(3072);
  const build = vi.fn(() => 3);
  expect(planAxis(build, 55, 225, taps, "rows")).toBeUndefined();
  expect(planAxis(() => 1e6, 55, 224, taps, "rows")).toBeUndefined();
  const first = planAxis(build, 55, 224, taps, "columns");
  expect(first).toBeDefined();
  expect(planAxis(build, 55, 224, taps, "rows")).toBe(first);
  for (let i = 60; i < 164; i++) planAxis(build, i, 224, taps, "rows");
  expect(planAxis(build, 55, 224, taps, "columns")).not.toBe(first);
  expect(build).toHaveBeenCalledTimes(106);
});

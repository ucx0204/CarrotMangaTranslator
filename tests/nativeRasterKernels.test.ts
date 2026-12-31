import { useRuntime } from "./nativeRasterCompare.fixture";
import { assert, afterEach, expect, it, vi } from "vitest";
import * as binding from "../src/main/runtimeSupport/nativeRasterBinding";
import * as balloon from "../src/main/runtimeSupport/nativeBalloon";
import * as composite from "../src/main/runtimeSupport/nativeComposite";
import { tryDetectorInput } from "../src/main/runtimeSupport/nativeDetectorInput";
import * as font from "../src/main/runtimeSupport/nativeFontPixels";
import * as layout from "../src/main/runtimeSupport/nativeLayoutMask";
import * as letters from "../src/main/runtimeSupport/nativeLettering";
import {
  tryPrintedGlyphs,
  tryVisitComponents,
} from "../src/main/runtimeSupport/nativeMaskComponents";
import * as ocr from "../src/main/runtimeSupport/nativeOcrRegions";
import {
  tryOwnershipField,
  tryOwnershipPartition,
} from "../src/main/runtimeSupport/nativeOwnership";
import * as paper from "../src/main/runtimeSupport/nativePaper";
import {
  tryPoissonPlan,
  tryPoissonStep,
} from "../src/main/runtimeSupport/nativePoisson";
import * as registration from "../src/main/runtimeSupport/nativeRegistration";
import * as windows from "../src/main/runtimeSupport/nativeWindows";
import {
  clipLetteringMask,
  copyInstanceMask,
} from "../src/main/bubbleLayout/layoutMaskGrid";
import { KOHARU_LAYOUT_MASK_SIZE } from "../src/main/bubbleLayout/constants";

// Exercise the JS/FFI contract on every test host, including hosts with no
// native runtime. Rust tests and the packaged smoke check use real binaries.
afterEach(() => {
  vi.restoreAllMocks();
});
const width = 64,
  height = 64,
  n = width * height;
const bounds = { x: 0, y: 0, w: width, h: height };
const word = { x: 8, y: 9, w: 22, h: 30 };
const image = { width, height };
const mask = () => new Uint8Array(n);
const shared = () => new Uint8Array(new SharedArrayBuffer(n));
const page = () => Buffer.alloc(4 * n + 3).subarray(3);
const grid = () => ({ ...image, logits: new Float32Array(n + 2).subarray(2) });
const candidate = (a: Uint8Array) => ({
  bbox: [0, 0, 30, 20] as [number, number, number, number],
  centroid: [15, 10] as [number, number],
  sourceMasks: [a],
  protectedMask: a,
});
const region = { bounds, width, height, area: n, mask: mask() };
const partition = {
  sharedGroupId: "pair",
  clipBox: bounds,
  ownerBox: word,
  competingOwnerBoxes: [{ ...word, x: 36 }],
  competingBubbleBoxes: [bounds],
  scope: "full" as const,
  gapPx: 1,
  ownerCount: 2,
};
const policy = [1, 2, 3, 4];
const input = {
  bitmap: page(),
  imageWidth: width,
  imageHeight: height,
  bubbleBox: bounds,
  promptBoxes: [word],
  fontSizePx: 18,
  outlineWidthPx: 1,
  policy: "balanced" as const,
  repairOriginalTextInk: true,
};
const crop = { x: 0, y: 0, width, height },
  paperRgb = { r: 240, g: 243, b: 247 };
const detector = {
  ...image,
  stride: 64,
  lines: 150,
  resizedWidth: 56,
  resizedHeight: 143,
};
const tensor = () => new Float32Array(detector.stride * detector.lines * 3);

it("checks crop slices, origin, rounded minimum area and nested component callbacks", () => {
  const a = mask(),
    visit = vi.fn(),
    glyph = vi.fn();
  const records: number[] = [
    1, 2, 3, 1, 3, 1, 129, 132, 2, 3, 2, 1, 2, 1, 194, 196,
  ];
  useRuntime({
    maskComponents(src, pixels, w, neighbors, threshold, words) {
      expect([src === a, pixels, w, neighbors, threshold]).toEqual([
        true,
        n,
        64,
        4,
        2,
      ]);
      words.set(records);
      return records.length;
    },
    printedGlyphs(src, bytes, stride, w, plane, pixels, pad, words) {
      expect([bytes, stride, w, pixels, pad]).toEqual([4 * n, 64, 64, n, 6]);
      expect(src.byteOffset).toBe(3);
      expect(plane).toBe(a);
      words.set([1, 2, 3, 1, 3, 1, 2, 3, 129, 132]);
      return 10;
    },
  });
  const scan = () =>
    tryVisitComponents(
      a,
      width,
      height,
      1.2,
      (runs, area, rect) => {
        visit([...runs], area, rect);
        if (area === 3)
          expect(tryPrintedGlyphs(page(), 64, bounds, a, 6, glyph)).toBe(true);
      },
      4,
    );
  expect(scan()).toBe(true);
  expect(visit.mock.calls).toEqual([
    [[129, 132], 3, { x: 1, y: 2, w: 3, h: 1 }],
    [[194, 196], 2, { x: 2, y: 3, w: 2, h: 1 }],
  ]);
  expect(glyph).toHaveBeenCalledWith(
    [129, 132],
    3,
    { x: 1, y: 2, w: 3, h: 1 },
    2,
    3,
  );
  visit.mockClear();
  for (const tail of [[1], [0, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 4, 4]]) {
    records.splice(8, records.length, ...tail);
    expect(scan()).toBe(false);
  }
  expect(visit).not.toHaveBeenCalled();
  records.splice(8);
  expect(() =>
    tryVisitComponents(
      a,
      width,
      height,
      2,
      () => {
        throw Error("consumer");
      },
      4,
    ),
  ).toThrow("consumer");
  useRuntime({
    maskComponents: () => -1,
    printedGlyphs: (_s, _b, _w, _x, _m, _n, _p, out) => {
      out.set([1, 2, 3, 1, 3, 1, 3, 2, 129, 132]);
      return 10;
    },
  });
  expect(scan()).toBe(false);
  expect(tryPrintedGlyphs(page(), width, bounds, a, 0, glyph)).toBe(false);
});

it("checks cancellation at band boundaries and never swallows the caller's exception", () => {
  const check = vi.fn(),
    pixels = page(),
    output = tensor(),
    bands: number[][] = [];
  useRuntime({
    detectorInput(src, bytes, out, count, dims, len, y, end) {
      expect(src).toBe(pixels);
      expect(out).toBe(output);
      expect([bytes, count, len, ...dims]).toEqual([
        n * 4,
        output.length,
        6,
        64,
        64,
        64,
        150,
        56,
        143,
      ]);
      bands.push([y, end]);
      return 1;
    },
  });
  expect(tryDetectorInput(pixels, output, detector, check)).toBe(true);
  expect(bands).toEqual([
    [0, 128],
    [128, 150],
  ]);
  expect(check).toHaveBeenCalledTimes(3);
  expect(() =>
    tryDetectorInput(pixels, output, detector, () => {
      throw Error("stop");
    }),
  ).toThrow("stop");
  useRuntime({ detectorInput: () => 0 });
  expect(tryDetectorInput(pixels, output, detector, check)).toBe(false);
  expect(
    tryDetectorInput(pixels, output, { ...detector, lines: 0 }, check),
  ).toBe(false);
  expect(tryDetectorInput(pixels, output.subarray(1), detector, check)).toBe(
    false,
  );
});

it("retains the query offset, clip rectangle and valid portable layout grid", () => {
  const size = KOHARU_LAYOUT_MASK_SIZE,
    dims = size * size;
  const data = new Float32Array(dims * 2 + 1).subarray(1);
  data.fill(7, dims);
  useRuntime({
    layoutMask(src, len, side, x, y, out) {
      expect(src.buffer).toBe(data.buffer);
      expect([src.byteOffset, len, side, x, y]).toEqual([
        4 * (dims + 1),
        dims,
        size,
        size,
        size,
      ]);
      out.set(src);
      return 1;
    },
    clipLogits(src, len, w, ...box) {
      expect([len, w, ...box]).toEqual([
        dims,
        size,
        (size * 9) / 64,
        0,
        (size * 31) / 64,
        (size * 60) / 64,
      ]);
      src[0] = -2;
      return 1;
    },
    claimLogits: () => 1,
    mergeLogits: () => 1,
  });
  const m = copyInstanceMask({ data }, 1, image);
  expect(m.logits[0]).toBe(7);
  clipLetteringMask(m, [10, 20, 30, 40], image);
  expect(m.logits[0]).toBe(-2);
  expect(layout.tryClaimLogits(m.logits, new Uint8Array(dims))).toBe(true);
  expect(layout.tryMergeLogits(m.logits, new Float32Array(dims))).toBe(true);
  useRuntime({});
  const plain = copyInstanceMask({ data }, 1, { width: 80, height: 40 });
  expect(plain.logits.length).toBe(dims / 2);
  clipLetteringMask(plain, [25, 10, 55, 30], { width: 80, height: 40 });
  expect(plain.logits[0]).toBe(-1);
  expect(
    plain.logits[plain.width * Math.floor(plain.height / 2) + plain.width / 2],
  ).toBe(7);
  expect(() => copyInstanceMask({ data: [NaN] }, 0, image)).toThrow(
    /KoharuLayout/,
  );
});

it("distinguishes an empty detection and a rejected cut from a missing backend", () => {
  const a = mask(),
    b = mask(),
    m = grid();
  const left = candidate(a),
    right = candidate(b);
  left.sourceMasks.push(b);
  useRuntime({
    detectionMask(src, out, len, w, tail, gain, stats) {
      expect(src).toBe(m.logits);
      expect([len, w, tail, gain]).toEqual([n, 64, 0.01, 1.25]);
      out[64] = 1;
      stats.set([1, 0, 1, 1, 2]);
      return 1;
    },
    maskProfile(_m, _len, _w, out) {
      out.set([1, 0, 1, 1]);
      out[4 + width] = 1;
      return 1;
    },
    maskIntersection: () => 0,
    maskUnion(src, dst) {
      dst.set(src);
      return 1;
    },
    losslessCut(_a, _b, _protect, len, plan, size, boxes) {
      expect([len, size, ...plan.subarray(-3)]).toEqual([n, 15, 64, 64, 2]);
      boxes.set([0, 0, 30, 40, 32, 0, 64, 40]);
      return 1;
    },
  });
  const hit = ocr.tryDetectionMask(m, 0.01, 1.25);
  assert(hit);
  expect(hit.area).toBe(1);
  expect(hit.box).toEqual([0, 1, 1, 2]);
  expect(hit.mask[64]).toBe(1);
  const profile = ocr.tryMaskProfile(hit.mask, width, height);
  assert(profile);
  expect([
    profile.area,
    profile.sumX,
    profile.sumY,
    profile.columns[0],
    profile.rows[1],
  ]).toEqual([1, 0, 1, 1, 1]);
  expect(ocr.tryMaskIntersection(a, b)).toBe(0);
  const cut = () => ocr.tryLosslessCut(left, right, 64, 64, 2);
  expect(cut()).toEqual({ first: [0, 0, 30, 40], second: [32, 0, 64, 40] });
  useRuntime({
    detectionMask: () => 0,
    maskIntersection: () => n + 1,
    losslessCut: () => 0,
    maskUnion: () => 1,
  });
  expect(ocr.tryDetectionMask(m, 0, 1)).toBeNull();
  expect(cut()).toBeNull();
  expect(ocr.tryMaskIntersection(a, b)).toBeUndefined();
  left.sourceMasks = [];
  expect(cut()).toBeUndefined();
  left.protectedMask = shared();
  expect(cut()).toBeUndefined();
  expect(ocr.tryMaskUnion([a], b)).toBe(b);
  for (const invalid of [a, a.subarray(1), shared()]) {
    expect(ocr.tryMaskUnion([a], invalid)).toBeUndefined();
  }
  useRuntime({ maskUnion: () => 0 });
  expect(ocr.tryMaskUnion([a])).toBeUndefined();
});

it("reuses one contiguous field for each owner, and rejects independently allocated maps", () => {
  const m = grid();
  useRuntime({
    ownershipField(src, len, w, plan, size, cost, distances) {
      expect(src).toBe(m.logits);
      expect([len, w, size, ...plan.slice(0, 3)]).toEqual([
        n,
        64,
        11,
        1,
        2,
        12,
      ]);
      cost[0] = 2;
      distances[n] = 5;
      return 1;
    },
    partitionMask(src, dst, len, w, plan, _size, costs, cn, maps, mn) {
      expect(src).toBe(region.mask);
      expect([len, w, plan[2], plan[3], plan[4]]).toEqual([n, 64, 1, 1, 1]);
      if (costs)
        expect([costs[0], cn, maps?.[n], mn]).toEqual([2, n, 5, 2 * n]);
      else expect([cn, maps, mn]).toEqual([0, null, 0]);
      dst[17] = 1;
      return 1;
    },
  });
  const field = tryOwnershipField(m, [word, bounds], 1, 2, 12);
  assert(field);
  expect(field.distances[1].buffer).toBe(field.distances[0].buffer);
  const owner = { ...field, ownerIndex: 1 };
  const clip = () =>
    tryOwnershipPartition(
      region,
      { ...partition, maskOwnership: owner },
      policy,
    );
  expect(clip()?.mask[17]).toBe(1);
  expect(tryOwnershipPartition(region, partition, policy)?.area).toBe(1);
  owner.distances = owner.distances.map((d) => d.slice());
  expect(clip()).toBeUndefined();
  owner.distances = [];
  expect(clip()).toBeUndefined();
  expect(tryOwnershipPartition(region, partition, [1])).toBeUndefined();
  useRuntime({ ownershipField: () => 0, partitionMask: () => -1 });
  expect(tryOwnershipField(m, [word, bounds], 1, 2, 12)).toBeNull();
  expect(tryOwnershipPartition(region, partition, policy)).toBeUndefined();
});

it("passes page coordinates and strip origins to the projection bridge", () => {
  const data = mask(),
    out = mask(),
    m = { ...grid(), strip: { y: 12, height: 100, first: 3, rows: 90 } };
  useRuntime({
    projectMask(src, len, dst, count, frames) {
      expect([src === data, dst === out, len, count, ...frames]).toEqual([
        true,
        true,
        n,
        n,
        0,
        0,
        64,
        64,
        7,
        0,
        64,
        64,
      ]);
      return 1;
    },
    maskBounds(_s, _l, _w, frame) {
      frame.set([1, 3, 14, 28]);
      return 1;
    },
    instanceMask(logits, len, dst, size, plan) {
      expect(logits).toBe(m.logits);
      expect([len, dst === out, size, ...plan.slice(8)]).toEqual([
        n,
        true,
        n,
        64,
        64,
        64,
        90,
        3,
        12,
        100,
      ]);
      return 1;
    },
    square(_m, dst) {
      dst[10] = 1;
      return 1;
    },
  });
  expect(windows.tryProjectMask(data, bounds, out, { ...bounds, x: 7 })).toBe(
    true,
  );
  expect(windows.tryMaskBounds(data, width, bounds)).toEqual({
    x: 1,
    y: 3,
    w: 14,
    h: 28,
  });
  expect(windows.tryInstanceMask(out, bounds, m, image, bounds)).toBe(true);
  expect(windows.trySquareDilation(data, width, 2)?.[10]).toBe(1);
  useRuntime({ maskBounds: () => 0, instanceMask: () => 0 });
  expect(windows.tryMaskBounds(data, width, bounds)).toBeNull();
  expect(windows.tryInstanceMask(out, bounds, grid(), image, bounds)).toBe(
    false,
  );
  useRuntime({
    maskBounds(_s, _n, _w, frame) {
      frame[0] = 2;
      return 1;
    },
  });
  expect(windows.tryMaskBounds(data, width, bounds)).toBeUndefined();
  expect(
    windows.tryInstanceMask(out, bounds, m, { ...image, width: 0 }, bounds),
  ).toBeUndefined();
  expect(
    windows.tryInstanceMask(
      out,
      bounds,
      { ...m, strip: { ...m.strip, rows: -1 } },
      image,
      bounds,
    ),
  ).toBeUndefined();
});

it("reads paper fit confidence, colour and negative decisions without stretching the crop", () => {
  const src = page(),
    a = mask(),
    tone = grid().logits;
  const run = () =>
    [
      paper.tryPaperFit(src, width, bounds, word),
      paper.tryPrintedPigment(a, width, height),
      paper.tryFlatDialogue(src, width, bounds, word, 18),
      paper.tryPrintedKeyline(bounds, a, tone, true),
    ] as const;
  useRuntime({
    fitPaper(b, _len, w, cols, x, y, r, h, colors, _c, residual, _r, stats) {
      expect([b.byteOffset, w, cols, x, y, r, h]).toEqual([
        3,
        width,
        width,
        8,
        9,
        22,
        30,
      ]);
      colors[0] = 223;
      residual[0] = 26;
      stats.set([0.75, 1]);
      return 1;
    },
    printedPigment(_src, _n, _w, dst) {
      dst[3] = 1;
      return 1;
    },
    flatDialogue(_page, _len, plan, _p, dst, _d, color) {
      expect(Array.from(plan)).toEqual([0, 0, 64, 64, 8, 9, 22, 30, 64, 18]);
      dst[21] = 1;
      color.set([201, 202, 207]);
      return 1;
    },
    printedKeyline(_src, _tone, out, _n, _w, sound) {
      out[5] = sound;
      return 1;
    },
  });
  const [fit, marks, flat, key] = run();
  expect([
    fit?.score,
    fit?.saturated,
    fit?.pixels[0],
    fit?.residual[0],
  ]).toEqual([0.75, true, 223, 26]);
  expect([marks?.[3], flat?.data[21], flat?.pixels, key?.data[5]]).toEqual([
    1,
    1,
    Uint8Array.of(201, 202, 207),
    1,
  ]);
  useRuntime({
    fitPaper: () => 0,
    printedPigment: () => 0,
    flatDialogue: () => 0,
    printedKeyline: () => 0,
  });
  expect(run()).toEqual([null, null, null, null]);
  expect(paper.tryPaperFit(src, 1, bounds, word)).toBeUndefined();
  expect(paper.tryFlatDialogue(src, 1, bounds, word, 8)).toBeUndefined();
});

it("reports the balloon mask and the original prompt coverage with BGR ordering", () => {
  const m = mask();
  useRuntime({
    balloonMask(_a, out, _n, _w, erosion) {
      out[0] = erosion;
      return 1;
    },
    balloonDistances(_src, out) {
      out[32] = 3.5;
      return 1;
    },
    balloonFlood(_src, _n, _width, frame, _f, options, _o, out, _len, stats) {
      expect([...frame]).toEqual([0, 0, 64, 64]);
      expect([...options]).toEqual([247, 243, 240, 5, 1, 8, 9, 22, 30]);
      out.fill(1, 0, 16);
      stats.set([16, 0.8, 1, 1]);
      return 1;
    },
    fontCore(_src, _n, _w, _size, _mask, _count, stats) {
      stats.set([2, n / 2]);
      return 1;
    },
  });
  expect(balloon.tryBalloonMask(m, width, height, "fill")?.[0]).toBe(0);
  expect(balloon.tryBalloonMask(m, width, height, "erode")?.[0]).toBe(1);
  expect(balloon.tryBalloonDistances(m, width, height)?.[32]).toBe(3.5);
  expect(balloon.tryBalloonFlood(input, crop, paperRgb, 5)).toMatchObject({
    filledArea: 16,
    promptCoverage: 0.8,
    edgeTouch: 1,
    hasUnrepairablePromptInk: true,
  });
  expect(balloon.trySourceFontCore(page(), width, bounds)).toMatchObject({
    componentCount: 2,
    foregroundRatio: 0.5,
    width,
    height,
  });
  expect(balloon.tryBalloonDistances(shared(), width, height)).toBeUndefined();
  expect(
    balloon.tryBalloonFlood(input, { ...crop, x: -1 }, paperRgb, 1),
  ).toBeUndefined();
});

const wide = { width: 128, height: 128, data: Buffer.alloc(128 * 128 * 4) };
const widePage = () => Buffer.alloc(wide.data.length);
const layer = {
  bounds,
  core: { bounds, data: mask() },
  constraint: null,
  featherPx: 5,
};
const opacity = new Uint8Array(128 * 128);
it("uses compact row storage for all windows and stops before blending an incomplete plan", () => {
  const src = widePage(),
    dest = widePage(),
    mask = opacity;
  const blendSparse = vi.fn(() => 1);
  const merge = () =>
    composite.tryCompositeWindows(
      dest,
      src,
      128,
      128,
      [layer, { ...layer, constraint: layer.core }],
      mask,
    );
  useRuntime({
    alphaPlan(w, h, frames, len, rows) {
      expect([w, h, len, frames.length, rows.length]).toEqual([
        128, 128, 8, 8, 384,
      ]);
      return 128;
    },
    alphaLayer(
      desc,
      _size,
      _rows,
      _r,
      alpha,
      count,
      _core,
      _n,
      allowed,
      allowedLength,
      page,
    ) {
      expect([desc[8], desc[9], alpha.length, count, page === mask]).toEqual([
        128,
        5,
        128,
        128,
        true,
      ]);
      expect(allowedLength).toBe(allowed?.length ?? 0);
      return 1;
    },
    blendSparse,
    blendBinary: () => 1,
    blendPatch(_dest, _b, _src, len, _mask, _m, allow, _a, plan) {
      expect([len, allow, ...plan.slice(-3)]).toEqual([
        n * 4,
        null,
        width,
        2,
        1,
      ]);
      return 1;
    },
  });
  expect(merge()).toBe(true);
  expect(blendSparse).toHaveBeenCalledOnce();
  expect(composite.tryBinaryBlend(dest, src, mask)).toBe(true);
  expect(
    composite.tryBlendPatch(
      dest,
      src,
      layer.core.data,
      width,
      bounds,
      bounds,
      2,
      undefined,
      true,
    ),
  ).toBe(true);
  useRuntime({ alphaPlan: () => -1, alphaLayer: () => 1, blendSparse });
  expect(merge()).toBe(false);
  useRuntime({ alphaPlan: () => 1024, alphaLayer: () => 0, blendSparse });
  expect(merge()).toBe(false);
  expect(blendSparse).toHaveBeenCalledOnce();
  expect(composite.tryBinaryBlend(dest, src, mask, mask)).toBe(false);
  expect(
    composite.tryBinaryBlend(dest, src, dest.subarray(0, mask.length)),
  ).toBe(false);
  expect(
    composite.tryCompositeWindows(dest, src, 128, 128, [
      { ...layer, featherPx: -1 },
    ]),
  ).toBe(false);
});

const positions = Int32Array.from({ length: 512 }, (_, i) => i);
const plan = Int32Array.of(512),
  values = new Float32Array(512),
  rhs = values.slice();
it("exposes bounded Poisson plan views and distinguishes convergence from native failure", () => {
  const build = () => tryPoissonPlan(positions, 64);
  useRuntime({
    poissonPlan(_indices, n, _w, out) {
      out.set([n, 230, 0, 21]);
      out[3 + n * 4] = 9;
      return 3 + 5 * n;
    },
    poissonStep: () => 1,
  });
  const r = build();
  assert(r);
  expect([r.plan.length, r.neighbors[0], r.order[0], r.redCount]).toEqual([
    2563, 21, 9, 230,
  ]);
  expect(r.plan.buffer).toBe(r.order.buffer);
  expect(tryPoissonStep(r.plan, values, rhs)).toBe(true);
  useRuntime({ poissonPlan: () => 8, poissonStep: () => 0 });
  expect(build()).toBeUndefined();
  expect(tryPoissonStep(r.plan, values, rhs)).toBe(false);
  useRuntime({ poissonStep: () => -1 });
  expect(tryPoissonStep(r.plan, values, rhs)).toBeUndefined();
  expect(build()).toBeUndefined();
});

const gray = { ...image, data: grid().logits },
  raster = { ...image, data: page() },
  other = { ...image, data: page() };
const offset = { x: 0, y: 0 },
  identity = { dx: 0, dy: 0, scale: 1 };
it("round-trips finite and absent seam offsets and rejects inconsistent seam grids", () => {
  useRuntime({
    fitRegistration(_src, _other, _n, _w, _frame, _len, mask, _m, out) {
      out.set([3, 1, 1.1, 0, 0, 0]);
      if (mask) out.set([24, 4, 4, NaN, NaN, 0.5, -1], 3);
      return 1;
    },
    compositeRegistered(_base, _bytes, _other, _length, _rect, _words, warp) {
      if (warp.length > 6)
        expect([...warp.slice(6, 10)]).toEqual([NaN, NaN, 0.5, -1]);
      return 1;
    },
  });
  const fit = registration.tryFitRegistration(gray, gray, word, mask());
  assert(fit);
  expect(fit.seams?.offsets.slice(0, 2)).toEqual([null, { dx: 0.5, dy: -1 }]);
  expect(registration.tryFitRegistration(gray, gray, word)).toEqual({
    dx: 3,
    dy: 1,
    scale: 1.1,
  });
  const paint = () =>
    registration.tryCompositeRegistered(
      raster,
      other,
      word,
      offset,
      fit,
      mask(),
      new Float64Array(n),
    );
  expect(paint()).toBe(true);
  expect(
    registration.tryCompositeRegistered(raster, other, word, offset, identity),
  ).toBe(true);
  assert(fit.seams);
  fit.seams.offsets.pop();
  expect(paint()).toBe(false);
  useRuntime({ fitRegistration: () => 1 });
  expect(registration.tryFitRegistration(gray, gray, word)).toBeUndefined();
  useRuntime({
    fitRegistration(_a, _b, _n, _w, _f, _l, _m, _k, out) {
      out.set([1, 1, 1, 24, 6, 4]);
      return 1;
    },
  });
  expect(
    registration.tryFitRegistration(gray, gray, word, mask()),
  ).toBeUndefined();
});

const rgb = { ...image, data: new Uint8Array(n * 3) };
const bgra = { ...image, bgra: page() };
const part = { x1: 2, y1: 7, x2: 10, y2: 18, label: 1 };
const hint = {
  direction: "vertical" as const,
  fallbackGlyphCount: 4,
  lines: [{ ...part, glyphCount: 3 }],
};
const kernel = [{ first: 4, taps: Float64Array.of(0.25, 0.75) }];
const glyphCount = 8 * 96 * 96;

it("keeps image polarity, channel order, component bounds and resampling taps", () => {
  useRuntime({
    fontMorphology(_src, _n, _w, v) {
      v.set([120, 1, 180, 2, 1, 3, 0.5, 16, 244]);
      return 1;
    },
    fontInk(_src, _bytes, _w, pil, gray, labels, _n, words) {
      gray[0] = pil;
      labels[7] = 1;
      words.set([124, 0, 40, 2, 7, 10, 18]);
      return 1;
    },
    fontForeground(_src, _bytes, _w, dst) {
      dst[20] = 1;
      return 1;
    },
    fontView(_src, _bytes, _w, plan, _size, out) {
      expect([...plan]).toEqual([1, 1, 3, 4, 2, 0.25, 0.75, 4, 2, 0.25, 0.75]);
      out.set([1, 2, 3]);
      return 1;
    },
    glyphSupport(_src, _bytes, _w, plan, _size, out) {
      expect([...plan]).toEqual([1, 4, 8, 9, 22, 30, 2, 7, 10, 18, 3]);
      out[0] = 42;
      return 1;
    },
    expressionCells(_src, _n, _w, v) {
      expect([...v]).toEqual([2, 7, 8, 11, 1]);
      return 1;
    },
    textureCells(_src, _n, _w, dark, v) {
      expect([dark, ...v]).toEqual([1, 2, 7, 8, 11, 1]);
      return 1;
    },
  });
  expect(font.tryFontMorphology(rgb)).toMatchObject({
    foregroundPolarity: "dark",
    otsuThreshold: 120,
    backgroundMeanLuma: 244,
  });
  const ink = font.tryFontInk(rgb, "pil");
  assert(ink);
  expect(ink.foregroundPolarity).toBe("light");
  expect(ink.components).toEqual([{ ...part, area: 40 }]);
  expect(ink.grayscale[0]).toBe(1);
  expect(ink.labels[7]).toBe(1);
  expect(font.tryFontForeground(rgb)?.[20]).toBe(1);
  const out = new Float32Array(3);
  expect(font.tryFontView(rgb, out, kernel, kernel, 3)).toBe(true);
  expect([...out]).toEqual([1, 2, 3]);
  expect(font.tryGlyphSupport(bgra, word, hint, glyphCount)?.[0]).toBe(42);
  const cells = new Float32Array(glyphCount * 2);
  const dst = cells.subarray(glyphCount);
  expect(font.tryGlyphSupport(bgra, word, hint, glyphCount, dst)).toBe(dst);
  expect(cells[0]).toBe(0);
  expect(cells[glyphCount]).toBe(42);
  expect(
    font.tryGlyphSupport(bgra, word, hint, glyphCount, cells),
  ).toBeUndefined();
  expect(
    font.tryExpressionCells(ink.labels, 64, [part], new Float32Array(4096)),
  ).toBe(true);
  expect(
    font.tryTextureCells(
      ink.grayscale,
      64,
      true,
      [part],
      new Float32Array(9216),
    ),
  ).toBe(true);
  useRuntime({
    fontMorphology(_src, _n, _w, v) {
      v[0] = NaN;
      return 1;
    },
    fontInk: () => 9999999,
    fontForeground: () => 0,
    glyphSupport: () => 0,
  });
  expect(font.tryFontMorphology(rgb)).toBeUndefined();
  expect(font.tryFontInk(rgb, "opencv")).toBeUndefined();
  expect(font.tryFontForeground(rgb)).toBeNull();
  expect(font.tryGlyphSupport(bgra, word, hint, glyphCount)).toBeNull();
});

it("honours unchanged lettering as a completed alignment and never writes shared planes", () => {
  const a = mask(),
    b = mask(),
    src = page(),
    dst = page();
  useRuntime({
    followInk(_a, _b, out) {
      out[4] = 8;
      return 1;
    },
    growAlpha(_src, out) {
      out[1] = 9;
      return 1;
    },
    alignInk: () => 0,
  });
  expect(letters.tryFollowInk(a, b, 64, 5)?.[4]).toBe(8);
  expect(letters.tryGrowAlpha(a, 64, 64, 3)?.[1]).toBe(9);
  expect(letters.tryAlignInk(src, dst, 64, 64, 1)).toBe(true);
  useRuntime({ alignInk: () => -1 });
  expect(letters.tryAlignInk(src, dst, 64, 64, 1)).toBe(false);
  expect(letters.tryAlignInk(src, src, 64, 64, 1)).toBe(false);
  expect(letters.tryFollowInk(shared(), b, 64, 5)).toBeUndefined();
  expect(letters.tryGrowAlpha(shared(), 64, 64, 1)).toBeUndefined();
});

it("rejects aliased, invalid, oversized and shared data before loading the runtime", () => {
  const acquire = vi.spyOn(binding, "acquireRaster").mockReturnValue(null);
  const a = mask(),
    m = grid(),
    small = a.subarray(1);
  expect(tryVisitComponents(shared(), 64, 64, 1, vi.fn(), 4)).toBe(false);
  expect(tryPrintedGlyphs(page(), width, bounds, a, 5, vi.fn())).toBe(false);
  expect(tryPrintedGlyphs(page(), width - 1, bounds, a, 0, vi.fn())).toBe(
    false,
  );
  expect(ocr.tryDetectionMask({ ...m, width: 63 }, 0, 1)).toBeUndefined();
  expect(ocr.tryMaskProfile(a, width, 0)).toBeUndefined();
  expect(ocr.tryMaskIntersection(a, small)).toBeUndefined();
  expect(
    ocr.tryLosslessCut(candidate(a.subarray(4, 6)), candidate(a), 64, 64, 2),
  ).toBeUndefined();
  expect(layout.tryClipLogits(m, [1, 2, 3, NaN])).toBe(false);
  expect(
    layout.tryLayoutMask(m.logits, 1, width, width, height, grid().logits),
  ).toBe(false);
  expect(
    layout.tryClaimLogits(m.logits, new Uint8Array(m.logits.buffer, 0, n)),
  ).toBe(false);
  expect(layout.tryMergeLogits(m.logits, m.logits)).toBe(false);
  expect(tryOwnershipField(m, [word], 1, 1, 1)).toBeUndefined();
  expect(
    tryOwnershipPartition({ ...region, mask: small }, partition, policy),
  ).toBeUndefined();
  expect(windows.tryProjectMask(a, bounds, a, bounds)).toBe(false);
  expect(windows.tryMaskBounds(a, 63, bounds)).toBeUndefined();
  expect(
    windows.tryInstanceMask(undefined, bounds, m, image, bounds),
  ).toBeUndefined();
  expect(windows.trySquareDilation(a, width, -1)).toBeUndefined();
  expect(paper.tryPrintedPigment(shared(), 64, 64)).toBeUndefined();
  expect(
    paper.tryPaperFit(page(), 64, bounds, { ...word, x: 60 }),
  ).toBeUndefined();
  expect(
    paper.tryFlatDialogue(page(), 64, bounds, { ...word, h: 7 }, 8),
  ).toBeUndefined();
  expect(
    paper.tryPrintedKeyline(bounds, a, m.logits.subarray(2), false),
  ).toBeUndefined();
  expect(balloon.tryBalloonMask(a, 0, 64, "fill")).toBeUndefined();
  expect(balloon.trySourceFontCore(page(), 0, bounds)).toBeUndefined();
  expect(balloon.tryBalloonDistances(small, width, height)).toBeUndefined();
  expect(
    balloon.tryBalloonFlood(input, { ...crop, height: 70000 }, paperRgb, 1),
  ).toBeUndefined();
  expect(composite.tryBinaryBlend(wide.data, wide.data, opacity)).toBe(false);
  expect(
    composite.tryBlendPatch(
      page(),
      page(),
      a,
      64,
      bounds,
      bounds,
      256,
      a,
      true,
    ),
  ).toBe(false);
  expect(tryPoissonPlan(positions.subarray(1), 64)).toBeUndefined();
  expect(tryPoissonStep(plan, rhs, rhs)).toBeUndefined();
  expect(
    registration.tryFitRegistration(gray, gray, bounds, small),
  ).toBeUndefined();
  expect(
    registration.tryCompositeRegistered(
      raster,
      raster,
      bounds,
      offset,
      identity,
    ),
  ).toBe(false);
  const invalid = { ...rgb, width: 0 };
  expect(font.tryFontInk(invalid, "pil")).toBeUndefined();
  expect(font.tryFontMorphology(invalid)).toBeUndefined();
  expect(font.tryFontForeground(invalid)).toBeUndefined();
  expect(font.tryGlyphSupport(bgra, word, hint, 1)).toBeUndefined();
  expect(
    font.tryFontView(rgb, new Float32Array(rgb.data.buffer), kernel, kernel, 1),
  ).toBe(false);
  expect(
    font.tryExpressionCells(positions, 64, [part], new Float32Array(1)),
  ).toBe(false);
  expect(
    font.tryTextureCells(shared(), 64, true, [part], new Float32Array(9216)),
  ).toBe(false);
  expect(acquire).not.toHaveBeenCalled();
});

it.each(["unavailable", "throwing"] as const)(
  "requests a portable retry for a %s runtime",
  (mode) => {
    const error = Error("native callback failed");
    const broken = vi.fn(() => {
      throw error;
    });
    const disable = vi.spyOn(binding, "disableRaster").mockReturnValue(false);
    useRuntime(mode === "throwing" ? new Proxy({}, { get: () => broken }) : {});
    const a = mask(),
      b = mask(),
      m = grid(),
      src = page(),
      dst = page();
    const retry = [
      () => tryDetectorInput(src, tensor(), detector, vi.fn()),
      () =>
        layout.tryLayoutMask(m.logits, 0, width, width, height, grid().logits),
      () => layout.tryClaimLogits(m.logits, b),
      () => layout.tryClipLogits(m, [1, 2, 20, 30]),
      () => layout.tryMergeLogits(m.logits, grid().logits),
      () => windows.tryProjectMask(a, bounds, b, bounds),
      () => tryPrintedGlyphs(src, width, bounds, a, 6, vi.fn()),
      () => tryVisitComponents(a, 64, 64, 1, vi.fn(), 8),
      () => composite.tryBinaryBlend(wide.data, widePage(), opacity),
      () =>
        composite.tryCompositeWindows(wide.data, widePage(), 128, 128, [layer]),
      () =>
        composite.tryBlendPatch(src, dst, a, width, bounds, bounds, 1, b, true),
      () => letters.tryAlignInk(src, dst, width, height, 1),
      () =>
        registration.tryCompositeRegistered(
          raster,
          other,
          bounds,
          offset,
          identity,
        ),
      () => font.tryFontView(rgb, new Float32Array(3), kernel, kernel, 3),
      () =>
        font.tryExpressionCells(positions, 64, [part], new Float32Array(4096)),
      () => font.tryTextureCells(a, 64, true, [part], new Float32Array(9216)),
    ];
    const unmeasured = [
      () => ocr.tryDetectionMask(m, 0, 1),
      () => ocr.tryMaskIntersection(a, b),
      () => ocr.tryMaskProfile(a, 64, 64),
      () => ocr.tryMaskUnion([a, b]),
      () => tryOwnershipField(m, [word, bounds], 1, 1, 0),
      () => tryOwnershipPartition(region, partition, policy),
      () => windows.tryMaskBounds(a, width, bounds),
      () => windows.trySquareDilation(a, width, 1),
      () => windows.tryInstanceMask(b, bounds, m, image, bounds),
      () => paper.tryPaperFit(src, width, bounds, word),
      () => paper.tryPrintedPigment(a, width, height),
      () => paper.tryFlatDialogue(src, width, bounds, word, 8),
      () => paper.tryPrintedKeyline(bounds, a, m.logits, true),
      () => balloon.trySourceFontCore(src, width, bounds),
      () => balloon.tryBalloonMask(a, width, height, "fill"),
      () => balloon.tryBalloonDistances(a, width, height),
      () => balloon.tryBalloonFlood(input, crop, paperRgb, 2),
      () => tryPoissonPlan(positions, 64),
      () => tryPoissonStep(plan, values, rhs),
      () => registration.tryFitRegistration(gray, gray, word),
      () => letters.tryFollowInk(a, b, width, 1),
      () => letters.tryGrowAlpha(a, width, height, 2),
      () => font.tryFontMorphology(rgb),
      () => font.tryFontInk(rgb, "opencv"),
      () => font.tryFontForeground(rgb),
      () => font.tryGlyphSupport(bgra, word, hint, glyphCount),
    ];
    for (const run of retry) expect(run()).toBe(false);
    for (const run of unmeasured) expect(run()).toBeUndefined();
    if (mode === "throwing")
      useRuntime({ maskUnion: () => 1, losslessCut: broken });
    expect(
      ocr.tryLosslessCut(candidate(a), candidate(b), width, height, 1),
    ).toBeUndefined();
    expect(disable).toHaveBeenCalledTimes(
      mode === "throwing" ? retry.length + unmeasured.length + 1 : 0,
    );
    if (mode === "throwing") expect(disable).toHaveBeenLastCalledWith(error);
  },
);

it("discards incomplete claims without returning partly owned windows", () => {
  const source = [{ bounds, data: mask().fill(255) }],
    plan = () => n;
  const run = (windows = source, w = 2400, h = 3200) =>
    composite.tryExclusiveWindows(w, h, windows, windows, windows, [1]);
  const claimWindow = vi.fn(() => 1),
    ownedWindow = vi.fn(() => 1);
  useRuntime({ alphaPlan: plan, claimWindow, ownedWindow });
  expect(run([])).toBeUndefined();
  expect(run(source, 0)).toBeUndefined();
  expect(run(source, width, height)).toBeUndefined();
  const result = run();
  expect(result?.[0].input.data).not.toBe(result?.[0].core.data);
  expect(claimWindow).toHaveBeenCalledOnce();
  useRuntime({ alphaPlan: plan });
  expect(run()).toBeUndefined();
  useRuntime({ alphaPlan: plan, claimWindow });
  expect(run()).toBeUndefined();
  useRuntime({ alphaPlan: () => -1, claimWindow, ownedWindow });
  expect(run()).toBeUndefined();
  useRuntime({ alphaPlan: plan, claimWindow: () => 0, ownedWindow });
  expect(run()).toBeUndefined();
  useRuntime({
    alphaPlan: plan,
    claimWindow,
    ownedWindow: ownedWindow.mockReturnValueOnce(0),
  });
  expect(run()).toBeUndefined();
  ownedWindow.mockReturnValueOnce(1).mockReturnValueOnce(0);
  expect(run()).toBeUndefined();
  const disabled = vi.spyOn(binding, "disableRaster").mockReturnValue(false);
  const error = Error("plan failure");
  useRuntime({
    alphaPlan() {
      throw error;
    },
    claimWindow,
    ownedWindow,
  });
  expect(run()).toBeUndefined();
  expect(disabled).toHaveBeenCalledWith(error);
  expect(source[0].data.every((v) => v === 255)).toBe(true);
});

it("leaves mismatched detector grids to the coordinate-aware fallback", () => {
  const src = {
    maskWidth: 32,
    maskHeight: 32,
    mask: new Uint8Array(1024),
    gridBox: [0, 0, 32, 32] as [number, number, number, number],
  };
  const thin = { ...src, maskWidth: 16, maskHeight: 64 };
  const short = { ...src, mask: src.mask.subarray(1) };
  expect(ocr.tryGridOverlap(src, thin)).toBeUndefined();
  expect(ocr.tryChildCoverage(src, thin, src)).toBeUndefined();
  expect(ocr.tryChildCoverage(src, src, short)).toBeUndefined();
  useRuntime({ detectionMoments: () => undefined });
  expect(
    ocr.tryUntrimmedDetection(
      { logits: new Float32Array(1024), width: 32, height: 32 },
      { imageWidth: 200, imageHeight: 240 },
    ),
  ).toBeUndefined();
});

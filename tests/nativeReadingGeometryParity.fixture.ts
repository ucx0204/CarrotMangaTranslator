import { deepStrictEqual } from "node:assert/strict";
import { verifyStripGeometry } from "./nativeReadingGeometryStrip.fixture";
import { verifyBubblePadding } from "./nativeReadingGeometryProfile.fixture";
import { assert, expect, it } from "vitest";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import {
  KOHARU_LAYOUT_MASK_SIZE,
  KOHARU_LAYOUT_QUERY_COUNT,
} from "../src/main/bubbleLayout/constants";
import { parseKoharuLayoutOutputs } from "../src/main/bubbleLayout/outputs";
import {
  convertBgraBitmapToRgbChw,
  opaquePage,
} from "../src/main/bubbleLayout/preprocess";
import {
  createFontSupportReader,
  prepareFontMatchingBlockViews,
} from "../src/main/pipeline/fontMatchingPagePixelPreprocessing";
import { prepareFontExpressionSupport } from "../src/main/pipeline/fontMatchingExpressionSupport";
import { prepareFontTextureSupport } from "../src/main/pipeline/fontMatchingTextureSupport";
import {
  compare,
  useRuntime as stubRaster,
} from "./nativeRasterCompare.fixture";

const full = { x: 0, y: 0, w: 1000, h: 1000 };

function strokes(inverted: boolean) {
  const width = 149;
  const height = 103;
  const bgra = new Uint8Array(width * height * 4 + 3).subarray(3);
  bgra.fill(inverted ? 12 : 244);
  function fill(x: number, y: number, w: number, h: number) {
    for (let j = y; j < y + h; j++) {
      for (let i = x; i < x + w; i++) {
        const n = (7 * i + 13 * j) % 31;
        bgra.set(
          inverted ? [223, 211 + n, 176, 33] : [32, n, 79, 203],
          (j * width + i) * 4,
        );
      }
    }
  }
  // Tied sizes, a long clipped edge, near-adjacent shadows and a hollow
  // stroke with a completely separate mark inside its bounding rectangle.
  fill(0, 8, 6, 29);
  for (let i = 0; i < 23; i++) {
    const x = 10 + Math.floor(i / 6) * 20;
    const y = 2 + (i % 6) * 16;
    fill(x, y, 13, 4);
    fill(x, y, 5, 13);
  }
  fill(92, 11, 45, 5);
  fill(92, 55, 45, 5);
  fill(92, 16, 5, 39);
  fill(132, 16, 5, 39);
  fill(110, 28, 13, 16);
  return { width, height, bgra };
}

function verifyFontSupport() {
  it("keeps grayscale, selection order, overlap, polarity and each tensor value across sequential reads", () => {
    for (const inverted of [false, true]) {
      const page = strokes(inverted);
      const original = page.bgra.slice();
      for (const kind of ["expression", "texture"] as const) {
        const fallback =
          kind === "expression"
            ? prepareFontExpressionSupport
            : prepareFontTextureSupport;
        const result = compare(["fontSupport"], () => {
          const read = createFontSupportReader(page, kind, fallback);
          return [
            full,
            { x: 594, y: 51, w: 387, h: 590 },
            { x: 680, y: 730, w: 290, h: 241 },
            { x: -9, y: 137.125, w: 531.2, h: 340.9 },
            full,
          ].map((bbox) => {
            const value = read(bbox);
            return value && { ...value, values: value.values.slice() };
          });
        });
        expect(result[0]?.count).toBe(kind === "expression" ? 16 : 8);
        expect(result[1]?.count).toBe(2);
        expect(result[2]).toBeNull();
        deepStrictEqual(result[0], result[4]);
      }
      deepStrictEqual(page.bgra, original);
    }
  });

  it("keeps page workspaces separate and stops on cancellation", () => {
    const source = strokes(false);
    const controller = new AbortController();
    const create = () =>
      createFontSupportReader(
        source,
        "texture",
        prepareFontTextureSupport,
        controller.signal,
      );
    const first = create();
    const second = create();
    const initial = first(full);
    const next = second(full);
    expect(initial).not.toBeNull();
    expect(initial?.values.buffer).not.toBe(next?.values.buffer);
    expect(first(full)?.values.buffer).toBe(initial?.values.buffer);
    controller.abort();
    expect(() => first(full)).toThrow();
  });

  it("falls back for an older sampler, a declined plan and invalid results", () => {
    const page = strokes(false);
    const small = { x: 30, y: 60, w: 67, h: 90 };
    const runtime: {
      fontSupport?: NonNullable<
        Parameters<typeof stubRaster>[0]["fontSupport"]
      >;
    } = {};
    const use = stubRaster(runtime);
    try {
      const expected = prepareFontExpressionSupport(page, full);
      const smallExpected = prepareFontExpressionSupport(page, small);
      const read = createFontSupportReader(
        page,
        "expression",
        prepareFontExpressionSupport,
      );
      deepStrictEqual(read(full), expected);
      deepStrictEqual(read(small), smallExpected);
      expect(read({ ...full, x: NaN })).toBeNull();
      for (const status of [undefined, 17, 1]) {
        runtime.fontSupport = (_width, _page, _frame, threshold) => {
          if (status === 1) threshold[0] = 301;
          return status;
        };
        deepStrictEqual(read(full), expected);
      }
    } finally {
      use.mockRestore();
    }
  });
}

function verifyFontWindows() {
  const reserve = (length: number) => new Float32Array(length).fill(NaN);
  it("composes a clipped glyph and context directly from offset BGRA into a reused slot", () => {
    for (const monochrome of [true, false]) {
      const page = strokes(monochrome);
      if (monochrome) {
        for (let i = 0; i < page.bgra.length; i += 4)
          page.bgra[i] = page.bgra[i + 2] = page.bgra[i + 1];
      }
      const crop = { x: -9, y: 37.5, w: 722, h: 958 };
      const original = page.bgra.slice();
      const reference = compare(["fontPlanes"], () =>
        prepareFontMatchingBlockViews(page, crop),
      );
      const sampled = compare(["fontMeasure", "fontWindow"], () =>
        prepareFontMatchingBlockViews(page, crop, undefined, reserve),
      );
      expect(sampled).not.toBeNull();
      deepStrictEqual(sampled, reference);
      deepStrictEqual(page.bgra, original);
    }
  });

  it("reuses axis storage without writing into the other dimension or a previous view", () => {
    const lib = acquireRaster();
    const build = lib?.fontAxis;
    assert(build);
    const page = strokes(false);
    const raw = new Set<ArrayBufferLike>();
    const plans = new Set<ArrayBufferLike>();
    const use = stubRaster({
      ...lib,
      fontAxis(input, target, taps, output) {
        raw.add(taps.buffer);
        if (target[0] !== 224) plans.add(output.buffer);
        return build(input, target, taps, output);
      },
    });
    try {
      const sample = (box: typeof full) =>
        prepareFontMatchingBlockViews(page, box, undefined, reserve);
      const first = sample(full);
      assert(first);
      const saved = first.pixelValues.slice();
      assert(sample({ ...full, w: 370 }));
      deepStrictEqual(sample(full), first);
      deepStrictEqual(first.pixelValues, saved);
      expect(raw.size).toBe(1);
      expect(plans.size).toBe(2);
    } finally {
      use.mockRestore();
    }
  });

  it("preserves local abstention, cancellation and the older raw-crop path", () => {
    const blank = strokes(false);
    blank.bgra.fill(255);
    const prepare = (source: typeof blank, signal?: AbortSignal) =>
      prepareFontMatchingBlockViews(source, full, signal, reserve);
    expect(compare(["fontMeasure"], () => prepare(blank))).toBeNull();
    const page = strokes(true);
    const reference = prepareFontMatchingBlockViews(page, full);
    assert(reference);
    const lib = acquireRaster();
    assert(lib?.fontMeasure);
    const measure = lib.fontMeasure;
    const use = stubRaster({ ...lib, fontMeasure: undefined });
    try {
      deepStrictEqual(prepare(page), reference);
      use.mockReturnValue({
        ...lib,
        fontMeasure: () => 1, // Missing bounds in a malformed report.
      });
      deepStrictEqual(prepare(page), reference);
      use.mockReturnValue({
        ...lib,
        fontMeasure: (width, data, rect, mask, values) => {
          const status = measure(width, data, rect, mask, values);
          values[2] = NaN;
          return status;
        },
      });
      deepStrictEqual(prepare(page), reference);
      const cancel = new AbortController();
      use.mockReturnValue({
        ...lib,
        fontMeasure: (...args) => {
          cancel.abort();
          return measure(...args);
        },
      });
      expect(() => prepare(page, cancel.signal)).toThrow();
    } finally {
      use.mockRestore();
    }
  });

  it("falls back when the window stage declines, and rejects overlapping or truncated slots", () => {
    const page = strokes(false);
    const reference = prepareFontMatchingBlockViews(page, full);
    assert(reference);
    const use = stubRaster({ ...acquireRaster(), fontWindow: () => undefined });
    try {
      deepStrictEqual(
        prepareFontMatchingBlockViews(page, full, undefined, reserve),
        reference,
      );
      const slot = reserve(reference.pixelValues.length);
      const bgra = new Uint8Array(slot.buffer, 0, page.bgra.length);
      bgra.set(page.bgra);
      const shared = { ...page, bgra };
      for (const out of [slot, reserve(slot.length - 1)]) {
        expect(() =>
          prepareFontMatchingBlockViews(shared, full, undefined, () => out),
        ).toThrow("Invalid font view destination.");
      }
      deepStrictEqual(page.bgra, bgra);
      const stopped = new AbortController();
      expect(() =>
        prepareFontMatchingBlockViews(page, full, stopped.signal, (n) => {
          stopped.abort();
          return reserve(n);
        }),
      ).toThrow();
    } finally {
      use.mockRestore();
    }
  });
}

function verifyDetectorInput() {
  it("keeps fractional mask projections, clipping, sound-effect merges and shared pixels", () => {
    const count = KOHARU_LAYOUT_QUERY_COUNT;
    const side = KOHARU_LAYOUT_MASK_SIZE;
    const ids = [3, 17, 92, 100];
    const dets = new Float32Array(count * 4);
    const labels = new Float32Array(count * 5).fill(-12);
    const masks = new Float32Array(ids.length * side * side + 3).subarray(3);
    for (const [index, query] of ids.entries()) {
      dets.set([0.31, 0.44, 0.23, 0.32], query * 4);
      labels[query * 5 + [1, 1, 0, 2][index]] = 8 - index;
      for (let i = 0; i < side * side; i++) {
        masks[index * side * side + i] = (((i + index) % 23) - 6) / 3;
      }
    }
    const outputs = {
      dets: { dims: [1, count, 4], data: dets },
      labels: { dims: [1, count, 5], data: labels },
      masks: { dims: [1, ids.length, side, side], data: masks },
      queries: { dims: [ids.length], data: Int32Array.from(ids) },
    };
    for (const [width, height] of [
      [1125, 1600],
      [933, 650],
    ]) {
      const detections = compare(
        ["layoutMask", "clipLogits", "mergeLogits", "claimLogits"],
        () => parseKoharuLayoutOutputs(outputs, { width, height }),
      );
      expect(detections.map(({ label }) => label)).toEqual([
        "onomatopoeia",
        "text",
        "bubble",
      ]);
    }
  });

  it("reads opacity within the exact bitmap view, including the last pixel", () => {
    const width = 37;
    const height = 33;
    const length = width * height * 4;
    for (const bytes of [
      Buffer.alloc(length + 7),
      new Uint8Array(length + 7),
    ]) {
      const view = bytes.subarray(3, 3 + length);
      view.fill(255);
      const opaque = () =>
        compare(["frameOpaque"], () => opaquePage(view, width, height));
      expect(opaque()).toBe(true);
      view[length - 1] = 254;
      expect(opaque()).toBe(false);
      expect(opaquePage(view, width + 1, height)).toBe(false);
    }
  });

  it("matches every detector channel across resampling ratios and 128-row stripes", () => {
    for (const [w, h, side] of [
      [1, 1, 64],
      [17, 1, 237],
      [1, 73, 211],
      [65, 97, 97],
      [119, 142, 267],
      [361, 233, 217],
      [343, 621, 129],
    ]) {
      const bitmap = new Uint8Array(w * h * 4 + 1).subarray(1);
      for (let i = 0; i < w * h; i++) {
        const value = i * 127 + Math.floor(i / w) * 91;
        bitmap.fill(value, i * 4, i * 4 + 3);
        bitmap[4 * i + 3] = i;
      }
      const render = () =>
        compare(["detectorInput"], () =>
          convertBgraBitmapToRgbChw(bitmap, w, h, undefined, side),
        );
      render();
      // The last source row may turn a single stripe into an RGB stripe.
      bitmap[bitmap.length - 2] ^= 255;
      render();
      for (let i = 0; i < w * h; i++) bitmap[4 * i] = i * 23 + 67;
      render();
    }
  });
}

export function verifyReadingGeometryStages() {
  verifyDetectorInput();
  verifyStripGeometry();
  verifyBubblePadding();
  verifyFontSupport();
  verifyFontWindows();
}

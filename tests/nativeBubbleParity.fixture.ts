import { expect, it, vi } from "vitest";
import { buildBubbleShapeProfile } from "../src/main/bubbleLayout/bubbleShapeProfileBuilder";
import { refineKoharuBubbleMask } from "../src/main/bubbleLayout/koharuMaskRefinement";
import { tryBubbleBands } from "../src/main/runtimeSupport/nativeBalloon";
import { tryLayoutRegions } from "../src/main/runtimeSupport/nativeWindows";
import {
  compare,
  useRuntime as mockRaster,
  ink,
  size,
  frame,
  word,
  width,
  height,
} from "./nativeRasterCompare.fixture";

const prompt = {
  imageWidth: width,
  imageHeight: height,
  bubbleBox: frame,
  promptBoxes: [word],
  policy: "balanced" as const,
  fontSizePx: 24,
  outlineWidthPx: 2,
};
function splitMask(w: number, h: number) {
  const mask = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const inside = x < w * 0.4 || x > w * 0.6,
        wall = y < 8 || y > h - 9;
      if ((inside || wall) && y !== Math.floor(h * 0.6))
        mask[y * w + x] = x % 2 ? 255 : 1;
    }
  return mask;
}
export function verifyBubbleStages() {
  it("intersects all nonzero samples across a band, keeping the first longest interval on either axis", () => {
    for (const [w, h] of [
      [31, 39],
      [197, 202],
      [461, 19],
      [272, 305],
    ]) {
      const mask = splitMask(w, h);
      const region = {
        width: w,
        height: h,
        bounds: { x: 7, y: 5, w, h },
        area: mask.filter(Boolean).length,
        mask,
      };
      for (const renderDirection of ["horizontal", "vertical"] as const) {
        const layout = compare(["bubbleBands"], () =>
          buildBubbleShapeProfile({
            regions: [region],
            pageWidth: w + 18,
            pageHeight: h + 23,
            renderDirection,
            sourceDirection: "vertical",
            confidence: 0.89,
            modelId: "Koharu",
            sourceImageRevision: "test",
            insetPx: 0,
            regionGapPx: 1,
          }),
        );
        expect(layout?.bubbleLayout.regions.length).toBe(1);
      }
    }
  });
  it("fuses logit sampling, approval and separation for rendering and source erasure with fractional strips", () => {
    for (const crop of [false, true]) {
      const w = 53,
        h = 47;
      const logits = Float32Array.from(splitMask(w, h), (v) =>
        v ? 3.5 : -2.5,
      );
      const mask = {
        width: w,
        height: h,
        logits,
        ...(crop ? { strip: { rows: 62, first: 7, y: 12, height: 107 } } : {}),
      };
      const old = logits.slice();
      for (const sourceEraseMask of [false, true]) {
        const result = compare(["layoutRegions"], () =>
          refineKoharuBubbleMask({
            ...prompt,
            bubbleBox: { x: -2.1, y: 3.1, w: 128.6, h: 123.9 },
            promptBoxes: [
              { x: 2.2, y: 21.5, w: 26, h: 75.4 },
              { x: 79, y: 74, w: 65, h: 64 },
            ],
            sourceEraseMask,
            mask,
          }),
        );
        expect(result?.regions.length).toBeGreaterThan(0);
      }
      expect(logits).toEqual(old);
    }
  });
  it("declines insufficient evidence, keeping independent masks when component boxes cannot share crop-sized output", () => {
    const logits = new Float32Array(ink.length).fill(-2);
    const mask = { ...size, logits };
    const run = () => refineKoharuBubbleMask({ ...prompt, mask });
    expect(compare(["layoutRegions"], run)).toBeNull();
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (
          x < 4 ||
          x > 123 ||
          y < 4 ||
          y > 123 ||
          (x >= 30 && x < 91 && y >= 27 && y < 92)
        )
          logits[y * width + x] = 2;
    expect(compare(["instanceMask"], run)?.regions).toHaveLength(2);
  });
  it("returns to the portable path for invalid extents, grids or unsupported pitches", () => {
    const region = { ...size, mask: ink },
      mask = { ...size, logits: new Float32Array(ink.length) },
      crop = { ...size, x: 0, y: 0 };
    for (const v of [0, 1, NaN])
      expect(tryBubbleBands(region, true, v)).toBeUndefined();
    expect(tryBubbleBands({ ...region, width: 23 }, true, 4)).toBeUndefined();
    expect(
      tryBubbleBands({ ...region, width: 0.5, height: 32768 }, true, 4),
    ).toBeUndefined();
    expect(
      tryBubbleBands({ ...region, mask: ink.subarray(0, 24) }, true, 2),
    ).toBeUndefined();
    expect(
      tryLayoutRegions(mask, crop, { ...prompt, imageWidth: 0 }),
    ).toBeUndefined();
    expect(
      tryLayoutRegions({ ...mask, width: 1 }, crop, prompt),
    ).toBeUndefined();
    expect(
      tryLayoutRegions(mask, crop, { ...prompt, promptBoxes: [] }),
    ).toBeUndefined();
    expect(
      tryLayoutRegions(mask, crop, {
        ...prompt,
        promptBoxes: Array(129).fill(word),
      }),
    ).toBeUndefined();
    expect(tryLayoutRegions(mask, { ...crop, x: -1 }, prompt)).toBeUndefined();
    expect(
      tryLayoutRegions(mask, { ...crop, width: 1 }, prompt),
    ).toBeUndefined();
    expect(
      tryLayoutRegions(mask, { ...crop, width: 65535, height: 65535 }, prompt),
    ).toBeUndefined();
    try {
      for (const status of [undefined, 5, 1]) {
        mockRaster({ bubbleBands: () => status, layoutRegions: () => status });
        expect(tryBubbleBands(region, false, 6)).toBeUndefined();
        expect(tryLayoutRegions(mask, crop, prompt)).toBeUndefined();
      }
    } finally {
      vi.restoreAllMocks();
    }
  });
}

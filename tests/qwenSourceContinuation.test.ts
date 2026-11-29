import { describe, expect, it } from "vitest";
import {
  restorePredictableQwenBackground,
  unsupportedQwenPrediction,
} from "../src/main/inpainting/qwenSourceContinuation";

type Colour = [number, number, number];

function plate(background: (x: number, y: number) => Colour, edge = false) {
  const width = 96,
    height = 82;
  const original = Buffer.alloc(width * height * 4, 255);
  const stencil = new Uint8Array(width * height);
  const inkBounds = { x: edge ? 0 : 37, y: 26, w: 20, h: 23 };
  for (let p = 0; p < stencil.length; p++) {
    const x = p % width,
      y = Math.floor(p / width);
    original.set(background(x, y), 4 * p);
    const u = x - inkBounds.x,
      v = y - inkBounds.y;
    if (
      u >= 0 &&
      u < inkBounds.w &&
      v >= 0 &&
      v < inkBounds.h &&
      (u < 6 || v < 5 || v > 16)
    )
      stencil[p] = 255;
  }
  const clean = Buffer.from(original);
  stencil.forEach((ink, p) => {
    if (ink) original.fill(17, p * 4, p * 4 + 3);
  });
  return { width, height, stencil, original, inkBounds, clean };
}

describe("source evidence for lettering removal", () => {
  it("does not project a black pen tip across the white interior of a balloon", () => {
    const width = 160,
      height = 145;
    const original = Buffer.alloc(width * height * 4, 255);
    const stencil = new Uint8Array(width * height);
    const inkBounds = { x: 43, y: 31, w: 60, h: 60 };
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        if (x >= 43 && x < 103 && y >= 31 && y < 91) {
          stencil[p] = 255;
          if ((x + y) % 7 === 0) original.fill(17, p * 4, p * 4 + 3);
        }
        if (Math.abs(y - 90) <= 2 && x >= 29 && x < 44)
          original.fill(9, p * 4, p * 4 + 3);
      }
    }
    const repair = restorePredictableQwenBackground({
      original,
      stencil,
      width,
      height,
      inkBounds,
    });
    const grey = stencil.some((active, p) =>
      Boolean(repair && active && repair[p * 4] > 32 && repair[p * 4] < 248),
    );
    expect(grey).toBe(false);
  });

  it("rejects shaded shapes on black-and-white line work even when the edit was already clipped to the glyph", () => {
    const crop = plate((x, y) => {
      const value = (x + y) % 12 < 2 ? 15 : 250;
      return [value, value, value];
    });
    const shaded = Buffer.from(crop.clean);
    crop.stencil.forEach((ink, i) => {
      if (ink) shaded.fill(142, 4 * i, 4 * i + 3);
    });
    expect(unsupportedQwenPrediction(crop, shaded)).toBe(true);
    expect(unsupportedQwenPrediction(crop, crop.clean)).toBe(false);
    const greyStock = plate((x) => {
      const value = x % 16 < 6 ? 142 : 249;
      return [value, value, value];
    });
    expect(unsupportedQwenPrediction(greyStock, greyStock.clean)).toBe(false);
  });

  it("rejects changes to intact flat artwork even if opposite colour shifts cancel", () => {
    const crop = plate((x, y) =>
      (Math.floor(x / 7) + Math.floor(y / 7)) % 2
        ? [80, 170, 120]
        : [190, 95, 185],
    );
    const swapped = Buffer.from(crop.clean);
    for (let p = 0; p < crop.stencil.length; p++)
      swapped.set(
        crop.clean[p * 4] === 80 ? [190, 95, 185] : [80, 170, 120],
        p * 4,
      );
    expect(unsupportedQwenPrediction(crop, swapped)).toBe(true);
    expect(unsupportedQwenPrediction(crop, crop.clean)).toBe(false);
  });

  it("accepts an exposed grey field continuing under type across a black-and-white panel boundary", () => {
    const crop = plate((x, y) => {
      const value = x > 58 ? 149 : (x + y) % 12 < 2 ? 12 : 250;
      return [value, value, value];
    });
    const original = Buffer.from(crop.clean);
    const decoded = Buffer.from(original);
    const stencil = Uint8Array.from(crop.stencil, (_, p) => {
      const x = p % crop.width,
        y = Math.floor(p / crop.width);
      if (y < 29 || y > 51 || !((x >= 17 && x < 35) || (x >= 68 && x < 86)))
        return 0;
      original.fill(18, 4 * p, 4 * p + 3);
      decoded.fill(149, 4 * p, 4 * p + 3);
      return 255;
    });
    expect(
      unsupportedQwenPrediction(
        {
          ...crop,
          original,
          stencil,
          inkBounds: { x: 17, y: 29, w: 69, h: 23 },
        },
        decoded,
      ),
    ).toBe(false);
  });

  it.each([false, true])(
    "continues an RGB ramp and touches only the glyph (page edge %s)",
    (edge) => {
      const crop = plate((x, y) => [20 + x + y, 24 + 2 * y, 208 - x - y], edge);
      expect(restorePredictableQwenBackground(crop)).toEqual(crop.clean);
      expect(unsupportedQwenPrediction(crop, crop.clean)).toBe(false);
    },
  );

  it("matches the phase of repeating ink before interpolating across strokes", () => {
    const crop = plate((x, y) => [
      (x % 11) * 20,
      (y % 7) * 20,
      (x % 11) * (y % 7) * 3,
    ]);
    expect(restorePredictableQwenBackground(crop)).toEqual(crop.clean);
    expect(unsupportedQwenPrediction(crop, crop.clean)).toBe(false);
  });

  it("defers at a page corner when there is no artwork on the opposite side of the selection", () => {
    const crop = plate((x, y) => [x + y, 35 + x, 180 - y]);
    const original = Buffer.from(crop.clean);
    const stencil = Uint8Array.from(crop.stencil, (_, p) => {
      if (p % crop.width >= 24 || Math.floor(p / crop.width) >= 23) return 0;
      original.fill(18, 4 * p, 4 * p + 3);
      return 255;
    });
    expect(
      restorePredictableQwenBackground({
        ...crop,
        original,
        stencil,
        inkBounds: { x: 0, y: 0, w: 24, h: 23 },
      }),
    ).toBeUndefined();
  });

  it("defers when the hidden collar cannot be reconstructed, when the crop is unchanged or when alpha is partial", () => {
    let state = 31241;
    const crop = plate(() => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return [state & 255, (state >>> 12) & 255, state >>> 24];
    });
    expect(restorePredictableQwenBackground(crop)).toBeUndefined();
    const smooth = plate(() => [80, 95, 140]);
    expect(
      restorePredictableQwenBackground({ ...smooth, original: smooth.clean }),
    ).toBeUndefined();
    smooth.original[4 * smooth.stencil.indexOf(255) + 3] = 128;
    expect(restorePredictableQwenBackground(smooth)).toBeUndefined();
  });

  it("rejects an invented colour patch or a shifted exposed surround without mistaking the real paper for a defect", () => {
    const crop = plate(() => [150, 91, 130]);
    const coloured = Buffer.from(crop.clean);
    crop.stencil.forEach((ink, p) => {
      if (ink) coloured.set([12, 150, 80], p * 4);
    });
    expect(unsupportedQwenPrediction(crop, coloured)).toBe(true);
    const shifted = Buffer.from(crop.clean);
    crop.stencil.forEach((ink, p) => {
      if (!ink) shifted[p * 4 + 2] = 220;
    });
    expect(unsupportedQwenPrediction(crop, shifted)).toBe(true);
    expect(unsupportedQwenPrediction(crop, crop.clean)).toBe(false);
  });

  it("distinguishes an empty selection from missing source evidence", () => {
    const crop = plate(() => [100, 20, 50]);
    expect(
      unsupportedQwenPrediction({ ...crop, inkBounds: null }, crop.clean),
    ).toBe(false);
    expect(
      restorePredictableQwenBackground({ ...crop, inkBounds: null }),
    ).toBeUndefined();
    crop.stencil.fill(1);
    expect(unsupportedQwenPrediction(crop, crop.clean)).toBe(true);
    expect(restorePredictableQwenBackground(crop)).toBeUndefined();
  });
});

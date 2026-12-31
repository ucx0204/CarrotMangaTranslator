import { expect, it } from "vitest";
import { compare } from "./nativeRasterCompare.fixture";
import { plate } from "./sourceContinuation.fixture";
import { restorePredictableQwenBackground } from "../src/main/inpainting/qwenSourceContinuation";

export function verifyRepairChecksParity() {
  it("predicts one-off source paper from the same ordered collar and keeps all unselected pixels", () => {
    for (const crop of [
      plate((x, y) => [20 + x + y, 24 + 2 * y, 208 - x - y]),
      plate((x, y) => [20 + x + y, 24 + 2 * y, 208 - x - y], true),
      plate((x, y) => [(x % 11) * 20, (y % 7) * 20, (x % 11) * (y % 7) * 3]),
    ]) {
      // Exercise a nonbinary mask, including partially occupied words.
      for (let i = 0; i < crop.stencil.length; i++)
        if (crop.stencil[i]) crop.stencil[i] = 1 + (i % 251);
      const saved = Buffer.from(crop.original);
      const result = compare(["sourceCandidate"], () =>
        restorePredictableQwenBackground(crop),
      );
      expect(result?.equals(crop.clean)).toBe(true);
      expect(crop.original.equals(saved)).toBe(true);
    }
  });

  it("refuses a nonopaque selection or a boundary with no usable samples", () => {
    const crop = plate(() => [47, 61, 89]);
    crop.original[4 * crop.stencil.indexOf(255) + 3] = 126;
    const run = () =>
      compare(["sourceCandidate"], () =>
        restorePredictableQwenBackground(crop),
      );
    expect(run()).toBeUndefined();
    crop.stencil.fill(0);
    expect(run()).toBeUndefined();
  });

  it("falls back to the existing prediction path for stale small bounds", () => {
    const crop = plate(() => [238, 211, 187]);
    crop.inkBounds.w = 1;
    crop.inkBounds.h = 1;
    const result = compare(["sourceRepair"], () =>
      restorePredictableQwenBackground(crop),
    );
    expect(result?.equals(crop.clean)).toBe(true);
  });
}

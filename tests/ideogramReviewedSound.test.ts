import { describe, expect, it } from "vitest";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import { normalizeBboxTo1000 } from "../src/shared/bboxNormalization";
import { normalizedRegionToPixelRect } from "../src/shared/region";
import {
  matchesReviewedSoundCorners,
  matchesReviewedSoundFrame,
  normalizedSourceFrame,
  reviewedSoundPixels,
  sameSoundFrame,
} from "../src/main/ideogramReviewedSound";

describe("reviewed source geometry", () => {
  it("keeps the reading and pixel crop contracts across fractional and clipped rectangles", () => {
    const page = makePage(),
      block = makeBlock();
    for (const [width, height] of [
      [540, 832],
      [903, 1417],
      [1000, 1421],
      [1125, 1600],
      [1280, 832],
      [1628, 2289],
      [2560, 540],
    ]) {
      page.width = width;
      page.height = height;
      for (let k = 1; k <= 75; k++) {
        const raw = {
          x: 15 * k - 60.025,
          y: 13.02 * k,
          w: 7 * k + 0.03,
          h: 5.92 * k - 6,
        };
        const expected = normalizedRegionToPixelRect(raw, page, 1);
        expect(reviewedSoundPixels(page, raw)).toEqual(expected);
        for (const bboxSpace of [
          "pixels",
          "normalized_1000",
          undefined,
        ] as const) {
          expect(
            normalizedSourceFrame(page, { ...block, bbox: raw, bboxSpace }),
          ).toEqual(normalizeBboxTo1000(raw, page, bboxSpace));
        }
      }
    }
  });
  it("preserves subpixel edits to either or both frames", () => {
    const page = makePage(),
      b = makeBlock();
    page.width = 1125;
    const region = {
      x: 384.5324444444445,
      y: 674.9481249999999,
      w: 245.728,
      h: 289.6875,
    };
    const pixels = normalizedRegionToPixelRect(region, page, 1);
    const saved = normalizeBboxTo1000(pixels, page, "pixels");
    Object.assign(b, {
      textRole: "sound",
      autoFitText: true,
      bboxSpace: "normalized_1000",
      renderBboxSpace: "normalized_1000",
      bbox: saved,
      renderBbox: { ...saved },
    });
    expect(sameSoundFrame(region, saved)).toBe(false);
    expect(matchesReviewedSoundFrame(page, b, region)).toBe(true);
    for (const part of ["x", "y", "w", "h"] as const) {
      const delta =
        part === "x" || part === "w" ? 1 / page.width : 1 / page.height;
      const moved = { ...saved, [part]: saved[part] + delta };
      for (const edit of [
        { bbox: moved },
        { renderBbox: moved },
        { bbox: moved, renderBbox: moved },
      ]) {
        expect(matchesReviewedSoundFrame(page, { ...b, ...edit }, region)).toBe(
          false,
        );
      }
    }
    expect(
      matchesReviewedSoundFrame(page, { ...b, renderBbox: undefined }, region),
    ).toBe(false);
  });
});

it("distinguishes integer drag endpoints from independently rounded widths", () => {
  const page = makePage();
  page.width = 1000;
  page.height = 1421;
  const box = { x: 748, y: 615, w: 245, h: 348 };
  const start = { x: 748, y: (615 / page.height) * 1000 };
  const drag = { ...start, w: 245, h: (963 / page.height) * 1000 - start.y };
  expect(reviewedSoundPixels(page, drag).h).toBe(349);
  expect(matchesReviewedSoundCorners(page, drag, box)).toBe(true);
  for (const axis of ["x", "y", "w", "h"] as const) {
    const amount =
      axis === "x" || axis === "w" ? 1 / page.width : 1 / page.height;
    for (const sign of [-1, 1]) {
      const value = drag[axis] + sign * amount;
      expect(
        matchesReviewedSoundCorners(page, { ...drag, [axis]: value }, box),
      ).toBe(false);
      expect(
        matchesReviewedSoundCorners(page, drag, {
          ...box,
          [axis]: box[axis] + sign,
        }),
      ).toBe(false);
    }
  }
  const projected = normalizeBboxTo1000(box, page, "pixels");
  expect(matchesReviewedSoundCorners(page, projected, box)).toBe(false);
  expect(reviewedSoundPixels(page, projected)).toEqual(box);
});

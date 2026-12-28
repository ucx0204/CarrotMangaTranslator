import {
  matchesSingleSelection,
  brushEvidence,
  measuredTip,
} from "../src/main/inpainting/ideogramSoundTip";
import { expect, it } from "vitest";
import {
  applyFormatDefaultsToBlock,
  DEFAULT_BLOCK_FORMAT_DEFAULTS,
} from "../src/shared/blockFormat";
import { estimateFontSizePx } from "../src/shared/blockGeometryValues";
import { reviewScore } from "../src/main/inpainting/ideogramBrushReview";
import { makePage } from "./koharuTypographyMask.fixture";

function paired() {
  const page = makePage(),
    seed = page.blocks[0];
  const block = applyFormatDefaultsToBlock(
    {
      ...seed,
      sourceText: "カサ",
      textRole: "sound",
      renderBbox: { ...seed.bbox },
      renderBboxSpace: "normalized_1000",
      fontSizePx: estimateFontSizePx(seed.translatedText, seed.bbox, page),
      rotationDeg: 0,
    },
    DEFAULT_BLOCK_FORMAT_DEFAULTS,
  );
  page.blocks = [block];
  const region = {
    id: "region",
    bbox: { x: 376, y: 376, w: 248, h: 248 },
    detectorConfidence: 0.97,
    sourceDetectionIds: ["native"],
  };
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [region],
    regionOverrides: [],
    manualRegions: [],
    resolvedRegions: [
      { regionId: region.id, blockId: block.id, resolvedAt: page.createdAt },
    ],
  };
  return {
    page,
    block,
    region,
    review: page.soundEffectReview,
    score: () => reviewScore(page, block, true),
  };
}
it("requires a unique untouched selection from the native detector", () => {
  const { page, block, review, region, score } = paired();
  expect(reviewScore(page, block)).toBeUndefined();
  expect(score()).toBe(0.97);
  block.wordBreak = "keep-all-overflow";
  block.translatedText = "";
  expect(score()).toBe(0.97);
  page.blocks.push({ ...block });
  expect(score()).toBeUndefined();
  page.blocks.pop();
  review.regions.push({ ...region, id: "sibling" });
  expect(score()).toBeUndefined();
  review.regions.pop();
  review.regions.push({ ...region, sourceDetectionIds: ["other"] });
  expect(score()).toBeUndefined();
  review.regions.pop();
  review.resolvedRegions.push({
    ...review.resolvedRegions[0],
    blockId: "other",
  });
  expect(score()).toBeUndefined();
  review.resolvedRegions.pop();
  review.producer = "hunyuan-regions-v1";
  expect(score()).toBeUndefined();
  review.producer = "hayai-regions-v1";
  region.sourceDetectionIds.push("second");
  expect(score()).toBeUndefined();
  region.sourceDetectionIds.pop();
  review.dismissedRegionIds = ["other"];
  expect(score()).toBeUndefined();
  review.dismissedRegionIds = [];
  expect(score()).toBe(0.97);
  delete page.soundEffectReview;
  expect(score()).toBeUndefined();
});
it("does not absorb a fractional movement even if the raster still rounds to the same box", () => {
  for (const key of ["x", "y", "w", "h"] as const)
    for (const part of ["source", "render", "both"]) {
      const { page, block, score } = paired();
      const step = 1 / page.width;
      if (part !== "render") block.bbox[key] += step;
      if (part !== "source" && block.renderBbox) block.renderBbox[key] += step;
      expect(score()).toBeUndefined();
    }
});
it("preserves hand-applied type and geometry including a size override on an auto-fit block", () => {
  for (const edit of [
    { rotationDeg: 0.001 },
    { fontFamily: "custom" },
    { fontSizePx: 12.001 },
    { textOpacity: 0.999 },
    { outlineWidthPx: 0 },
    { sourceDirection: "vertical" },
    { autoFitText: false },
    { lineHeight: 1.181 },
    { renderDirection: "vertical" },
    { bubbleLayoutPaddingRatio: 0 },
    { textColor: "#111110" },
    { letterSpacing: 0.001 },
    { italic: true },
    { fontWeight: 600 },
    { fontWidthScale: 1.001 },
  ]) {
    const { block, score } = paired();
    Object.assign(block, edit);
    expect(score()).toBeUndefined();
  }
});

it("requires consistent singular selection before checking the reviewed geometry", () => {
  const { page, block } = paired();
  delete block.renderBbox;
  expect(matchesSingleSelection({ page, blockIds: [block.id] }, block)).toBe(
    true,
  );
  expect(
    matchesSingleSelection(
      { page, blockId: "other", blockIds: [block.id] },
      block,
    ),
  ).toBe(false);
  expect(
    matchesSingleSelection(
      { page, blockId: block.id, blockIds: ["other"] },
      block,
    ),
  ).toBe(false);
});
it("rejects an absent native mask or a crossing with no larger parent stroke", () => {
  const { page } = paired();
  const data = new Uint8Array(16).fill(1),
    mask = { bounds: { x: 0, y: 0, w: 4, h: 4 }, data };
  expect(
    brushEvidence(
      { box: [0, 0, 4, 4], label: "onomatopoeia", labelId: 1, score: 0.97 },
      page,
      mask,
      mask,
    ),
  ).toBeUndefined();
  expect(measuredTip(mask, data, data, data)).toBeUndefined();
});

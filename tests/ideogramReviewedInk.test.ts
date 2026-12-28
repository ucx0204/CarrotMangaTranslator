import { assert, expect, it } from "vitest";
import { PNG } from "pngjs";
import { reviewedInk } from "../src/main/inpainting/ideogramReviewedInk";
import { resolvePrintSelection } from "../src/main/inpainting/ideogramOutline";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { withRegionSoundFrames } from "../src/main/jobs/regionSoundPage";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import { cover, frame, putInk, titleText } from "./ideogramTitleBands.fixture";

const rect = { x: 60, y: 55, w: 94, h: 178 };
function effect() {
  const src = new PNG({ width: 238, height: 302 });
  src.data.fill(255);
  const brush = [9, 9, 9];
  putInk(src, { x: 63, y: 55, w: 13, h: 81 }, brush);
  putInk(src, { x: 70, y: 121, w: 54, h: 15 }, brush);
  putInk(src, { x: 116, y: 63, w: 12, h: 25 }, brush);
  putInk(src, { x: 107, y: 190, w: 13, h: 28 }, brush);
  putInk(src, { x: 143, y: 192, w: 11, h: 41 }, brush);
  // A thin garment seam passing through the frame.
  putInk(src, { x: 12, y: 165, w: 210, h: 2 }, [34, 34, 34]);
  return src;
}
function sample(src = effect(), bounds = rect, text = "ダッ") {
  const { width, height } = src;
  const block = makeBlock();
  Object.assign(block, {
    sourceText: text,
    textRole: "sound",
    sourceDirection: bounds.w > bounds.h ? "horizontal" : "vertical",
    bbox: pixelsToBbox(bounds, width, height),
    bboxSpace: "normalized_1000",
    autoFitText: true,
  });
  const page = withRegionSoundFrames({
    ...makePage(),
    width,
    height,
    blocks: [block],
  });
  const regionMask = {
    bounds,
    data: new Uint8Array(bounds.w * bounds.h).fill(1),
  };
  const context = {
    page,
    bitmap: src.data,
    width,
    height,
    blockIds: [block.id],
  };
  const selection = {
    ...context,
    sourceRect: bounds,
    displayBounds: bounds,
    block,
    regionMask,
    conditionOnTypography: true,
    fallbackConstraint: null,
    segmentation: { imageWidth: width, imageHeight: height, detections: [] },
  };
  const plan = {
    compositeMask: regionMask,
    modelMask: regionMask,
    constraint: null,
    featherPx: 17,
    speechBubble: false,
    usesTypographySegmentation: false,
  };
  const measure = () => reviewedInk(selection, plan, bounds, context);
  return { measure, selection, block, page, plan, context };
}

it("guides the model with enclosed, white-edged ink touching a tight review box", () => {
  const { measure, selection, context } = sample();
  const p = measure();
  assert.isDefined(p);
  expect(p.soundReading).toBe("ダッ");
  expect(readWindowMaskPixel(p.modelMask, 67, 55)).toBe(1);
  expect(readWindowMaskPixel(p.modelMask, 153, 232)).toBe(1);
  expect(readWindowMaskPixel(p.modelMask, 157, 210)).toBe(0);
  expect(readWindowMaskPixel(p.compositeMask, 157, 210)).toBe(1);
  expect(readWindowMaskPixel(p.compositeMask, 122, 165)).toBe(0);
  expect(p.constraint).toBe(p.compositeMask);
  expect(
    resolvePrintSelection(selection, true, undefined, context).soundReading,
  ).toBe("ダッ");
});

it("keeps the same ink for a modest margin while refusing an unrelated larger area", () => {
  const loose = sample(effect(), { x: 38, y: 45, w: 140, h: 198 }).measure();
  const tight = sample().measure();
  assert.isDefined(loose);
  assert.isDefined(tight);
  for (const key of ["modelMask", "compositeMask"] as const) {
    const mask = (m: typeof loose) =>
      m[key].data.reduce((sum, pixel) => sum + pixel, 0);
    expect(mask(loose)).toBe(mask(tight));
    expect(readWindowMaskPixel(loose[key], 122, 165)).toBe(0);
  }
  expect(
    sample(effect(), { x: 12, y: 22, w: 210, h: 258 }).measure(),
  ).toBeUndefined();
});

function finePair(xs: number[]) {
  const src = effect();
  for (const x of xs) putInk(src, { x, y: 190, w: 3, h: 11 }, [14, 14, 14]);
  return src;
}

it("associates thin pairs with the correct side of the actual kana", () => {
  const src = finePair([91, 97, 126, 132]);
  // With two equally plausible stems, leave both pairs undecided.
  const ambiguous = sample(src, rect, "クッ").measure();
  assert.isDefined(ambiguous);
  expect(readWindowMaskPixel(ambiguous.modelMask, 126, 195)).toBe(0);
  // Leave just one long stroke aligned with the pair.
  putInk(src, { x: 143, y: 192, w: 11, h: 22 }, [255, 255, 255]);
  for (const [text, left, right] of [
    ["クッ", 1, 0],
    ["くっ", 1, 0],
    ["クグ", 0, 1],
    ["クク", 0, 0],
  ] as const) {
    const p = sample(src, rect, text).measure();
    assert.isDefined(p);
    for (const x of [91, 97])
      expect(readWindowMaskPixel(p.modelMask, x, 195), text).toBe(left);
    for (const x of [126, 132])
      expect(readWindowMaskPixel(p.modelMask, x, 195), text).toBe(right);
  }
});

it("does not recruit isolated specks, unmatched accents or a connected background line", () => {
  const merged = finePair([126, 132]);
  putInk(merged, { x: 126, y: 201, w: 2, h: 42 }, [110, 110, 110]);
  for (const src of [finePair([126]), finePair([125, 135]), merged]) {
    const p = sample(src, rect, "クグ").measure();
    assert.isDefined(p);
    expect(readWindowMaskPixel(p.modelMask, 126, 195)).toBe(0);
  }
});

it("joins a thin mark to a heavier partner on a horizontal inscription", () => {
  const src = effect();
  src.data.fill(255);
  const bounds = { x: 16, y: 20, w: 193, h: 90 };
  for (const [x, y, w, h] of [
    [18, 34, 29, 72],
    [70, 27, 49, 66],
    [129, 26, 4, 18],
    [137, 27, 3, 14],
    [157, 37, 50, 62],
  ])
    putInk(src, { x, y, w, h }, [4, 4, 4]);
  const mask = sample(src, bounds, "オグオ").measure()?.modelMask;
  assert.isDefined(mask);
  expect(readWindowMaskPixel(mask, 138, 34)).toBe(1);
});

it("leaves clipped, merged, sparse, or grey marks on the normal path", () => {
  for (const [box, tone] of [
    [{ x: 64, y: 25, w: 11, h: 40 }, 12],
    [{ x: 64, y: 25, w: 11, h: 40 }, 112],
    [{ x: 100, y: 182, w: 60, h: 64 }, 255],
    [{ x: 58, y: 53, w: 25, h: 95 }, 189],
    [{ x: 40, y: 160, w: 135, h: 80 }, 14],
  ] as const) {
    const src = effect();
    putInk(src, box, [tone, tone, tone]);
    expect(sample(src).measure()).toBeUndefined();
  }
  const other = sample();
  other.block.sourceText = "一般的な文";
  expect(other.measure()).toBeUndefined();
});

it("respects user transforms, dismissed selections, constrained edits and neighboring blocks", () => {
  const { page, block, plan, context, selection, measure } = sample();
  expect(reviewedInk(selection, plan)).toBeUndefined();
  expect(reviewedInk(selection, plan, rect)).toBeUndefined();
  expect(
    reviewedInk(selection, plan, rect, {
      ...context,
      bubbleLayoutConstraintBlockIds: [block.id],
    }),
  ).toBeUndefined();
  expect(
    reviewedInk(
      selection,
      { ...plan, constraint: plan.compositeMask },
      rect,
      context,
    ),
  ).toBeUndefined();
  block.rotationDeg = 7;
  expect(measure()).toBeUndefined();
  block.rotationDeg = 0;
  page.blocks.push({ ...block, id: "other" });
  expect(measure()).toBeUndefined();
  page.blocks.pop();
  block.renderBbox = { ...block.bbox, y: block.bbox.y + 1 };
  expect(measure()).toBeUndefined();
  delete block.renderBbox;
  assert.isDefined(page.soundEffectReview);
  page.soundEffectReview.dismissedRegionIds = [block.id];
  expect(measure()).toBeUndefined();
});

it("expands a partial title mask across both small rows, the ruby and the headline only", () => {
  const { measure, selection, context, plan, block } = sample(
    cover(),
    frame,
    titleText,
  );
  const p = measure();
  assert.isDefined(p);
  expect(p.constraint).toBe(p.modelMask);
  for (const [x, y] of [
    [28, 19],
    [72, 67],
    [49, 136],
    [67, 315],
    [70, 348],
  ])
    expect(readWindowMaskPixel(p.modelMask, x, y)).toBe(1);
  for (const [x, y] of [
    [600, 399],
    [0, 0],
    [444, 24],
  ])
    expect(readWindowMaskPixel(p.modelMask, x, y)).toBe(0);
  expect(
    reviewedInk(selection, { ...plan, soundReading: "known" }, frame, context),
  ).toBeUndefined();
  block.sourceText = "不明";
  expect(measure()).toBeUndefined();
});

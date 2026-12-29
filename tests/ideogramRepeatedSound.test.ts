import { expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { completeRepeatedSound } from "../src/main/inpainting/ideogramRepeatedSound";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { makePage } from "./koharuTypographyMask.fixture";

function repeated() {
  const width = 222,
    height = 132;
  const bounds = { x: 16, y: 12, w: 190, h: 106 };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const mask = { bounds, data: new Uint8Array(bounds.w * bounds.h) };
  const draw = (
    cx: number,
    cy: number,
    w: number,
    h: number,
    first = false,
  ) => {
    for (let y = cy; y < cy + h; y++)
      for (let x = cx; x < cx + w; x++) {
        const j = 4 * (y * width + x);
        bitmap.fill(16, j, j + 3);
        if (first) mask.data[(y - bounds.y) * bounds.w + x - bounds.x] = 1;
      }
  };
  for (let k = 0; k < 3; k++) {
    const x = 29 + 58 * k,
      y = 34 + 7 * k;
    draw(x, y, 9, 49, k === 0);
    draw(x + 8, y + 16, 26, 10, k === 0);
    draw(x + 14, y, 5, 11, k === 0);
    draw(x + 23, y, 5, 11, k === 0);
  }
  draw(108, 105, 6, 6);
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.textRole = "sound";
  block.sourceText = "ドドド…";
  block.bbox = pixelsToBbox(bounds, width, height);
  const o = {
    width,
    height,
    page,
    bitmap,
    block,
    displayBounds: bounds,
    sourceRect: bounds,
    regionMask: mask,
    fallbackConstraint: null,
  };
  const selected = { ...o, blockId: block.id };
  const plan = {
    modelMask: mask,
    compositeMask: mask,
    usesTypographySegmentation: true,
    featherPx: 0,
    constraint: null,
    speechBubble: false,
  };
  return { o, selected, plan };
}

it("requires the same number of repeated visual and recognized characters and recovers paired accents", () => {
  const { o, selected, plan } = repeated();
  const result = completeRepeatedSound(o, plan, selected);
  expect(result).not.toBe(plan);
  expect(result.measuredSoundOutline).toBe(true);
  expect(result.soundReading).toBe("ドドド...");
  for (let k = 0; k < 3; k++) {
    const x = 29 + 58 * k,
      y = 34 + 7 * k;
    expect(readWindowMaskPixel(result.modelMask, x + 3, y + 25)).toBe(1);
    expect(readWindowMaskPixel(result.modelMask, x + 16, y + 5)).toBe(1);
    expect(readWindowMaskPixel(result.modelMask, x + 25, y + 5)).toBe(1);
  }
  expect(readWindowMaskPixel(result.compositeMask, 110, 107)).toBe(0);
  expect(readWindowMaskPixel(plan.modelMask, 90, 65)).toBe(0);
});

it("does not widen unselected, constrained, ambiguous or coloured marks", () => {
  const { o, selected, plan } = repeated();
  expect(completeRepeatedSound(o, plan)).toBe(plan);
  expect(completeRepeatedSound(o, plan, { ...selected, blockId: "peer" })).toBe(
    plan,
  );
  const speech = { ...plan, speechBubble: true };
  expect(completeRepeatedSound(o, speech, selected)).toBe(speech);
  expect(
    completeRepeatedSound(
      { ...o, fallbackConstraint: o.regionMask },
      plan,
      selected,
    ),
  ).toBe(plan);
  for (const sourceText of ["ドドドド", "ドドカ", "ドド"]) {
    expect(
      completeRepeatedSound(
        { ...o, block: { ...o.block, sourceText } },
        plan,
        selected,
      ),
    ).toBe(plan);
  }
  o.bitmap[4 * (o.width * 50 + 90)] = 180;
  expect(completeRepeatedSound(o, plan, selected)).toBe(plan);
});

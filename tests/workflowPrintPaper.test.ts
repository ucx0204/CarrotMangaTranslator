import { expect, it } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import type { PaperSelection } from "../src/main/inpainting/qwenAutomaticDialogue";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";
import type { PixelRect } from "../src/main/inpainting/maskGeometry";
import {
  collectPaperGradient,
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import {
  completeWorkflowRim,
  measureWorkflowPrint,
} from "../src/main/inpainting/workflowPrintPaper";

const width = 220,
  height = 260;
const word = { x: 68, y: 64, w: 62, h: 128 };
const dialogue = {
  version: 1 as const,
  direction: "vertical" as const,
  origin: "detected" as const,
  confidence: 0.97,
  insetRatio: 0,
  regions: [
    { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
  ],
};
const offset = (x: number, y: number) => (x + width * y) * 4;

function mask(bounds: PixelRect) {
  return { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(1) };
}

function sample(rect = word) {
  const page = makePage();
  page.width = width;
  page.height = height;
  const b = page.blocks[0];
  b.bbox = pixelsToBbox(rect, width, height);
  b.textRole = "ordinary";
  b.sourceFontFacePx = 20;
  const bitmap = Buffer.alloc(4 * width * height, 255);
  const detection = makeFilledDetection("text", 0, [
    rect.x,
    rect.y,
    rect.x + rect.w,
    rect.y + rect.h,
  ]);
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [detection],
  };
  const o: PaperSelection = {
    bitmap,
    width,
    height,
    page,
    typographySegmentation: segmentation,
    mode: "flux-region",
    measureIdeogramOutline: true,
    conditionOnTypography: true,
    blockIds: [b.id],
    workflowPrintBlockIds: [b.id],
  };
  const paint = (
    x: number,
    y: number,
    w: number,
    h: number,
    value: number | number[],
  ) => {
    const channels = typeof value === "number" ? [value, value, value] : value;
    for (let v = y; v < y + h; v++)
      for (let u = x; u < x + w; u++) bitmap.set(channels, offset(u, v));
  };
  const tiles = (value = 10) => {
    for (let i = 0; i < 4; i++)
      paint(rect.x + 12, rect.y + 10 + i * 25, 11, 14, value);
  };
  const measure = () => measureWorkflowPrint(o, b, rect);
  const erase = () => {
    const result = measure();
    if (!result) throw Error("expected a measured paper patch");
    const output = Buffer.from(bitmap);
    pasteQwenPaperGradient(result, output, width);
    return output;
  };
  return {
    b,
    bitmap,
    detection,
    segmentation,
    o,
    measure,
    paint,
    tiles,
    erase,
  };
}

it.each([0, 255])(
  "restores solid tone %i without clearing an adjacent panel rule",
  (tone) => {
    const { paint, tiles, erase, bitmap } = sample();
    paint(0, 0, width, height, tone);
    paint(109, 10, 3, 235, 255 - tone);
    const clean = Buffer.from(bitmap);
    tiles(255 - tone);
    expect(erase().equals(clean)).toBe(true);
  },
);

it("keeps the vertical brightness of a shaded balloon instead of whitening it", () => {
  const { paint, tiles, erase } = sample();
  for (let y = 0; y < height; y++)
    paint(0, y, width, 1, 185 + Math.floor(y / 4));
  tiles();
  const output = erase();
  expect(output[offset(83, 80)]).toBe(205);
  expect(output[offset(83, 156)]).toBe(224);
});

it("recovers clipped white type on a changing grey background only with aligned ink", () => {
  const rect = { x: 0, y: 56, w: 90, h: 80 };
  const { paint, erase, detection, measure } = sample(rect);
  const tone = (y: number) => 30 + Math.floor(y * 0.6);
  for (let y = 0; y < height; y++) paint(0, y, width, 1, tone(y));
  const logits = new Float32Array(width * height).fill(-10);
  for (const x of [0, 20, 40, 68]) {
    paint(x, 60, 8, 66, 255);
    for (let y = 60; y < 126; y++) {
      const i = y * width + x;
      logits.fill(10, i, i + 9);
    }
  }
  detection.mask = { logits, width, height };
  paint(35, 70, 2, 50, 4);
  const output = erase();
  for (const y of [60, 99, 125])
    for (const x of [0, 26, 40, 75])
      expect(Math.abs(output[offset(x, y)] - tone(y))).toBeLessThanOrEqual(2);
  expect(output[offset(36, 85)]).toBe(4);
  logits.fill(10);
  expect(measure()).toBeUndefined();
});

it("retains a thin gray border, including where a letter crossed it", () => {
  const { paint, erase, bitmap } = sample();
  paint(120, 0, 3, height, 125);
  const before = Buffer.from(bitmap);
  for (let i = 0; i < 4; i++) paint(114, 80 + i * 25, 10, 5, 4);
  expect(erase().equals(before)).toBe(true);
});

it("uses the measured colour of a bevelled banner without painting over its bevel", () => {
  const { paint, tiles, erase, bitmap } = sample();
  paint(63, 50, 76, 166, [8, 116, 244]);
  paint(60, 57, 4, 150, [0, 42, 76]);
  const clean = Buffer.from(bitmap);
  tiles(255);
  paint(96, 96, 19, 18, 0);
  expect(erase().equals(clean)).toBe(true);
});

it("keeps orange counters from receiving a second white lettering correction", () => {
  const { paint, bitmap, b, o } = sample();
  const orange = [1, 119, 255];
  paint(60, 48, 80, 168, orange);
  const clean = Buffer.from(bitmap);
  for (const y of [72, 112, 152]) {
    paint(82, y, 32, 32, 255);
    paint(90, y + 8, 16, 16, orange);
  }
  const ctx = createEmptyPatternMaskContext(width, height);
  expect(collectPaperGradient(o, b, word, ctx)).toBe(true);
  expect(ctx.supplementalPaper).toBeUndefined();
  pasteMeasuredPaper(ctx, bitmap, width);
  expect(bitmap.equals(clean)).toBe(true);
});

it("preserves a closed gauge alongside small type, including in a premeasured label", () => {
  const r = { x: 20, y: 72, w: 170, h: 70 };
  const { paint, bitmap, erase, o, b } = sample(r);
  paint(73, 116, 108, 17, 0);
  paint(86, 118, 93, 13, 255);
  const clean = Buffer.from(bitmap);
  for (let j = 0; j < 5; j++) paint(29 + 26 * j, 80, 12, 18, 0);
  paint(51, 103, 3, 3, 0);
  expect(erase().equals(clean)).toBe(true);
  const prior = { ...mask(r), pixels: Uint8Array.of(255, 255, 255) };
  const result = measureWorkflowPrint(o, b, r, prior);
  if (!result) throw Error("expected a protected gauge");
  expect(prior.data.every(Boolean)).toBe(true);
  const copy = Buffer.from(bitmap);
  pasteQwenPaperGradient(result, copy, width);
  expect(copy.equals(clean)).toBe(true);
  paint(73, 116, 108, 4, 255);
  expect(measureWorkflowPrint(o, b, r, prior)).toBeUndefined();
});

it("requires matching colours on the two sides of a gradient label", () => {
  const r = { x: 37, y: 93, w: 146, h: 48 };
  const { paint, bitmap, erase, measure } = sample(r);
  for (let y = 70; y < 160; y++)
    paint(6, y, 205, 1, [85 + (y - 70) * 2, 32, y - 70]);
  const clean = Buffer.from(bitmap);
  for (let i = 0; i < 5; i++) paint(52 + i * 26, 106, 16, 18, 254);
  expect(erase().equals(clean)).toBe(true);
  paint(185, 80, 28, 90, 35);
  expect(measure()).toBeUndefined();
});

it("reconstructs a lit title backing but refuses ink touching coloured art", () => {
  const { paint, tiles, erase, measure, bitmap } = sample();
  paint(0, 0, width, height, [246, 243, 241]);
  const clean = Buffer.from(bitmap);
  tiles();
  expect(erase().equals(clean)).toBe(true);
  paint(79, 73, 13, 16, [8, 31, 186]);
  expect(measure()).toBeUndefined();
});

it("protects narrow strokes of adjacent drawings and does not cut through a nearby eye", () => {
  const { paint, bitmap, tiles, erase, detection, segmentation } = sample();
  const logits = new Float32Array(width * height).fill(-8);
  paint(97, 138, 20, 19, 8);
  const clean = Buffer.from(bitmap);
  tiles();
  for (let y = word.y; y < word.y + word.h; y++)
    logits.fill(7, y * width + 68, y * width + 101);
  detection.mask = { logits, width, height };
  segmentation.detections.unshift(
    makeFilledDetection("bubble", 2, [55, 42, 154, 180]),
  );
  expect(erase().equals(clean)).toBe(true);
});

it("restores detached strokes between two selected lobes including faint punctuation", () => {
  const { tiles, bitmap, paint, erase, o, b, detection } = sample();
  b.bubbleLayout = dialogue;
  const upper = mask({ ...word, h: 48 });
  const lower = mask({ ...word, y: 112, h: 80 });
  const peer = {
    ...b,
    id: "lower",
    bbox: pixelsToBbox(lower.bounds, width, height),
  };
  o.page.blocks.push(peer);
  o.blockIds = [b.id, peer.id];
  o.bubbleLayoutConstraintBlockIds = [b.id, peer.id];
  o.sourceEraseConstraintsByBlock = { [b.id]: upper, [peer.id]: lower };
  o.sharedInpaintGroupIdsByBlock = {
    [b.id]: ["joined"],
    [peer.id]: ["joined"],
  };
  const logits = new Float32Array(width * height).fill(-8);
  for (let y = 64; y < 192; y++) logits.fill(8, y * width + 80, y * width + 92);
  logits[97 * width + 102] = 10;
  detection.mask = { logits, width, height };
  const clean = Buffer.from(bitmap);
  tiles();
  paint(101, 96, 3, 3, 0);
  expect(erase().equals(clean)).toBe(true);
});

it("does not extend the page workflow to manual, changed, transparent or unrecognised selections", () => {
  const { measure, tiles, bitmap, o, b, detection, segmentation } = sample();
  tiles();
  expect(measure()).toBeDefined();
  const reject = (delta: Partial<PaperSelection>) =>
    expect(measureWorkflowPrint({ ...o, ...delta }, b, word)).toBeUndefined();
  reject({ workflowPrintBlockIds: [] });
  reject({ blockId: b.id });
  reject({ measureIdeogramOutline: false });
  reject({ conditionOnTypography: false });
  reject({ typographySegmentation: undefined });
  reject({
    typographySegmentation: { ...segmentation, imageWidth: width + 1 },
  });
  reject({
    typographySegmentation: {
      ...segmentation,
      detections: [{ ...detection, score: 0.04 }],
    },
  });
  reject({
    typographySegmentation: {
      ...segmentation,
      detections: [makeFilledDetection("text", 0, [61, 50, 70, 60])],
    },
  });
  expect(
    measureWorkflowPrint(
      o,
      { ...b, bubbleLayout: { ...dialogue, origin: "manual" } },
      word,
    ),
  ).toBeUndefined();
  expect(
    measureWorkflowPrint(o, { ...b, rotationDeg: 12 }, word),
  ).toBeUndefined();
  bitmap[offset(88, 96) + 3] = 0;
  expect(measure()).toBeUndefined();
});

it("does not claim a partial glyph under a protected neighbour as completed", () => {
  const { tiles, measure, o, b } = sample();
  tiles();
  o.page.blocks.push({
    ...b,
    id: "not-selected",
    bbox: pixelsToBbox({ x: 80, y: 72, w: 28, h: 94 }, width, height),
  });
  expect(measure()).toBeUndefined();
});

it("recovers an aligned outlined prefix but not an isolated shape near the balloon", () => {
  const { paint, b, erase, o } = sample();
  b.bubbleLayout = dialogue;
  const hollow = (top: number, h: number) => {
    paint(88, top, 12, h + 4, 0);
    paint(90, top + 2, 8, h, 255);
  };
  hollow(39, 5);
  hollow(50, 8);
  hollow(68, 15);
  hollow(93, 13);
  paint(89, 128, 10, 14, 0);
  expect(erase()[offset(89, 41)]).toBe(255);
  o.sharedInpaintGroupIdsByBlock = { [b.id]: ["other"] };
  expect(erase()[offset(89, 41)]).toBe(0);
  delete o.sharedInpaintGroupIdsByBlock;
  paint(87, 48, 15, 15, 255);
  expect(erase()[offset(89, 41)]).toBe(0);
});

it("expands only visible, high-contrast ink on an automatically clipped rim", () => {
  const { o, b, tiles, paint } = sample();
  b.bubbleLayout = dialogue;
  tiles(3);
  paint(81, 70, 11, 16, 0);
  const owned = mask({ ...word, h: 40 });
  o.sourceEraseConstraintsByBlock = { [b.id]: owned };
  const plan: FluxPlan = {
    modelMask: owned,
    compositeMask: owned,
    constraint: owned,
    speechBubble: true,
    usesTypographySegmentation: true,
    featherPx: 2,
  };
  const rejected = { ...plan };
  completeWorkflowRim(
    o,
    { ...b, bubbleLayout: { ...dialogue, origin: "manual" } },
    word,
    rejected,
  );
  expect(rejected.compositeMask).toBe(owned);
  completeWorkflowRim(o, b, word, plan);
  expect(plan.modelMask.ideogramPrint).toBe("balloon");
  expect(readWindowMaskPixel(plan.compositeMask, 83, 151)).toBeTruthy();
  expect(readWindowMaskPixel(plan.compositeMask, 123, 151)).toBeFalsy();
  expect(readWindowMaskPixel(owned, 83, 151)).toBeFalsy();
});

it("follows a narrow rim reading over a busy drawing without filling the drawing", () => {
  const { o, b, paint, detection } = sample();
  b.bubbleLayout = dialogue;
  const logits = new Float32Array(width * height).fill(-10);
  for (let y = 74; y < 174; y++)
    logits.fill(10, y * width + 76, y * width + 95);
  detection.mask = { logits, width, height };
  for (const x of [78, 87]) paint(x, 74, 6, 100, 0);
  paint(106, 74, 10, 100, 0);
  const owned = mask({ ...word, h: 40 });
  o.sourceEraseConstraintsByBlock = { [b.id]: owned };
  const plan: FluxPlan = {
    modelMask: mask({ x: 78, y: 74, w: 15, h: 30 }),
    compositeMask: owned,
    constraint: owned,
    speechBubble: true,
    usesTypographySegmentation: true,
    featherPx: 2,
  };
  const empty = { ...plan };
  completeWorkflowRim(o, b, word, plan);
  expect(plan.modelMask.ideogramPrint).toBe("balloon");
  expect(readWindowMaskPixel(plan.compositeMask, 81, 156)).toBeTruthy();
  expect(readWindowMaskPixel(plan.compositeMask, 110, 90)).toBeFalsy();
  expect(readWindowMaskPixel(plan.compositeMask, 110, 156)).toBeFalsy();
  paint(76, 74, 19, 100, 255);
  completeWorkflowRim(o, b, word, empty);
  expect(empty.compositeMask).toBe(owned);
});

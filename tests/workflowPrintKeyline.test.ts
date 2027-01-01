import { expect, it } from "vitest";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { dilateBinaryMaskDisk } from "../src/main/inpainting/patternMaskMorphology";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { hasPrintHalo } from "../src/main/inpainting/workflowPrintKeyline";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import {
  dialogue,
  height,
  mask,
  offset,
  sample,
  width,
  word as column,
} from "./workflowPrint.fixture";

const word = { x: 22, y: 80, w: 176, h: 70 };
const columns = [28, 102, 176];

function keyline(radius: number, flat = false) {
  const scene = sample(word);
  const { b, o, bitmap, detection } = scene;
  b.sourceFontFacePx = 62;
  b.fontSizePx = 40;
  b.outlineWidthPx = 5;
  b.sourceText = "ECHO!";
  o.workflowDialogueRunId = "initial";
  o.measureQwenBrush = false;
  o.selectedDialogue = new Set([b.id]);
  delete o.blockIds;
  const ink = new Uint8Array(width * height);
  for (const x of columns)
    for (let y = 92; y < 138; y++)
      ink.fill(1, y * width + x, y * width + x + 16);
  detection.mask = {
    logits: Float32Array.from(ink, (v) => (v ? 10 : -10)),
    width,
    height,
  };
  const halo = dilateBinaryMaskDisk(ink, width, height, radius);
  for (let i = 0; i < ink.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const backdrop = flat ? 32 : x + y < 240 ? 12 : 70;
    bitmap.fill(ink[i] ? 4 : halo[i] ? 255 : backdrop, i * 4, i * 4 + 3);
  }
  return scene;
}

it("routes broad white outlines to one model window without repainting the paper", () => {
  const { o, measure, bitmap, paint } = keyline(11);
  paint(0, 150, width, 4, 8);
  paint(0, 154, width, 20, 255);
  const before = Buffer.from(bitmap);
  expect(measure()).toBeUndefined();
  const plan = buildPatternPageMask({ ...o, mode: "flux-region" });
  expect(plan.measuredPaper ?? []).toHaveLength(0);
  expect(plan.supplementalPaper ?? []).toHaveLength(0);
  expect(plan.inpaintWindows).toHaveLength(1);
  for (const x of columns) {
    expect(readWindowMaskPixel(plan.inpaintWindowMasks[0], x, 104)).toBe(1);
    expect(readWindowMaskPixel(plan.inpaintWindowMasks[0], x, 150)).toBe(0);
    expect(readWindowMaskPixel(plan.inpaintCompositeMasks[0], x - 7, 104)).toBe(
      1,
    );
  }
  expect(bitmap.equals(before)).toBe(true);
});

it("keeps a previously measured solid background beneath a white outline", () => {
  const { o } = keyline(11, true);
  const plan = buildPatternPageMask({ ...o, mode: "flux-region" });
  expect(plan.inpaintWindows).toHaveLength(0);
  expect(plan.measuredPaper?.[0].patch.pixels.slice(0, 3)).toEqual(
    Uint8Array.of(32, 32, 32),
  );
});

it.each([8, 9, 10, 11, 12, 18, 24])(
  "keeps the decision independent of the paper retry radius for a %ipx outline",
  (radius) => {
    const { o, measure } = keyline(radius);
    const initial = measure();
    delete o.workflowDialogueRunId;
    const prior = measure();
    expect(prior?.pixels).toEqual(Uint8Array.of(255, 255, 255));
    if (radius >= 10 && radius <= 18) expect(initial).toBeUndefined();
    else expect(initial).toEqual(prior);
  },
);

it("preserves a tightly framed white label with dark borders on both ends", () => {
  const { paint, erase, bitmap } = keyline(11);
  const { x, y, w, h } = word;
  paint(x - 5, y - 5, w + 10, h + 10, 255);
  const clean = Buffer.from(bitmap);
  for (const u of columns) paint(u, 92, 16, 46, 4);
  expect(erase().equals(clean)).toBe(true);
});

it("declines to send a keyline to the model if one end opens onto white stock", () => {
  const { paint, erase } = keyline(11);
  paint(0, 0, word.x, height, 255);
  const result = erase();
  for (const x of columns) expect(result[offset(x, 104)]).toBe(255);
});

it("leaves assigned, grouped and independently detected balloons on paper", () => {
  const { b, o, measure, segmentation } = keyline(11);
  const white = () =>
    expect(measure()?.pixels).toEqual(Uint8Array.of(255, 255, 255));
  b.bubbleLayout = { ...dialogue, direction: "horizontal" };
  white();
  delete b.bubbleLayout;
  o.sourceEraseConstraintsByBlock = { [b.id]: mask(word) };
  white();
  delete o.sourceEraseConstraintsByBlock;
  o.sharedInpaintGroupIdsByBlock = { [b.id]: ["joined"] };
  white();
  delete o.sharedInpaintGroupIdsByBlock;
  segmentation.detections.push(
    makeFilledDetection("bubble", 2, [16, 65, 212, 154]),
  );
  white();
});

it("retains existing readings on edited pages, contextual masks, or small type", () => {
  const { b, o, measure, segmentation } = keyline(12);
  const white = () =>
    expect(measure()?.pixels).toEqual(Uint8Array.of(255, 255, 255));
  o.page.inpaintedImagePath = "previous.png";
  white();
  delete o.page.inpaintedImagePath;
  o.typographySegmentation = {
    ...segmentation,
    contextualText: new Map([[b.id, mask(word)]]),
  };
  white();
  o.typographySegmentation = segmentation;
  b.sourceFontFacePx = 35;
  white();
  b.sourceFontFacePx = 62;
  b.sourceDirection = "vertical";
  white();
});

function verticalOutline() {
  const scene = sample(column);
  const { b, o, bitmap, detection } = scene;
  b.sourceDirection = "vertical";
  b.sourceText = "物語の続き";
  b.sourceFontFacePx = 24;
  o.measureQwenBrush = false;
  o.selectedDialogue = new Set([b.id]);
  o.workflowPrintRebuild = true;
  const ink = new Uint8Array(width * height);
  for (let y = 70; y <= 172; y += 34) {
    for (let v = y; v < y + 14; v++)
      ink.fill(1, v * width + 87, v * width + 99);
  }
  detection.mask = {
    logits: Float32Array.from(ink, (v) => (v ? 10 : -10)),
    width,
    height,
  };
  const edge = dilateBinaryMaskDisk(ink, width, height, 9);
  for (let i = 0; i < ink.length; i++) {
    const tone = i % 3 === 0 ? 126 : 196;
    bitmap.fill(ink[i] ? 5 : edge[i] ? 255 : tone, 4 * i, 4 * i + 3);
  }
  return scene;
}

it("keeps artwork between vertical outlined glyphs in the model route on a verified page rebuild", () => {
  const { o, b, measure } = verticalOutline();
  const plan = buildPatternPageMask({ ...o, mode: "flux-region" });
  expect(plan.measuredPaper ?? []).toHaveLength(0);
  expect(plan.inpaintWindows).toHaveLength(1);
  expect(readWindowMaskPixel(plan.inpaintWindowMasks[0], 90, 73)).toBe(1);
  o.printedOnArt = new Set();
  expect(measure()).toBeUndefined();
  expect(o.printedOnArt).toEqual(new Set([b.id]));
  o.printedOnArt.clear();
  delete o.workflowPrintRebuild;
  expect(measure()?.pixels).toEqual(Uint8Array.of(255, 255, 255));
  expect(o.printedOnArt.size).toBe(0);
  o.workflowPrintRebuild = true;
  o.hasProtectedMask = true;
  expect(measure()).toBeDefined();
  delete o.hasProtectedMask;
  o.excludedBlockIds = [b.id];
  const excluded = buildPatternPageMask({ ...o, mode: "flux-region" });
  expect(excluded.inpaintWindows).toHaveLength(0);
  expect(excluded.measuredPaper ?? []).toHaveLength(0);
});

it("leaves ordinary white paper intact even with a shaded panel outside it", () => {
  const { bitmap, measure, paint } = verticalOutline();
  paint(column.x - 1, column.y - 4, column.w + 2, column.h + 8, 255);
  for (let y = 70; y <= 172; y += 34) paint(87, y, 12, 14, 5);
  const original = Buffer.from(bitmap);
  expect(measure()?.pixels).toEqual(Uint8Array.of(255, 255, 255));
  expect(bitmap.equals(original)).toBe(true);
});

it("distinguishes a white estimate over black art from a dark gradient, a repeated tile and an isolated speck", () => {
  const { o, b, bitmap } = verticalOutline();
  const { w, h } = column;
  const data = new Uint8Array(w * h);
  const gray = data.map((_, i) => {
    const x = column.x + (i % w);
    const y = column.y + Math.floor(i / w);
    const tone = bitmap[offset(x, y)];
    data[i] = Number(tone === 5);
    return tone === 255 ? tone : 8;
  });
  const field = {
    o,
    gray,
    word: column,
    bounds: column,
    em: 24,
    mark: data,
    at: (i: number) => 4 * i,
    inWord: () => true,
    allowed: () => true,
  };
  const pixels = new Uint8Array(3 * data.length).fill(249);
  const paper = { bounds: column, data, pixels };
  expect(hasPrintHalo(field, b, paper)).toBe(true);
  expect(hasPrintHalo(field, b, { ...paper, repeat: "columns" })).toBe(false);
  pixels.fill(210);
  expect(hasPrintHalo(field, b, paper)).toBe(false);
  pixels.fill(252);
  data.fill(0);
  data.fill(1, 0, 9);
  expect(hasPrintHalo(field, b, paper)).toBe(false);
});

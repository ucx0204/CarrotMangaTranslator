import { assert, expect, it } from "vitest";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { completeWorkflowRim } from "../src/main/inpainting/workflowPrintPaper";
import {
  completeAsideStop,
  completePaperGaps,
} from "../src/main/inpainting/workflowPrintGaps";
import { sharedAsidePaper } from "../src/main/inpainting/sharedAsidePaper";
import { splitReading } from "./fixtures/splitReading";
import type { PrintField } from "../src/main/inpainting/workflowPrintDetail";
import { verifiedIdeogramPrint } from "../src/main/inpainting/qwenAutomaticDialogue";
import {
  dialogue,
  height,
  mask,
  sample,
  width,
  word,
} from "./workflowPrint.fixture";

function column() {
  const scene = sample();
  const { b, o, detection, paint } = scene;
  b.sourceText = "どうしたかな";
  b.sourceDirection = "vertical";
  b.bboxSpace = "normalized_1000";
  o.measureQwenBrush = false;
  o.workflowPrintRebuild = true;
  o.selectedDialogue = new Set([b.id]);
  const logits = new Float32Array(width * height).fill(-10);
  detection.mask = { logits, width, height };
  const mark = (x: number, y: number, w: number, h: number) => {
    paint(x, y, w, h, 20);
    for (let row = y; row < y + h; row++)
      logits.fill(10, row * width + x, row * width + x + w);
  };
  const bottom = mask({ ...word, y: 158, h: 31 });
  const plan: FluxPlan = {
    modelMask: bottom,
    compositeMask: bottom,
    constraint: bottom,
    speechBubble: false,
    usesTypographySegmentation: true,
    featherPx: 2,
  };
  const run = () => completeWorkflowRim(o, b, word, plan);
  return { ...scene, mark, plan, run, bottom };
}

function shortColumn() {
  const scene = column();
  const { mark, paint } = scene;
  for (let y = 70; y <= 150; y += 20) mark(106, y, 10, 13);
  mark(72, 161, 11, 12);
  paint(66, 121, 10, 13, 25);
  paint(69, 141, 11, 13, 16);
  return scene;
}

it("recovers a clipped column from its spacing, without selecting the OCR rectangle", () => {
  const { run, plan, bitmap, paint, bottom } = shortColumn();
  paint(93, 60, 2, 144, 1);
  const copy = Buffer.from(bitmap);
  run();
  assert(plan.constraint);
  for (const y of [125, 145]) {
    expect(readWindowMaskPixel(plan.modelMask, 71, y)).toBe(1);
    expect(readWindowMaskPixel(plan.compositeMask, 71, y)).toBe(1);
    expect(readWindowMaskPixel(plan.constraint, 71, y)).toBe(1);
    expect(readWindowMaskPixel(plan.compositeMask, 93, y)).toBe(0);
    expect(readWindowMaskPixel(bottom, 71, y)).toBe(0);
  }
  expect(readWindowMaskPixel(plan.modelMask, 75, 164)).toBe(1);
  expect(bitmap.equals(copy)).toBe(true);
});

it("recovers missing strokes without creating an ownership constraint", () => {
  const { plan, run } = shortColumn();
  plan.constraint = null;
  run();
  expect(readWindowMaskPixel(plan.modelMask, 73, 128)).toBe(1);
  expect(plan.constraint).toBeNull();
});

it.each([
  "one",
  "unregistered",
  "manual",
  "masked",
  "selection",
  "prior",
  "colour",
  "sound",
  "peer",
  "screen",
  "shifted",
  "no-anchor",
])("protects drawings or existing edits on %s evidence", (reason) => {
  const { o, b, plan, bottom, run, paint } = shortColumn();
  if (reason === "one") paint(66, 121, 10, 13, 255);
  if (reason === "unregistered") o.workflowPrintBlockIds = [];
  if (reason === "manual") b.bubbleLayout = { ...dialogue, origin: "manual" };
  if (reason === "masked") o.hasProtectedMask = true;
  if (reason === "selection") delete o.workflowPrintRebuild;
  if (reason === "prior") o.page.inpaintedImagePath = "saved.png";
  if (reason === "colour") paint(70, 129, 1, 1, [0, 0, 19]);
  if (reason === "sound") b.textRole = "sound";
  if (reason === "peer") {
    o.page.blocks.push({
      ...b,
      id: "next",
      bbox: { x: 0, y: 420, w: 295, h: 185 },
    });
    o.blockIds = [b.id, "next"];
    o.selectedDialogue = new Set(o.blockIds);
  }
  if (reason === "screen") {
    for (let y = 45; y < 196; y += 5)
      for (let x = 55; x < 134; x += 5) paint(x, y, 3, 2, 22);
  }
  if (reason === "shifted") {
    paint(72, 161, 11, 12, 255);
    paint(99, 168, 11, 12, 22);
  }
  if (reason === "no-anchor") paint(105, 69, 12, 85, 255);
  run();
  expect(plan.compositeMask).toBe(bottom);
  expect(plan.constraint).toBe(bottom);
  expect(plan.modelMask).toBe(bottom);
});

it("reconstructs separated glyphs clipped by a shared balloon and excludes a solid border", () => {
  const { o, b, plan, run, paint, mark } = column();
  b.bubbleLayout = dialogue;
  plan.speechBubble = true;
  o.sharedInpaintGroupIdsByBlock = { [b.id]: ["shared"] };
  o.sourceEraseConstraintsByBlock = {
    [b.id]: mask({ ...word, x: 104, w: 26 }),
  };
  for (let y = 70; y <= 170; y += 20) mark(82, y, 10, 12);
  paint(69, 40, 4, 186, 0);
  run();
  expect(readWindowMaskPixel(plan.modelMask, 84, 96)).toBe(1);
  expect(readWindowMaskPixel(plan.compositeMask, 84, 96)).toBe(1);
  expect(readWindowMaskPixel(plan.compositeMask, 71, 96)).toBe(0);
});

it("does not bridge a balloon from a short group of dots or an isolated radical", () => {
  const { o, b, plan, run, mark, bottom } = column();
  b.bubbleLayout = dialogue;
  plan.speechBubble = true;
  o.sourceEraseConstraintsByBlock = {
    [b.id]: mask({ ...word, x: 104, w: 26 }),
  };
  mark(82, 72, 4, 3);
  run();
  expect(plan.compositeMask).toBe(bottom);
  for (const x of [72, 78, 89, 95]) mark(x, 84, 4, 3);
  run();
  expect(plan.compositeMask).toBe(bottom);
});

it("never treats an id list or a partial request as proof of a workflow rebuild", () => {
  const { o, b } = column();
  expect(verifiedIdeogramPrint(o, b)).toBe(true);
  for (const extra of [
    { workflowPrintRebuild: undefined },
    { blockIds: [] },
    { blockId: b.id },
    { workflowPrintBlockIds: [] },
    { measureQwenBrush: true },
    { selectedDialogue: new Set<string>() },
    { workflowDialogueRunId: "stale" },
  ]) {
    expect(verifiedIdeogramPrint({ ...o, ...extra }, b)).toBeFalsy();
  }
});

it("finishes the faint stop below a clipped question mark on first pass and on a registered rebuild", () => {
  const { selection, other, lower, paint, bitmap } =
    splitReading("なんだっけ？");
  paint(144, 264, 11, 10, 255);
  paint(145, 263, 8, 2, 42);
  paint(151, 265, 2, 3, 55);
  paint(148, 267, 5, 2, 20);
  paint(148, 269, 2, 3, 33);
  paint(148, 274, 2, 2, 175);
  paint(148, 275, 1, 1, 208);
  const source = Buffer.from(bitmap);
  const run = () => sharedAsidePaper(selection, other, lower);
  const fresh = run();
  assert(fresh);
  expect(readWindowMaskPixel(fresh, 149, 274)).toBe(1);
  expect(readWindowMaskPixel(fresh, 148, 275)).toBe(1);
  expect(readWindowMaskPixel(fresh, 147, 275)).toBe(0);
  expect(readWindowMaskPixel(fresh, 156, 215)).toBe(0);
  delete selection.workflowDialogueRunId;
  expect(run()).toBeUndefined();
  selection.workflowPrintRebuild = true;
  expect(run()).toEqual(fresh);
  expect(bitmap.equals(source)).toBe(true);
  selection.hasProtectedMask = true;
  expect(run()).toBeUndefined();
  delete selection.hasProtectedMask;
  paint(152, 274, 1, 1, 82);
  expect(run()).toBeUndefined();
});

it("rejects a nearby speck without a complete registered stem and an unambiguous white surround", () => {
  const { b } = column();
  b.sourceText = "そうだ！";
  const bounds = { x: 30, y: 90, w: 38, h: 70 };
  const gray = new Uint8Array(bounds.w * bounds.h).fill(255);
  const print = new Uint8Array(gray.length),
    peers = print.slice();
  const data = print.slice(),
    index = (x: number, y: number) => y * bounds.w + x;
  const field = {
    word: { x: 4, y: 4, w: 28, h: 61 },
    bounds,
    gray,
    print,
    peers,
    em: 18,
  };
  const patch = { bounds, data, pixels: Uint8Array.of(255, 255, 255) };
  const finish = () => completeAsideStop(field, b, patch);
  for (let y = 58; y <= 60; y++) gray.fill(133, index(14, y), index(17, y));
  expect(finish()).toBe(false);
  for (let y = 44; y <= 54; y++) {
    gray.fill(25, index(14, y), index(17, y));
    data.fill(1, index(14, y), index(17, y));
  }
  expect(finish()).toBe(false);
  print.set(data);
  data[index(15, 49)] = 0;
  expect(finish()).toBe(false);
  data.set(print);
  peers[index(14, 58)] = 1;
  expect(finish()).toBe(false);
  peers.fill(0);
  patch.pixels.fill(222);
  expect(finish()).toBe(false);
  patch.pixels.fill(255);
  expect(data).toEqual(print);
  expect(finish()).toBe(true);
  expect(finish()).toBe(false);
  data.set(print);
  for (let y = 30; y < 64; y += 4)
    for (let x = 5; x < 29; x += 4)
      for (let v = y; v < y + 2; v++)
        gray.fill(140, index(x, v), index(x + 2, v));
  expect(finish()).toBe(false);
  expect(data).toEqual(print);
});

it("finishes small detached marks on white stock only with nearby print evidence", () => {
  const { o, b } = column();
  const gray = new Uint8Array(word.w * word.h).fill(255);
  const mark = new Uint8Array(gray.length);
  const known = mark.slice();
  const index = (x: number, y: number) => y * word.w + x;
  const draw = (
    x: number,
    y: number,
    w: number,
    h: number,
    seen: number,
    covered = true,
  ) => {
    for (let v = y; v < y + h; v++) {
      const start = index(x, v);
      gray.fill(30, start, start + w);
      mark.fill(1, start, start + seen);
      if (covered) known.fill(1, start, start + w);
    }
  };
  for (const y of [24, 44, 64, 84]) draw(29, y, 10, 10, 9);
  draw(30, 15, 6, 2, 2, false);
  draw(12, 112, 2, 2, 0, false);
  draw(19, 112, 2, 2, 2);
  draw(51, 103, 2, 2, 0, false);
  draw(45, 36, 7, 2, 7);
  draw(46, 43, 6, 2, 0, false);
  const field: PrintField = {
    o,
    word,
    em: 20,
    gray,
    mark,
    bounds: word,
    inWord: () => true,
    allowed: () => true,
    at: (i) => i * 4,
  };
  const apply = (text: string, tone = 255) => {
    const data = known.slice();
    completePaperGaps(
      field,
      { ...b, sourceText: text },
      { bounds: word, data, pixels: new Uint8Array(3).fill(tone) },
    );
    return data;
  };
  const completed = apply("そうです！！");
  expect(completed[index(30, 15)]).toBe(1);
  expect(completed[index(12, 112)]).toBe(1);
  expect(completed[index(46, 43)]).toBe(1);
  expect(completed[index(51, 103)]).toBe(0);
  expect(apply("そうです")[index(12, 112)]).toBe(0);
  expect(apply("そうです!!", 220)).toEqual(known);
  o.hasProtectedMask = true;
  expect(apply("そうです!!")).toEqual(known);
  delete o.hasProtectedMask;
  // A neighbouring art pixel which would be eaten by dilation vetoes recovery.
  gray[index(28, 15)] = 25;
  expect(apply("そうです!!")).toEqual(known);
  mark.fill(0);
  expect(apply("そうです!!")).toEqual(known);
  for (let y = 1; y < word.h - 2; y += 4)
    for (let x = 1; x < word.w - 2; x += 4) draw(x, y, 2, 2, 1, false);
  expect(apply("そうです!!")).toEqual(known);
});

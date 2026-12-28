import { expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import type { BubbleLayoutBlockPatch } from "../src/main/inpainting/bubbleLayoutRunnerPatches";
import type { InpaintingWindowMask } from "../src/main/inpainting/inpaintingEngine";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { completeDetectedQwenPrintEdges } from "../src/main/inpainting/qwenDetectedPrintEdge";
import {
  completeSelectedPrintPlan,
  type FluxPlan,
} from "../src/main/inpainting/qwenSelectedPlan";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";

const width = 192;
const height = 184;
const at = (x: number, y: number) => y * width + x;
const layout = {
  origin: "detected" as const,
  version: 1 as const,
  direction: "horizontal" as const,
  regions: [],
  confidence: 1,
  insetRatio: 0,
};

function word(vertical = false, tilt = 0) {
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.bboxSpace = "pixels";
  block.bbox = { x: 43, y: 36, w: vertical ? 75 : 103, h: vertical ? 94 : 72 };
  block.textRole = "sound";
  block.sourceText = "わっ";
  const bitmap = Buffer.alloc(4 * width * height, 255);
  const mask = (): InpaintingWindowMask => ({
    bounds: { x: 0, y: 0, w: width, h: height },
    data: new Uint8Array(width * height),
  });
  const body = mask();
  const paint = (x: number, y: number, w: number, h: number, tone = 14) => {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) {
        const i = at(col, row);
        bitmap.fill(tone, i * 4, i * 4 + 3);
      }
    }
  };
  paint(52, 56, 46, 5);
  paint(62, 46, 5, 40);
  paint(92, 56, 6, 26);
  paint(64, 77, 31, 5);
  body.data.forEach((_, i) => {
    body.data[i] = Number(bitmap[4 * i] < 100);
  });
  const x = vertical ? 70 : 114;
  const y = vertical ? 101 : 76;
  const hook = (left: number, top: number, tone = 14) => {
    for (let row = 0; row < 15; row++) {
      const shift = Math.round((row * tilt) / 14);
      if (row < 4) paint(left + shift, top + row, 16, 1, tone);
      else
        paint(
          left + 12 - Math.floor((row - 4) / 2) + shift,
          top + row,
          4,
          1,
          tone,
        );
    }
  };
  hook(x, y);
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [makeFilledDetection("onomatopoeia", 1, [51, 45, 99, 87])],
  };
  const input = {
    bitmap,
    page,
    block,
    width,
    height,
    segmentation,
    regionMask: body,
    fallbackConstraint: null,
    sourceRect: block.bbox,
    conditionOnTypography: true,
  };
  const plan: FluxPlan = {
    modelMask: body,
    compositeMask: body,
    constraint: body,
    featherPx: 0,
    speechBubble: false,
    usesTypographySegmentation: true,
  };
  const complete = () =>
    completeSelectedPrintPlan(input, plan, block.sourceText);
  return {
    page,
    block,
    bitmap,
    paint,
    body,
    hook,
    x,
    y,
    segmentation,
    input,
    plan,
    complete,
  };
}

function balloon() {
  const f = word();
  const { page, block, segmentation } = f;
  segmentation.detections[0] = makeFilledDetection(
    "onomatopoeia",
    1,
    [51, 45, 131, 92],
  );
  const owner = {
    bounds: { x: 43, y: 36, w: 52, h: 72 },
    data: new Uint8Array(52 * 72).fill(1),
  };
  const patch: BubbleLayoutBlockPatch = {
    blockId: block.id,
    bubbleLayout: layout,
    sourceEraseConstraint: owner,
  };
  const peer = {
    ...block,
    id: "another",
    textRole: "ordinary" as const,
    sourceText: "え",
    bbox: { x: 43, y: 90, w: 21, h: 39 },
  };
  page.blocks.push(peer);
  const run = (targets = [block.id], patches = [patch]) =>
    completeDetectedQwenPrintEdges(
      page,
      patches,
      segmentation,
      f.bitmap,
      new AbortController().signal,
      targets,
    )[0];
  return { ...f, patch, owner, peer, run };
}

it.each(["わつ", "わッ", "わ", "っ", "ば", "ゴソ…", "1っ", "わっ!"])(
  "preserves unrelated marks when the reading is %s",
  (reading) => {
    const f = word();
    f.block.sourceText = reading;
    f.complete();
    expect(f.plan.modelMask).toBe(f.body);
    expect(f.plan.compositeMask).toBe(f.body);
    expect(f.plan.constraint).toBe(f.body);
  },
);

it("leaves existing complete ink, ordinary text and explicit selections intact", () => {
  const full = word();
  full.body.data.fill(1);
  full.complete();
  expect(full.plan.modelMask).toBe(full.body);
  const main = word();
  main.block.textRole = "ordinary";
  main.complete();
  expect(main.plan.modelMask).toBe(main.body);
  const manual = word();
  manual.block.bubbleLayout = { ...layout, origin: "manual" };
  manual.complete();
  expect(manual.plan.modelMask).toBe(manual.body);
  const fixed = word();
  fixed.plan.speechBubble = true;
  fixed.complete();
  expect(fixed.plan.constraint).toBe(fixed.body);
});

it("never widens a manual, shared or unselected balloon owner", () => {
  const f = balloon();
  expect(f.run(["other"])).toBe(f.patch);
  f.patch.sharedInpaintGroupIds = ["group"];
  expect(f.run()).toBe(f.patch);
  delete f.patch.sharedInpaintGroupIds;
  f.block.bubbleLayout = { ...layout, origin: "manual" };
  expect(f.run()).toBe(f.patch);
  delete f.block.bubbleLayout;
  f.patch.bubbleLayout = { ...layout, origin: "manual" };
  expect(f.run()).toBe(f.patch);
});

it.each([
  [false, -3],
  [false, 1],
  [true, -2],
  [true, 3],
] as const)(
  "follows a separate handwritten hook on either axis (vertical %s, lean %i)",
  (vertical, tilt) => {
    const f = word(vertical, tilt);
    const { x, y, plan, block, bitmap } = f;
    block.sourceDirection = vertical ? "horizontal" : "vertical";
    f.paint(x + 32, y - 11, 2, 32);
    const original = Buffer.from(bitmap);
    f.complete();
    for (const m of [plan.modelMask, plan.compositeMask, plan.constraint]) {
      if (!m) throw new Error("Missing print mask");
      expect(readWindowMaskPixel(m, x + 5, y + 2)).toBe(1);
      expect(readWindowMaskPixel(m, x + 8 + tilt, y + 14)).toBe(1);
      expect(readWindowMaskPixel(m, x + 32, y + 7)).toBe(0);
      expect(readWindowMaskPixel(m, x + 5, y - 4)).toBe(0);
      expect(readWindowMaskPixel(m, 63, 50)).toBe(1);
    }
    expect(bitmap.equals(original)).toBe(true);
    expect(f.body.data[at(x + 2, y)]).toBe(0);
  },
);

it("repairs a fresh automatic boundary across both detected faces, keeping nearby text and rails", () => {
  const f = balloon();
  f.paint(46, 91, 8, 9);
  f.paint(40, 37, 125, 3);
  const m = f.run().sourceEraseConstraint;
  if (!m) throw new Error("Missing fresh owner");
  expect(readWindowMaskPixel(m, f.x + 5, f.y + 2)).toBe(1);
  expect(readWindowMaskPixel(m, 97, 77)).toBe(1);
  expect(readWindowMaskPixel(m, 116, 38)).toBe(0);
  expect(readWindowMaskPixel(m, 108, 83)).toBe(0);
  expect(readWindowMaskPixel(m, 45, 95)).toBe(1);
  expect(f.patch.sourceEraseConstraint).toBe(f.owner);
  expect(readWindowMaskPixel(f.owner, f.x + 5, f.y + 2)).toBe(0);
});

function pageMasks(f: ReturnType<typeof word>, owner?: InpaintingWindowMask) {
  for (const block of f.page.blocks) {
    block.bbox = pixelsToBbox(block.bbox, width, height);
    block.bboxSpace = "normalized_1000";
  }
  return buildPatternPageMask({
    page: f.page,
    bitmap: f.bitmap,
    width,
    height,
    mode: "flux-region",
    conditionOnTypography: true,
    measureQwenBrush: true,
    typographySegmentation: f.segmentation,
    blockIds: [f.block.id],
    bubbleLayoutConstraintBlockIds: owner ? [f.block.id] : [],
    sourceEraseConstraintsByBlock: owner ? { [f.block.id]: owner } : {},
  });
}

it.each([false, true])(
  "checks the native composite margin for outside artwork (rail %s)",
  (rail) => {
    const f = word();
    f.block.bbox = { x: 25, y: 32, w: 116, h: 89 };
    if (rail) f.paint(141, 25, 3, 97);
    const result = pageMasks(f);
    for (const mask of [
      result.inpaintWindowMasks[0],
      result.inpaintCompositeMasks[0],
    ]) {
      expect(readWindowMaskPixel(mask, 65, 58)).toBe(1);
      expect(readWindowMaskPixel(mask, f.x + 5, f.y + 2)).toBe(rail ? 0 : 1);
      expect(readWindowMaskPixel(mask, 141, 81)).toBe(0);
    }
  },
);

it("retains the balloon's hard clipping and the adjacent dialogue in both page masks", () => {
  const f = balloon();
  const patch = f.run();
  f.block.bubbleLayout = layout;
  const result = pageMasks(f, patch.sourceEraseConstraint);
  for (const mask of [
    result.inpaintWindowMasks[0],
    result.inpaintCompositeMasks[0],
  ]) {
    expect(readWindowMaskPixel(mask, f.x + 4, f.y + 2)).toBe(1);
    expect(readWindowMaskPixel(mask, 97, 77)).toBe(1);
    expect(readWindowMaskPixel(mask, 108, 83)).toBe(0);
    expect(readWindowMaskPixel(mask, 55, 94)).toBe(0);
  }
});

it("does not claim a neighboring balloon, uncorroborated sound or previously outlined selection", () => {
  const f = balloon();
  const peer: BubbleLayoutBlockPatch = {
    blockId: f.peer.id,
    bubbleLayout: layout,
    sourceEraseConstraint: {
      bounds: { x: f.x, y: f.y, w: 12, h: 8 },
      data: new Uint8Array(96).fill(1),
    },
  };
  expect(f.run([f.block.id], [f.patch, peer])).toBe(f.patch);
  f.patch.sourceEraseConstraint = { ...f.owner, outlinedReading: f.owner };
  expect(f.run()).toBe(f.patch);
  f.patch.sourceEraseConstraint = f.owner;
  f.segmentation.detections = [
    makeFilledDetection("onomatopoeia", 1, [51, 45, 99, 87]),
  ];
  expect(f.run()).toBe(f.patch);
  f.segmentation.detections = [
    makeFilledDetection("text", 0, [51, 45, 131, 92]),
  ];
  expect(f.run()).toBe(f.patch);
  f.block.textRole = "ordinary";
  expect(f.run()).toBe(f.patch);
});

it("does not infer extra ink in a hand-drawn sound rectangle", () => {
  const f = word();
  f.page.soundEffectReview = {
    producer: "hayai-regions-v1",
    contractVersion: 3,
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "first",
        bbox: f.block.bbox,
        detectorConfidence: 1,
        createdAt: f.page.createdAt,
      },
    ],
    resolvedRegions: [
      { blockId: f.block.id, regionId: "first", resolvedAt: f.page.createdAt },
    ],
  };
  f.complete();
  expect(f.plan.modelMask).toBe(f.body);
  f.page.soundEffectReview.resolvedRegions[0].blockId = "elsewhere";
  f.complete();
  expect(readWindowMaskPixel(f.plan.modelMask, f.x + 5, f.y + 2)).toBe(1);
});

const uncertain: Record<string, (f: ReturnType<typeof word>) => void> = {
  "a neighboring text box": (f) => {
    f.page.blocks.push({
      ...f.block,
      id: "other",
      textRole: "ordinary",
      bbox: { x: f.x, y: f.y, w: 12, h: 15 },
    });
  },
  "a weak detector response on the main face": (f) => {
    f.segmentation.detections = [
      makeFilledDetection("onomatopoeia", 1, [59, 67, 76, 89]),
    ];
  },
  "two detector instances": (f) => {
    f.segmentation.detections.push(f.segmentation.detections[0]);
  },
  "two plausible hooks": (f) => f.hook(f.x, f.y - 20),
  "a panel rail entering the terminal": (f) => f.paint(f.x + 3, 27, 2, 56),
  "a disconnected line in the tail's shoulder": (f) =>
    f.paint(f.x, f.y - 3, 14, 1),
  "a panel rail within the compositor's outer margin": (f) =>
    f.paint(f.x - 7, f.y - 11, 2, 32),
  "a line touching the large character's shoulder": (f) =>
    f.paint(73, 53, 22, 1),
  "gray artwork behind the terminal": (f) =>
    f.paint(f.x - 5, f.y - 5, 26, 5, 173),
  "a pale shaded shoulder with no blank paper": (f) =>
    f.paint(f.x - 5, f.y - 4, 26, 4, 196),
  "a different ink density": (f) => f.hook(f.x, f.y, 61),
  "a low-contrast mark": (f) => f.hook(f.x, f.y, 115),
  "an accent pair instead of a hook": (f) => {
    f.paint(f.x, f.y, 19, 17, 255);
    f.paint(f.x, f.y, 4, 12);
    f.paint(f.x + 8, f.y, 4, 12);
  },
  "a solid rectangular speck": (f) => f.paint(f.x, f.y, 16, 15),
  "a thin action line": (f) => f.paint(f.x - 13, f.y, 39, 4),
  "a crowded screen": (f) => {
    f.paint(45, 39, 96, 64, 255);
    for (let y = 0; y < 5; y++)
      for (let x = 0; x < 10; x++) f.paint(47 + x * 8, 40 + y * 8, 5, 5);
  },
  "a hook inside the body of the word": (f) => {
    f.paint(f.x, f.y, 16, 15, 255);
    f.hook(f.x - 1, f.y - 24);
  },
  "a block without a selected head": (f) => f.body.data.fill(0),
  "a fallback print plan": (f) => {
    f.plan.usesTypographySegmentation = false;
  },
};

it.each(Object.keys(uncertain))(
  "preserves the existing selection for %s",
  (caseName) => {
    const f = word();
    uncertain[caseName](f);
    const before = f.body.data.slice();
    f.complete();
    expect(f.plan.modelMask === f.body).toBe(true);
    expect(f.plan.compositeMask === f.body).toBe(true);
    expect(f.body.data.every((value, i) => value === before[i])).toBe(true);
  },
);

import { expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { completeReviewedStroke } from "../src/main/inpainting/patternWindowPolicy";
import type { ComicPageDetection } from "../src/main/bubbleLayout/contracts";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { resolvePatternFluxCompositePlan } from "../src/main/inpainting/patternFluxCompositePlan";
import { measureHorizontalSound } from "../src/main/inpainting/qwenHorizontalSound";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

function print(sourceText: string, h: number) {
  const width = 280,
    height = 180;
  const rect = { x: 32, y: 29, w: 200, h };
  const bitmap = Buffer.alloc(4 * width * height, 255);
  const logits = new Float32Array(width * height).fill(-8);
  const hit: ComicPageDetection = {
    label: "onomatopoeia",
    labelId: 1,
    score: 0.78,
    mask: { width, height, logits },
    box: [rect.x, rect.y, rect.x + rect.w, rect.y + h],
  };
  const block = { ...makeBlock(), textRole: "sound" as const, sourceText };
  const options = {
    width,
    height,
    bitmap,
    block,
    page: { ...makePage(), width, height, blocks: [block] },
    sourceRect: rect,
    regionMask: { bounds: rect, data: new Uint8Array(rect.w * h).fill(1) },
    conditionOnTypography: true,
    fallbackConstraint: null,
    segmentation: { imageWidth: width, imageHeight: height, detections: [hit] },
  };
  function paint(
    x: number,
    y: number,
    w: number,
    height: number,
    v = 24,
    owned = true,
  ) {
    for (let j = y; j < y + height; j++)
      for (let i = x; i < x + w; i++) {
        const p = (rect.y + j) * width + rect.x + i;
        bitmap.fill(v, 4 * p, 4 * p + 3);
        logits[p] = owned ? 8 : -8;
      }
  }
  const plan = () => resolvePatternFluxCompositePlan(options);
  const observe = (x: number, y: number) => {
    const { modelMask, compositeMask } = plan();
    return [modelMask, compositeMask].map((m) =>
      readWindowMaskPixel(m, rect.x + x, rect.y + y),
    );
  };
  function unchanged() {
    const plain = measureHorizontalSound(
      bitmap,
      options,
      rect,
      block.sourceText,
    );
    if (!plain) throw Error("Expected the original print mask");
    const { modelMask, compositeMask } = plan();
    for (const m of [modelMask, compositeMask]) {
      expect(m.bounds).toEqual(plain.bounds);
      expect(Buffer.compare(m.data, plain.data)).toBe(0);
    }
  }
  return { options, block, paint, hit, observe, unchanged };
}

function echo() {
  const page = print("スンスン", 70);
  page.paint(10, 31, 32, 16);
  page.paint(110, 21, 32, 16);
  page.paint(56, 25, 10, 2);
  page.paint(156, 15, 10, 2);
  page.paint(68, 38, 14, 3);
  page.paint(168, 28, 14, 6);
  return page;
}

it("recovers light paired strokes along a rising repeated sound without the panel or the space between letters", () => {
  const page = echo();
  page.paint(204, 44, 6, 4, 24, false);
  page.paint(-25, -12, 250, 2, 20, false);
  for (const [x, y] of [
    [12, 36],
    [56, 25],
    [80, 40],
    [156, 15],
    [176, 30],
  ])
    expect(page.observe(x, y)).toEqual([1, 1]);
  for (const [x, y] of [
    [205, 45],
    [90, -12],
    [96, 26],
  ])
    expect(page.observe(x, y)).toEqual([0, 0]);
  page.block.sourceText = "カサカサ";
  expect(page.observe(70, 39)).toEqual([1, 1]);
  page.block.sourceText = "カサコソ";
  page.unchanged();
});

it("requires corresponding positions, weight and ink on both repetitions", () => {
  const page = echo();
  page.paint(156, 15, 10, 2, 255, false);
  page.unchanged();
  page.paint(156, 2, 10, 2);
  page.unchanged();
  page.paint(156, 2, 10, 2, 255, false);
  page.paint(156, 15, 10, 2, 74);
  page.unchanged();
  page.paint(156, 15, 10, 2, 24, false);
  page.unchanged();
  page.paint(156, 15, 10, 2);
  page.paint(156, 15, 10, 7);
  page.unchanged();
  const detached = echo();
  detached.paint(92, 58, 10, 3);
  detached.unchanged();
});

it("leaves empty, clipped, displaced and ambiguous repetitions alone", () => {
  const empty = echo();
  empty.paint(56, 25, 10, 2, 255);
  empty.paint(156, 15, 10, 2, 255);
  empty.paint(68, 38, 14, 3, 255);
  empty.unchanged();
  const clipped = echo();
  clipped.paint(-2, 54, 10, 8);
  clipped.unchanged();
  const moved = echo();
  moved.paint(110, 21, 32, 16, 255);
  moved.paint(86, 21, 32, 16);
  moved.unchanged();
  const extra = echo();
  extra.paint(2, 9, 6, 2);
  extra.paint(102, 4, 6, 2);
  extra.unchanged();
});

function voiced() {
  const page = print("ガタ…", 102);
  page.paint(5, 18, 74, 14);
  page.paint(69, 18, 10, 57);
  page.paint(86, 47, 20, 21);
  page.paint(126, 29, 13, 48);
  page.paint(87, 6, 5, 31);
  return page;
}

it("recovers the detached voicing stroke without expanding through neighboring lettering", () => {
  const page = voiced();
  page.options.segmentation.detections.push({
    ...page.hit,
    label: "bubble",
    box: [229, 38, 268, 148],
  });
  expect(page.observe(89, 10)).toEqual([1, 1]);
  expect(page.observe(199, 31)).toEqual([0, 0]);
  page.block.sourceText = "カタ…";
  page.unchanged();
  page.block.sourceText = "ガタ…";
  page.paint(94, 6, 5, 31);
  page.unchanged();
});

it("requires a single verified sound instance covering the letters and the extra accent", () => {
  const page = voiced();
  const { detections } = page.options.segmentation;
  detections.push({ ...page.hit, label: "text" });
  page.unchanged();
  detections.pop();
  page.hit.label = "text";
  page.unchanged();
  page.hit.label = "onomatopoeia";
  delete page.hit.mask;
  page.unchanged();
  detections.length = 0;
  page.unchanged();
  const partial = voiced();
  partial.paint(87, 6, 5, 12, 24, false);
  partial.unchanged();
});

function reviewedLine() {
  const s = print("おっとー", 88);
  const { options, paint, block } = s;
  const { sourceRect: r, width, height, page, bitmap, segmentation } = options;
  block.bbox = pixelsToBbox(r, width, height);
  block.renderBbox = { ...block.bbox };
  block.bboxSpace = "normalized_1000";
  page.soundEffectReview = {
    producer: "hayai-regions-v1",
    contractVersion: 3,
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "manual",
        bbox: { ...block.bbox },
        createdAt: page.createdAt,
        detectorConfidence: 1,
      },
    ],
    resolvedRegions: [
      { regionId: "manual", blockId: block.id, resolvedAt: page.createdAt },
    ],
  };
  paint(12, 28, 25, 12);
  paint(54, 24, 36, 10);
  paint(119, 28, 47, 10);
  paint(60, 46, 24, 6);
  paint(60, 46, 1, 1, 255, false);
  const o: Parameters<typeof buildPatternPageMask>[0] = {
    page,
    width,
    height,
    bitmap,
    blockIds: [block.id],
    mode: "flux-region",
    conditionOnTypography: true,
    measureQwenBrush: true,
    typographySegmentation: segmentation,
  };
  const before = buildPatternPageMask({ ...o, hasProtectedMask: true });
  const [owner] = before.inpaintCompositeMasks,
    [model] = before.inpaintWindowMasks;
  const at = (m: typeof owner, x: number, y: number) =>
    readWindowMaskPixel(m, r.x + x, r.y + y);
  const index = (m: typeof owner, x: number, y: number) =>
    (r.y + y - m.bounds.y) * m.bounds.w + r.x + x - m.bounds.x;
  return { ...s, o, page, before, model, owner, at, index, r };
}

it("reaches an isolated stroke inside the original approved print without modifying any write boundary", () => {
  const s = reviewedLine();
  const { o, owner, model, before, at } = s;
  const original = Buffer.from(o.bitmap);
  const after = buildPatternPageMask(o);
  const [ink] = after.inpaintWindowMasks;
  expect(at(model, 72, 49)).toBe(0);
  expect(at(owner, 72, 49)).toBe(1);
  expect(at(ink, 72, 49)).toBe(1);
  expect(at(ink, 72, 53)).toBe(1);
  expect(at(ink, 72, 55)).toBe(0);
  expect(o.bitmap.equals(original)).toBe(true);
  expect(ink.bounds).toEqual(model.bounds);
  expect(after.inpaintWindows).toEqual(before.inpaintWindows);
  expect(after.inpaintCompositeMasks).toEqual(before.inpaintCompositeMasks);
  expect(after.inpaintWindowConstraints).toEqual(
    before.inpaintWindowConstraints,
  );
  expect(after.validationWindowMasks).toEqual(before.validationWindowMasks);
  expect(after.pageMask).toEqual(before.pageMask);
  const { bounds: r } = ink;
  let added = 0;
  for (let i = 0; i < ink.data.length; i++) {
    if (ink.data[i] === model.data[i]) continue;
    added++;
    expect(ink.data[i]).toBe(1);
    expect(
      readWindowMaskPixel(owner, r.x + (i % r.w), r.y + Math.floor(i / r.w)),
    ).toBe(1);
  }
  expect(added).toBeGreaterThan(100);
  expect(added).toBeLessThan(280);
});

it("retains the original model when its bytes are shared with the validator", () => {
  const { before, model, o, at } = reviewedLine();
  model.data = Buffer.from(model.data);
  const original = Buffer.from(model.data);
  completeReviewedStroke(before, o);
  expect(at(before.inpaintWindowMasks[0], 72, 49)).toBe(1);
  expect(Buffer.compare(model.data, original)).toBe(0);
  expect(Buffer.compare(before.validationWindowMasks[0].data, original)).toBe(
    0,
  );
});

type Line = ReturnType<typeof reviewedLine>;
const reject: [string, (s: Line) => void][] = [
  ["an unselected block", (s) => (s.o.blockIds = [])],
  ["a different page model", (s) => (s.o.measureQwenBrush = false)],
  ["a previous background", (s) => (s.page.inpaintedImagePath = "stored.png")],
  ["a previous mask", (s) => (s.page.inpaintMaskPath = "history.png")],
  ["a protected stroke", (s) => (s.o.hasProtectedMask = true)],
  ["an evidence request", (s) => (s.o.collectSourceGlyphEvidence = true)],
  [
    "an invalid selection",
    (s) => {
      if (s.block.renderBbox) s.block.renderBbox.x += 2;
    },
  ],
  ["an unreviewed block", (s) => delete s.page.soundEffectReview],
  ["the opposite direction", (s) => (s.block.sourceDirection = "vertical")],
  ["a rotated print", (s) => (s.block.rotationDeg = 14)],
  ["a balloon", (s) => (s.before.inpaintSpeechBubbleWindows[0] = true)],
  ["another block", (s) => s.page.blocks.push({ ...s.block, id: "peer" })],
  [
    "another detector",
    (s) => s.options.segmentation.detections.push({ ...s.hit, label: "text" }),
  ],
  ["partial detection", (s) => s.paint(60, 46, 12, 6, 24, false)],
  [
    "a narrower validation mask",
    (s) => {
      const m = s.before.validationWindowMasks[0];
      const data = m.data.slice();
      data[s.index(m, 70, 27)] = 0;
      s.before.validationWindowMasks[0] = { ...m, data };
    },
  ],
  ["a lost owner", (s) => (s.before.inpaintWindowConstraints[0] = null)],
  [
    "a cut through the stroke",
    (s) => (s.owner.data[s.index(s.owner, 75, 49)] = 0),
  ],
  [
    "a cut through the shoulder",
    (s) => (s.owner.data[s.index(s.owner, 75, 53)] = 0),
  ],
  [
    "a colour page",
    (s) => (s.o.bitmap[4 * ((s.r.y + 49) * s.o.width + s.r.x + 73)] = 197),
  ],
  [
    "a transparent pixel",
    (s) => (s.o.bitmap[4 * ((s.r.y + 49) * s.o.width + s.r.x + 73) + 3] = 0),
  ],
  ["a separate colour of ink", (s) => s.paint(60, 46, 24, 6, 58)],
  ["a different tone of paper", (s) => s.paint(60, 53, 24, 2, 186)],
  ["a line next to the candidate", (s) => s.paint(59, 54, 24, 1, 8, false)],
  ["two similarly detached strokes", (s) => s.paint(121, 49, 24, 6)],
  ["a strand of hair", (s) => s.paint(60, 48, 24, 4, 255, false)],
  ["an erased anchor", (s) => s.paint(12, 28, 25, 12, 255, false)],
  ["a nearby non-text mark", (s) => s.paint(81, 54, 8, 3, 20, false)],
  [
    "an unaligned mark even within a wide composite",
    (s) => {
      s.paint(60, 46, 24, 6, 255, false);
      s.paint(93, 46, 24, 6);
      s.owner.data.fill(1);
    },
  ],
  [
    "a mark on the frame boundary",
    (s) => {
      s.paint(60, 46, 24, 6, 255, false);
      s.paint(2, 51, 24, 6);
      s.owner.data.fill(1);
    },
  ],
];
it.each(reject)("keeps the existing model mask for %s", (_, mutate) => {
  const s = reviewedLine();
  mutate(s);
  const original = s.model.data.slice();
  completeReviewedStroke(s.before, s.o);
  expect(s.before.inpaintWindowMasks[0]).toBe(s.model);
  expect(Buffer.compare(s.model.data, original)).toBe(0);
});

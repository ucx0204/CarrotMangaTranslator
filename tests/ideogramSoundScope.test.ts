import { expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import {
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import { type SoundEdit } from "../src/main/inpainting/ideogramSoundScope";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { protectCrossingPen } from "../src/main/inpainting/ideogramCrossingPen";

function request(width = 64, height = 64) {
  const page = makePage(),
    block = page.blocks[0];
  page.width = width;
  page.height = height;
  block.textRole = "sound";
  const source = Buffer.alloc(width * height * 4, 240);
  const result = Buffer.alloc(source.length, 64);
  const context = createEmptyPatternMaskContext(width, height);
  context.validationBlockIds.push(block.id);
  context.pageMask.fill(1);
  const edit: SoundEdit = {
    page,
    runner: { illustratedTitleOptions },
    working: { width, height, bitmap: source },
    options: { inpaintingEngine: { model: "ideogram-4.6-q8" } },
  };
  const run = () => pasteMeasuredPaper(context, result, width, edit);
  return { page, block, source, result, context, edit, run };
}
it("keeps a union of explicit source selections on the working bitmap", () => {
  const { page, block, source, result, context, edit, run } = request();
  block.bboxSpace = "pixels";
  block.bbox = { x: 11.5, y: 12, w: 9, h: 12 };
  block.renderBbox = { x: 0, y: 0, w: 1000, h: 1000 };
  block.rotationDeg = 75;
  const other = { ...block, id: "right", bbox: { x: 16, y: 12, w: 26, h: 12 } };
  const gap = { ...block, id: "last", bbox: { x: 49, y: 15, w: 4, h: 3 } };
  page.blocks = [gap, other, block];
  context.validationBlockIds.push(other.id, gap.id);
  edit.options.inpaintingEngine = { model: "ideogram-4.6-q4" };
  page.inpaintMaskPath = "earlier";
  source[0] = 20;
  const expected = source[0];
  run();
  expect(result[0]).toEqual(expected);
  expect(context.pageMask.reduce((n, v) => n + v, 0)).toBe(31 * 12 + 4 * 3);
  expect(result[4 * (13 * 64 + 10)]).toBe(240);
  expect(result[4 * (13 * 64 + 11)]).toBe(64);
  expect(result[4 * (13 * 64 + 42)]).toBe(240);
  expect(result[4 * (15 * 64 + 50)]).toBe(64);
  expect(source[4 * (15 * 64 + 50)]).toBe(240);
});
function reviewed() {
  const q = request();
  const { page, block } = q;
  const region = {
    id: "r",
    bbox: { x: 381, y: 381, w: 238, h: 238 },
    detectorConfidence: 0.99,
  };
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [region],
    regionOverrides: [],
    manualRegions: [],
    resolvedRegions: [
      { regionId: "r", blockId: block.id, resolvedAt: page.createdAt },
    ],
  };
  return { ...q, review: page.soundEffectReview, region };
}
it("distinguishes native, reviewed, overridden and moved source geometry", () => {
  const { page, block, review, region, run, context, result } = reviewed();
  const count = () => context.pageMask.reduce((n, v) => n + v, 0);
  run();
  expect(count()).toBe(4096);
  block.bbox = region.bbox;
  run();
  expect(count()).toBe(4096);
  review.regionOverrides.push({
    regionId: "r",
    bbox: { x: 385, y: 385, w: 222, h: 222 },
    updatedAt: page.createdAt,
  });
  block.bbox = { x: 375, y: 375, w: 234.375, h: 234.375 };
  run();
  expect(count()).toBe(14 ** 2);
  context.pageMask.fill(1);
  block.bbox.x += 0.001;
  run();
  expect(count()).toBe(15 ** 2);
  review.regionOverrides = [];
  review.manualRegions.push({
    id: "r",
    bbox: block.bbox,
    createdAt: page.createdAt,
    detectorConfidence: 1,
  });
  run();
  expect(count()).toBe(15 ** 2);
  expect(result[0]).toBe(240);
});
it("leaves joint ordinary edits, ambiguous bindings and unchanged automatic blocks alone", () => {
  const { edit, page, block, context, run, result } = request();
  const old = Buffer.from(result);
  edit.options.inpaintingEngine = { model: "codex" };
  run();
  edit.options.inpaintingEngine = { model: "ideogram-4.6-q8" };
  edit.working.width++;
  run();
  edit.working.width--;
  edit.working.height++;
  run();
  edit.working.height--;
  block.textRole = "ordinary";
  run();
  block.textRole = "sound";
  context.validationBlockIds.push("missing");
  run();
  context.validationBlockIds.pop();
  block.workflowOrigin = {
    geometryKey: workflowRegionKey(page, block),
    initialFontSize: block.fontSizePx,
  };
  run();
  expect(result).toEqual(old);
});
function brush() {
  const w = 168,
    h = 152;
  const q = request(w, h),
    { source, result, page, block, context: c, edit } = q;
  const box = { x: 24, y: 22, w: 120, h: 110 };
  block.bbox = pixelsToBbox(box, w, h);
  source.fill(255);
  result.fill(255);
  const data = new Uint8Array(w * h),
    bounds = { x: 0, y: 0, w, h };
  const owner = { bounds, data },
    model = { bounds, data: new Uint8Array(w * h) };
  const hit = makeFilledDetection("onomatopoeia", 1, [60, 36, 130, 115]);
  const point = (x: number, y: number) => y * w + x;
  const gray = (j: number, value: number) =>
    source.fill(value, j * 4, j * 4 + 3);
  for (let y = box.y; y < box.y + box.h; y++)
    data.fill(1, point(box.x, y), point(box.x + box.w, y));
  for (let y = 36; y < 115; y++)
    model.data.fill(1, point(60, y), point(130, y));
  for (const x of [63, 79, 95, 111])
    for (let i = 0; i < 9; i++)
      for (let y = 52; y < 86; y++) gray(point(x + i, y), 24);
  for (let y = 62; y < 70; y++)
    for (let x = 1; x < 52; x++) gray(point(x, y), y === 69 ? 187 : 22);
  edit.options.typographySegmentation = {
    imageWidth: w,
    imageHeight: h,
    detections: [hit],
  };
  c.inpaintCompositeMasks = [owner];
  c.inpaintWindowMasks = [model];
  c.inpaintWindowConstraints = [owner];
  c.validationWindowMasks = [owner];
  c.inpaintWindowGroupIds = [["qwen-brush:" + block.id]];
  c.inpaintCompositeFeatherPx = [0];
  c.inpaintSpeechBubbleWindows = [false];
  const image = { box, source, result, width: w, height: h, mask: c.pageMask };
  const restore = () => protectCrossingPen(image, model, owner, hit, page);
  return { ...q, owner, model, hit, point, image, restore, gray };
}
function automaticBrush() {
  const q = brush();
  const { block, page, context, edit, point, owner, hit } = q;
  edit.options.blockId = block.id;
  block.rotationDeg = 0;
  context.inpaintWindowGroupIds[0].push(
    "qwen-measured-sound-outline:" + block.id,
  );
  // The automatic outline crosses the review edge. A visible segment of
  // the line remains on the other side of the measured outline.
  for (let y = 59; y < 72; y++) owner.data.fill(1, point(18, y), point(24, y));
  const region = {
    id: "native",
    bbox: block.bbox,
    detectorConfidence: hit.score,
    sourceDetectionIds: ["one"],
  };
  page.soundEffectReview = {
    producer: "hayai-regions-v1",
    contractVersion: 3,
    regions: [region],
    resolvedRegions: [
      { regionId: region.id, blockId: block.id, resolvedAt: page.createdAt },
    ],
    regionOverrides: [],
    manualRegions: [],
  };
  return { ...q, region, review: page.soundEffectReview };
}
it("protects a connected pen through the automatic outline and preserves the measured letters", () => {
  const { run, result, context, point, source, owner } = automaticBrush();
  const mask = owner.data.slice();
  run();
  for (const x of [18, 23, 24, 47]) {
    expect(result[4 * point(x, 65)]).toBe(22);
    expect(context.pageMask[point(x, 65)]).toBe(0);
  }
  expect(result[4 * point(17, 65)]).toBe(255);
  expect(result[4 * point(64, 65)]).toBe(255);
  expect(source[4 * point(64, 65)]).toBe(24);
  expect(context.pageMask[point(64, 65)]).toBe(1);
  expect(Buffer.from(mask).equals(owner.data)).toBe(true);
});

type AutomaticBrush = ReturnType<typeof automaticBrush>;
const rejectedBrush: [string, (s: AutomaticBrush) => void][] = [
  ["detector mismatch", ({ hit }) => (hit.score -= 0.01)],
  ["a split detector", ({ region }) => region.sourceDetectionIds.push("two")],
  [
    "an empty detector key",
    ({ region }) => (region.sourceDetectionIds[0] = ""),
  ],
  [
    "a nearby review",
    ({ review, region }) =>
      review.regions.push({
        ...region,
        id: "other",
        sourceDetectionIds: ["near"],
      }),
  ],
  [
    "a detector shared with a distant review",
    ({ review, region, owner }) => {
      owner.bounds.h = 144;
      owner.data = owner.data.subarray(0, owner.bounds.h * owner.bounds.w);
      review.regions.push({
        ...region,
        id: "other",
        bbox: { x: 200, y: 976, w: 300, h: 16 },
      });
    },
  ],
  [
    "a small fraction of missing ink",
    ({ point, context }) => {
      for (let y = 62; y < 70; y++)
        context.pageMask.fill(0, point(24, y), point(40, y));
    },
  ],
  [
    "a duplicate binding",
    ({ review: r }) => r.resolvedRegions.push(r.resolvedRegions[0]),
  ],
  ["a duplicate region", ({ review: r }) => r.regions.push(r.regions[0])],
  [
    "a dismissed region",
    ({ review: r }) => (r.dismissedRegionIds = ["native"]),
  ],
  [
    "a nearby override",
    ({ review: r, page, block }) =>
      r.regionOverrides.push({
        regionId: "other",
        bbox: block.bbox,
        updatedAt: page.createdAt,
      }),
  ],
  [
    "another owner",
    ({ page, block }) => page.blocks.push({ ...block, id: "peer" }),
  ],
  [
    "a competing detector",
    ({ edit }) =>
      edit.options.typographySegmentation?.detections.push(
        makeFilledDetection("text", 0, [6, 30, 19, 90]),
      ),
  ],
  [
    "a partial validation mask",
    ({ context: c, model }) => (c.validationWindowMasks[0] = model),
  ],
  ["a missing outline", ({ context: c }) => c.inpaintWindowGroupIds[0].pop()],
  ["a previous erase", ({ page }) => (page.inpaintMaskPath = "prior")],
  [
    "a shared region",
    ({ edit, block }) =>
      (edit.options.sharedInpaintGroupIdsByBlock = { [block.id]: ["joint"] }),
  ],
  ["a rotated block", ({ block }) => (block.rotationDeg = 5)],
  ["a different selection", ({ edit }) => (edit.options.blockId = "other")],
  [
    "a short exposed mark",
    ({ gray, point }) => {
      for (let x = 1; x < 11; x++)
        for (let y = 62; y < 70; y++) gray(point(x, y), 255);
    },
  ],
];
it.each(rejectedBrush)(
  "leaves the automatic margin intact with %s",
  (_, change) => {
    const q = automaticBrush();
    change(q);
    const before = Buffer.from(q.result);
    q.run();
    expect(before.equals(q.result)).toBe(true);
  },
);

it("restores an erased ruled pen crossing the selection without touching detected letters", () => {
  const { run, source, result, context, point } = brush();
  const at = (x: number, y: number) => result[4 * point(x, y)];
  source.fill(255, 4 * point(38, 66), 4 * point(38, 66) + 3);
  context.pageMask[point(39, 65)] = 0;
  run();
  expect(at(35, 65)).toBe(22);
  expect(at(35, 69)).toBe(187);
  expect(at(39, 65)).toBe(255);
  expect(at(14, 65)).toBe(22);
  expect(context.pageMask[point(35, 65)]).toBe(0);
  expect(at(64, 65)).toBe(255);
  expect(source[4 * point(64, 65)]).toBe(24);
  expect(context.pageMask[point(64, 65)]).toBe(1);
});
it("does not protect incomplete detector coverage, partial handwriting, colour or a disconnected line", () => {
  const { source, point, hit, owner, model, image, gray, restore } = brush();
  const unchanged = Buffer.from(image.result);
  hit.score = 0.5;
  restore();
  hit.score = 0.98;
  owner.data[point(62, 42)] = 0;
  restore();
  owner.data[point(62, 42)] = 1;
  model.data[point(63, 56)] = 0;
  restore();
  model.data[point(63, 56)] = 1;
  source[0] = 44;
  restore();
  source[0] = 255;
  image.box.w = 64;
  restore();
  image.box.w = 120;
  image.box.h = 151;
  image.mask.fill(0);
  restore();
  image.mask.fill(1);
  for (let y = 62; y < 70; y++)
    for (let x = 1; x < 26; x++) gray(point(x, y), 255);
  restore();
  for (let y = 52; y < 86; y++)
    for (let x = 63; x < 72; x++) gray(point(x, y), 255);
  restore();
  expect(image.result).toEqual(unchanged);
});
it("requires isolated fresh ownership for restoration inside the selection", () => {
  const { context: c, edit, block, run, result, point } = brush();
  const second = { ...block, id: "copy" };
  edit.page.blocks.push(second);
  c.validationBlockIds.push(second.id);
  c.inpaintCompositeMasks.push(c.inpaintCompositeMasks[0]);
  run();
  c.validationBlockIds.pop();
  c.inpaintCompositeMasks.pop();
  c.inpaintSpeechBubbleWindows[0] = true;
  run();
  c.inpaintSpeechBubbleWindows[0] = false;
  block.rotationDeg = 34;
  run();
  block.rotationDeg = 0;
  edit.options.sharedInpaintGroupIdsByBlock = { [block.id]: ["peer"] };
  run();
  expect(result[point(35, 65) * 4]).toBe(255);
});

it("preserves an antialiased connector into detected source ink", () => {
  const { point, gray, restore, image } = brush();
  for (let x = 52; x <= 60; x++) gray(point(x, 64), 155);
  restore();
  expect(image.result[point(40, 65) * 4]).toEqual(255);
});
it("checks source ink before treating an empty detection as a plate", () => {
  const { context: c, edit, point, owner, run, result } = brush();
  c.inpaintWindowGroupIds = [[]];
  run();
  edit.options.typographySegmentation = {
    imageWidth: 168,
    imageHeight: 152,
    detections: [],
  };
  run();
  c.inpaintWindowMasks = [owner];
  c.inpaintWindowConstraints = [null];
  c.inpaintCompositeFeatherPx = [2];
  run();
  expect(result[point(35, 65) * 4]).toEqual(255);
});
it("uses an explicit current source when a former region has no geometry", () => {
  const { review, run, context } = reviewed();
  review.regions = [];
  run();
  expect(context.pageMask.reduce((n, v) => n + v, 0)).toBe(16 ** 2);
});

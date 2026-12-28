import { expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import { type MangaPage } from "../src/shared/libraryTypes";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../src/shared/pageWorkflowPolicy";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import type { SoundEdit } from "../src/main/inpainting/ideogramSoundScope";

const width = 444,
  height = 120;
const frame = { x: 50, y: 40, w: 320, h: 40 };
const pixel = (x: number, y: number) => (frame.y + y) * width + frame.x + x;
const index = (x: number, y: number) => y * frame.w + x;
type Block = MangaPage["blocks"][number];
function pageWithReview() {
  const page = makePage();
  Object.assign(page, { width, height });
  const auto = page.blocks[0];
  auto.bbox = pixelsToBbox({ x: 10, y: 10, w: 32, h: 12 }, width, height);
  auto.textRole = "ordinary";
  auto.textDisplayMode = "translation-only";
  auto.translatedText = "";
  auto.workflowOrigin = {
    geometryKey: workflowRegionKey(page, auto),
    initialFontSize: auto.fontSizePx,
    initialFontStyle: { textColor: auto.textColor },
  };
  const key = (stage: "detect" | "ocr", blocks: Block[]) =>
    workflowStageKey({ ...page, blocks }, stage);
  page.pageWorkflow = {
    runId: "scan",
    planKey: "read",
    stages: ["detect", "ocr"],
    findings: [],
    steps: {
      detect: {
        inputKey: key("detect", []),
        outputKey: key("detect", [auto]),
        status: "completed",
      },
      ocr: {
        inputKey: key("ocr", [{ ...auto, sourceText: "" }]),
        outputKey: key("ocr", [auto]),
        status: "completed",
      },
    },
  };
  const block: Block = {
    ...makePage().blocks[0],
    id: "added",
    sourceText: "ウワーッ",
    translatedText: "우와아!",
    rotationDeg: 0,
    textRole: "sound",
    bbox: pixelsToBbox(frame, width, height),
  };
  page.blocks.push(block);
  const region = {
    id: "direct",
    detectorConfidence: 1 as const,
    createdAt: page.createdAt,
    bbox: { ...block.bbox },
  };
  const review: NonNullable<MangaPage["soundEffectReview"]> = {
    producer: "hayai-regions-v1",
    contractVersion: 3,
    regions: [{ id: "remote", bbox: auto.bbox, detectorConfidence: 0.91 }],
    regionOverrides: [],
    manualRegions: [region],
    resolvedRegions: [
      { regionId: region.id, blockId: block.id, resolvedAt: page.createdAt },
    ],
  };
  page.soundEffectReview = review;
  return { page, block, review, auto };
}
// Construct paired hollow glyphs with a common offset shadow. A sign
// or a thin rule without this matching shadow must be left untouched.
function original() {
  const source = Buffer.alloc(4 * width * height, 255);
  const pen = (x: number, y: number, w: number, h: number, shade: number) => {
    for (let i = 0; i < w; i++)
      for (let j = 0; j < h; j++) {
        const p = 4 * pixel(i + x, j + y);
        source.fill(shade, p, p + 3);
      }
  };
  for (const shift of [4, 0]) {
    const color = shift ? 160 : 18;
    for (const x of [13, 43, 256, 286]) {
      const a = x + shift,
        t = 7 + shift;
      pen(a, t, 21, 4, color);
      pen(a, t + 20, 21, 4, color);
      pen(a, t, 4, 24, color);
      pen(a + 17, t, 4, 24, color);
    }
    pen(70 + shift, 18 + shift, 180, 3, color);
  }
  pen(74, 21, 176, 1, 209);
  pen(74, 13, 172, 1, 249);
  pen(74, 15, 172, 1, 251);
  return { source, pen };
}
function setup() {
  const info = pageWithReview(),
    { page, block } = info;
  const { source, pen } = original();
  const context = createEmptyPatternMaskContext(width, height);
  const mask = (): (typeof context.inpaintCompositeMasks)[number] => ({
    bounds: frame,
    data: new Uint8Array(frame.w * frame.h),
  });
  const owner = mask(),
    model = mask();
  const result = Buffer.from(source);
  for (let y = 0; y < frame.h; y++)
    for (let x = 0; x < frame.w; x++) {
      if (x >= 87 && x < 243) continue;
      const p = pixel(x, y);
      context.pageMask[p] = owner.data[index(x, y)] = 1;
      model.data[index(x, y)] = Number(source[4 * p] < 96);
      result.fill(255, 4 * p, 4 * p + 3);
    }
  context.validationBlockIds = [block.id];
  context.inpaintCompositeMasks = [owner];
  context.inpaintWindowConstraints = [owner];
  context.inpaintWindowMasks = [model];
  context.validationWindowMasks = [model];
  context.inpaintWindowGroupIds = [
    ["qwen-sound:" + encodeURIComponent(block.sourceText) + ":" + block.id],
  ];
  context.inpaintSpeechBubbleWindows = [false];
  context.inpaintCompositeFeatherPx = [0];
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [makeFilledDetection("panel", 0, [0, 0, width, height])],
  };
  const edit: SoundEdit = {
    page,
    working: { width, height, bitmap: source },
    runner: { illustratedTitleOptions },
    options: {
      blockId: block.id,
      inpaintingEngine: { model: "ideogram-4.6-q4" },
      typographySegmentation: segmentation,
    },
  };
  const run = () => pasteMeasuredPaper(context, result, width, edit);
  const keep = (x: number, y: number) => {
    const p = pixel(x, y);
    owner.data[index(x, y)] = model.data[index(x, y)] = context.pageMask[p] = 0;
    source.copy(result, 4 * p, 4 * p, 4 * p + 4);
  };
  return {
    ...info,
    edit,
    source,
    result,
    model,
    owner,
    pen,
    context,
    run,
    keep,
    segmentation,
  };
}
type Case = ReturnType<typeof setup>;
it.each(["ideogram-4.6-q4", "ideogram-4.6-q8"] as const)(
  "cleans only a registered horizontal vowel on white paper for %s",
  (modelName) => {
    const f = setup();
    const { edit, source, result, context, owner, model, run, keep, pen } = f;
    edit.options.inpaintingEngine = { model: modelName };
    pen(255, 17, 1, 1, 227);
    pen(254, 16, 1, 1, 241);
    for (const [x, y] of [
      [256, 18],
      [256, 17],
      [255, 17],
      [254, 16],
    ])
      keep(x, y);
    const before = Buffer.from(source),
      modelBefore = model.data.slice(),
      ownerBefore = owner.data.slice();
    const mask = context.pageMask.slice();
    run();
    expect(result[4 * pixel(125, 18)]).toBe(255);
    expect(result[4 * pixel(125, 23)]).toBe(255);
    expect(result[4 * pixel(182, 13)]).toBe(255);
    expect(result[4 * pixel(182, 14)]).toBe(255);
    expect(context.pageMask[pixel(182, 14)]).toBe(0);
    expect(context.pageMask[pixel(182, 13)]).toBe(1);
    expect(result[4 * pixel(256, 17)]).toBe(255);
    expect(result[4 * pixel(254, 16)]).toBe(255);
    expect(result.every((v) => v === 255)).toBe(true);
    expect(source.equals(before)).toBe(true);
    expect(owner.data.every((v, i) => v === ownerBefore[i])).toBe(true);
    expect(model.data.every((v, i) => v === modelBefore[i])).toBe(true);
    expect(
      context.pageMask.every(
        (v, i) => v === mask[i] || (!mask[i] && v === 1 && source[4 * i] < 255),
      ),
    ).toBe(true);
  },
);
function rejected(cases: Record<string, (q: Case) => void>) {
  for (const [label, mutate] of Object.entries(cases)) {
    const f = setup();
    mutate(f);
    const image = Buffer.from(f.result),
      mask = f.context.pageMask.slice();
    f.run();
    expect(f.result.equals(image), label).toBe(true);
    expect(Buffer.from(f.context.pageMask).equals(mask), label).toBe(true);
  }
}
it("requires a single matching hard composite and an unedited manual review", () => {
  rejected({
    prior: ({ page }) => (page.inpaintedImagePath = "old"),
    restoredBrush: ({ page }) => (page.maskProvenance = "retouch-updated"),
    mask: ({ page }) => (page.inpaintMaskPath = "saved"),
    sourceOwner: ({ edit, owner }) =>
      (edit.options.sourceEraseConstraintsByBlock = { a: owner }),
    ordinary: ({ block }) => (block.textRole = "ordinary"),
    stale: ({ auto }) => (auto.sourceText = "changed"),
    rotated: ({ block }) => (block.rotationDeg = 3),
    stretched: ({ block }) => (block.renderBbox = block.bbox),
    auto: ({ review }) => (review.manualRegions = []),
    multiple: ({ review }) =>
      review.manualRegions.push({
        ...review.manualRegions[0],
        id: "duplicate",
      }),
    moved: ({ review }) => (review.manualRegions[0].bbox.x += 0.001),
    detection: ({ review, block }) => (review.regions[0].bbox = block.bbox),
    binding: ({ review }) => (review.resolvedRegions[0].blockId = "other"),
    partial: ({ edit }) => (edit.options.excludedBlockIds = ["previous"]),
    batch: ({ edit, block }) => (edit.options.blockIds = [block.id]),
    group: ({ context }) => (context.inpaintWindowGroupIds = [[]]),
    model: ({ model }) => model.data.fill(0),
    composite: ({ owner }) => (owner.data[index(40, 10)] = 0),
    alias: ({ owner, context }) =>
      (owner.data = context.pageMask.subarray(0, frame.w * frame.h)),
    oneSided: ({ keep }) => {
      for (let x = 70; x < 87; x++)
        for (let y = 0; y < frame.h; y++) keep(x, y);
    },
    incomplete: ({ context }) => (context.pageMask[pixel(13, 12)] = 0),
    disjoint: ({ owner, context }) =>
      (context.pageMask[pixel(143, 17)] = owner.data[index(143, 17)] = 1),
    externalModel: ({ model }) => (model.data[index(146, 18)] = 1),
    free: ({ context }) => (context.inpaintWindowConstraints = [null]),
    cover: ({ context }) => (context.coverChecks = new Map()),
    bubble: ({ context }) => (context.inpaintSpeechBubbleWindows = [true]),
    hit: ({ segmentation }) =>
      (segmentation.detections = [
        makeFilledDetection("text", 0, [115, 49, 220, 71]),
      ]),
  });
});
it("keeps rules, emphasis, shading and uncertain or partial print", () => {
  rejected({
    ordinaryText: ({ block }) => (block.sourceText = "セリフ"),
    english: ({ block, context }) => {
      block.sourceText = "Aーッ";
      context.inpaintWindowGroupIds = [
        ["qwen-sound:" + encodeURIComponent(block.sourceText) + ":" + block.id],
      ];
    },
    singlePost: ({ pen }) => pen(256, 2, 60, 37, 255),
    noInitial: ({ pen }) => pen(8, 3, 56, 34, 255),
    touching: ({ pen }) => pen(63, 18, 9, 3, 18),
    shadowless: ({ pen }) => pen(74, 21, 180, 4, 255),
    detached: ({ pen }) => pen(74, 21, 176, 1, 255),
    thinRule: ({ pen }) => pen(70, 9, 180, 2, 161),
    extraMark: ({ pen }) => pen(312, 0, 2, 4, 32),
    offPageShadow: ({ pen }) => pen(316, 20, 3, 8, 32),
    isolated: ({ pen }) => pen(42, 3, 26, 34, 255),
    noStroke: ({ pen }) => pen(70, 18, 180, 3, 255),
    noInk: ({ pen }) => pen(0, 0, 320, 40, 255),
    edge: ({ pen, result, source }) => {
      pen(145, -1, 2, 40, 124);
      source.copy(
        result,
        pixel(145, -1) * 4,
        pixel(145, -1) * 4,
        pixel(147, -1) * 4,
      );
    },
    pair: ({ pen }) => pen(72, 9, 178, 2, 30),
    speedLine: ({ pen }) => pen(88, 31, 90, 1, 170),
    heavy: ({ pen }) => pen(72, 25, 180, 15, 72),
    lowLight: ({ pen }) => pen(0, 0, 320, 40, 225),
    dullPaper: ({ pen }) => pen(0, 0, 320, 40, 248),
    untouched: ({ source, result }) => source.copy(result),
    changed: ({ result }) => (result[4 * pixel(144, 18)] = 39),
    color: ({ source }) => (source[4 * pixel(151, 7) + 1] = 0),
    alpha: ({ source }) => (source[4 * pixel(154, 22) + 3] = 234),
    translucent: ({ result }) => (result[4 * pixel(160, 19) + 3] = 233),
  });
});
it("does not extend paper recovery to isolated pale rules or terminal accents", () => {
  const { result, context, run, keep, pen } = setup();
  pen(74, 15, 172, 1, 255);
  for (let x = 87; x < 243; x++) keep(x, 15);
  for (const x of [256, 286]) {
    for (let y = 14; y < 18; y++) keep(x, y);
  }
  run();
  expect(result[4 * pixel(126, 19)]).toBe(255);
  expect(result[4 * pixel(126, 13)]).toBe(249);
  expect(context.pageMask[pixel(126, 13)]).toBe(0);
  expect(result[4 * pixel(256, 17)]).toBe(18);
  expect(result[4 * pixel(286, 17)]).toBe(18);
});
it("leaves faint marks on slightly toned paper and respects a changed terminal", () => {
  const { source, result, keep, run } = setup();
  for (let y = 0; y < frame.h; y++)
    for (let x = 0; x < frame.w; x++) {
      const k = 4 * pixel(x, y);
      if (source[k] === 255) source.fill(251, k, k + 3);
    }
  keep(256, 17);
  result[4 * pixel(256, 17)] = 37;
  run();
  expect(result[4 * pixel(126, 19)]).toBe(251);
  expect(result[4 * pixel(126, 13)]).toBe(249);
  expect(result[4 * pixel(256, 17)]).toBe(37);
});

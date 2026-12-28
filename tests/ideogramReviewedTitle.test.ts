import { normalizedRegionToPixelRect } from "../src/shared/region";
import { buildKoharuTypographyCompositeMask } from "../src/main/inpainting/koharuTypographyMask";
import { expect, it } from "vitest";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../src/shared/pageWorkflowPolicy";
import { pixelsToBbox } from "../src/shared/geometry";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import { reviewedTitlePeer } from "../src/main/inpainting/ideogramReviewedTitle";
import { bboxToPixelRect } from "../src/main/inpainting/maskGeometry";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { TranslationBlock as Block } from "../src/shared/textTypes";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";

const width = 200,
  height = 400,
  n = width * height;
const at = (x: number, y: number) => y * width + x;
const pink = [130, 54, 219, 255],
  gold = [22, 202, 238, 255],
  cloth = [177, 170, 210, 255];
const box = (x: number, y: number, w: number, h: number) =>
  pixelsToBbox({ x, y, w, h }, width, height);

function required<T>(item: T | null | undefined): T {
  if (item == null) throw Error("missing fixture input");
  return item;
}
function receipt(page: MangaPage, blocks: Block[]) {
  const before = { ...page, blocks },
    empty = { ...page, blocks: [] };
  const blank = {
    ...page,
    blocks: blocks.map((b) => ({ ...b, sourceText: "" })),
  };
  page.pageWorkflow = {
    runId: "receipt",
    planKey: "scan",
    stages: ["detect", "ocr"],
    findings: [],
    steps: {
      detect: {
        status: "completed",
        inputKey: workflowStageKey(empty, "detect"),
        outputKey: workflowStageKey(before, "detect"),
      },
      ocr: {
        status: "completed",
        inputKey: workflowStageKey(blank, "ocr"),
        outputKey: workflowStageKey(before, "ocr"),
      },
    },
  };
}
function fixture() {
  const page = makePage();
  page.width = width;
  page.height = height;
  page.analysisStatus = "completed";
  const sourceText = "君の物語を読む";
  const word = (id: string, x: number, text: string): Block => {
    const b: Block = {
      ...page.blocks[0],
      id,
      sourceText: text,
      translatedText: "",
      textRole: "ordinary",
      textDisplayMode: "translation-only",
      confidence: 0.91,
      sourceDirection: "vertical",
      rotationDeg: 0,
      bbox: box(x, 76, 42, 248),
    };
    b.workflowOrigin = {
      geometryKey: workflowRegionKey(page, b),
      initialFontSize: b.fontSizePx,
      initialFontStyle: { textColor: b.textColor },
    };
    return b;
  };
  const peer = word("ocr", 64, sourceText),
    other = word("other", 134, "別の物語を読む");
  const selected: Block = {
    ...page.blocks[0],
    id: "title",
    bbox: box(60, 70, 50, 260),
    renderBbox: box(60, 70, 50, 260),
    renderBboxSpace: "normalized_1000",
    textRole: "sound",
    fontSizePx: 32,
    rotationDeg: 0,
    sourceText,
  };
  const review: NonNullable<MangaPage["soundEffectReview"]> = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "manual",
        bbox: { ...selected.bbox },
        detectorConfidence: 1,
        createdAt: page.createdAt,
      },
    ],
    resolvedRegions: [
      { regionId: "manual", blockId: selected.id, resolvedAt: page.updatedAt },
    ],
  };
  page.blocks = [peer, other, selected];
  page.soundEffectReview = review;
  const seal = () => receipt(page, [peer, other]);
  seal();
  const source = Buffer.alloc(n * 4, Buffer.from(pink));
  const mark = makeFilledDetection("text", 0, [64, 76, 106, 324]);
  mark.score = 0.9100002;
  const logits = new Float32Array(n).fill(-1);
  mark.mask = { width, height, logits };
  for (let y = 83; y < 317; y++) {
    if ((y - 83) % 48 > 34) continue;
    for (let x = 71; x < 99; x++) {
      logits[at(x, y)] = 1;
      source.set(gold, 4 * at(x, y));
    }
  }
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [mark, makeFilledDetection("text", 0, [134, 76, 176, 324])],
  };
  const options: Parameters<typeof buildPatternPageMask>[0] = {
    width,
    height,
    mode: "flux-region",
    page,
    bitmap: source,
    blockId: selected.id,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    typographySegmentation: segmentation,
  };
  const plan = () => buildPatternPageMask(options);
  return {
    source,
    options,
    page,
    selected,
    other,
    peer,
    review,
    mark,
    logits,
    segmentation,
    seal,
    plan,
  };
}
type Fixture = ReturnType<typeof fixture>;
it.each(["ideogram-4.6-q4", "ideogram-4.6-q8"] as const)(
  "restricts the manual %s edit to one verified original title",
  async (model) => {
    const s = fixture();
    const { page, peer, other, selected, options, source } = s;
    if (model.endsWith("q4")) {
      options.blockIds = [selected.id];
      options.blockId = undefined;
    }
    const control = buildPatternPageMask({
      ...options,
      page: { ...page, blocks: [other, selected] },
    });
    const ctx = s.plan();
    expect(ctx.reviewedTitle).toBe(0);
    expect(ctx.inpaintWindowMasks).toEqual(control.inpaintWindowMasks);
    expect(ctx.inpaintCompositeMasks).toEqual(control.inpaintCompositeMasks);
    expect(ctx.pageMask.some(Boolean)).toBe(true);
    expect(ctx.validationBlockIds).toEqual([selected.id]);
    expect(ctx.validationWindowMasks[0]).toBe(ctx.inpaintCompositeMasks[0]);
    expect(ctx.validationBlockIds).not.toContain(peer.id);
    const saved = structuredClone(page),
      before = Buffer.from(source);
    const bitmap = Buffer.from(source),
      engine: InpaintingEngine = {
        model,
        backend: "cpu",
        runRootDir: "",
        runtimePath: "",
        async dispose() {},
        async inpaint(out, _w, _h, mask) {
          const { bounds: b, data } = ctx.inpaintCompositeMasks[0];
          for (let i = 0; i < data.length; i++)
            if (data[i]) {
              const pos = at(b.x + (i % b.w), b.y + Math.floor(i / b.w));
              out.set(cloth, pos * 4);
              mask[pos] = 1;
            }
        },
      };
    await runPatternInpaintingEngine({
      ...options,
      engine,
      inputImagePath: page.imagePath,
      bitmap,
      maskContext: ctx,
      toneReference: { page, source },
    });
    expect(source.equals(before)).toBe(true);
    expect(page).toEqual(saved);
    const hard = required(control.inpaintWindowConstraints[0]);
    let drift = 0,
      missing = 0,
      added = 0;
    for (let i = 0; i < n; i++) {
      const x = i % width,
        y = Math.floor(i / width),
        change = bitmap.readUInt32LE(i * 4) !== source.readUInt32LE(i * 4);
      if (change !== !!ctx.pageMask[i]) missing++;
      if (!change) continue;
      const { x: l, y: t, w, h } = hard.bounds;
      if (
        x < 60 ||
        x >= 110 ||
        y < 70 ||
        y >= 330 ||
        x < l ||
        x >= l + w ||
        y < t ||
        y >= t + h ||
        !hard.data[(y - t) * w + x - l] ||
        bitmap[4 * i + 3] !== 255
      )
        drift++;
      if (bitmap.readUInt32LE(4 * i) !== Buffer.from(cloth).readUInt32LE())
        added++;
    }
    expect({ drift, missing }).toEqual({ drift: 0, missing: 0 });
    expect(added).toBeGreaterThan(60);
  },
);

const denied: Array<[string, (s: Fixture) => void]> = [
  ["a translated OCR entry", (s) => (s.peer.translatedText = "보존")],
  ["a manual source change", (s) => (s.peer.sourceText = "君の作品を読む")],
  [
    "same altered text in both fields",
    (s) => {
      s.peer.sourceText = s.selected.sourceText = "冬の物語を読む";
    },
  ],
  ["a similar reading", (s) => (s.selected.sourceText = "君の物語を読んだ")],
  [
    "a short label",
    (s) => {
      s.selected.sourceText = s.peer.sourceText = "夜の絵";
      s.seal();
    },
  ],
  [
    "an English label",
    (s) => {
      s.selected.sourceText = s.peer.sourceText = "STUDIO";
      s.seal();
    },
  ],
  [
    "an unchanged role with another language",
    (s) => {
      s.selected.sourceText = s.peer.sourceText = "ABCこんにちは";
      s.seal();
    },
  ],
  ["a manual style", (s) => s.peer.fontSizePx++],
  ["a local opacity change", (s) => (s.peer.opacity = 0.1)],
  ["a manual shape", (s) => (s.peer.renderBbox = s.peer.bbox)],
  ["a preserved source", (s) => (s.peer.inpaintExcluded = true)],
  [
    "a source recognition segment",
    (s) => (required(s.peer.workflowOrigin).recognitionBboxes = [[1, 2, 3, 4]]),
  ],
  [
    "an alternate source direction",
    (s) => (s.peer.sourceDirection = "horizontal"),
  ],
  ["one displaced edge", (s) => s.peer.bbox.x++],
  [
    "a stale OCR region key",
    (s) => (required(s.peer.workflowOrigin).geometryKey = "stale"),
  ],
  ["manual region not materialized", (s) => (s.review.resolvedRegions = [])],
  [
    "an unrelated registration",
    (s) => (s.review.resolvedRegions[0].regionId = "another"),
  ],
  [
    "a manual correction",
    (s) =>
      (s.review.regionOverrides = [
        { regionId: "another", bbox: s.selected.bbox, updatedAt: "now" },
      ]),
  ],
  ["a dismissed region", (s) => (s.review.dismissedRegionIds = ["other"])],
  ["an adjusted source box", (s) => (s.review.manualRegions[0].bbox.x += 5)],
  ["a resized render box", (s) => required(s.selected.renderBbox).w++],
  ["an edited confidence", (s) => (s.peer.confidence = 0.899)],
  ["a different operator", (s) => (s.review.producer = "hunyuan-regions-v1")],
  ["selection excluded", (s) => (s.selected.inpaintExcluded = true)],
  ["another tag", (s) => (s.selected.textRole = "ordinary")],

  [
    "a second detection",
    (s) =>
      s.segmentation.detections.push(
        makeFilledDetection("text", 0, [54, 100, 62, 132]),
      ),
  ],
  ["a missing mask", (s) => (s.mark.mask = undefined)],
  [
    "a stale OCR receipt",
    (s) =>
      (required(required(s.page.pageWorkflow).steps.ocr).outputKey = "stale"),
  ],
  [
    "a failed OCR pass",
    (s) =>
      (required(required(s.page.pageWorkflow).steps.ocr).status = "failed"),
  ],
  [
    "a previous translated page",
    (s) =>
      (required(s.page.pageWorkflow).steps.translate = required(
        s.page.pageWorkflow,
      ).steps.ocr),
  ],
  ["a custom image", (s) => (s.page.inpaintedImagePath = "uploaded.png")],
  [
    "a retained retouch mask",
    (s) => (s.page.maskProvenance = "retouch-updated"),
  ],
  ["an existing erasure", (s) => (s.page.inpaintMaskPath = "mask.png")],
  [
    "a second target",
    (s) => (s.options.blockIds = [s.selected.id, s.other.id]),
  ],
  ["a nonmatching ID list", (s) => (s.options.blockIds = [s.other.id])],
  ["a skipped peer", (s) => (s.options.excludedBlockIds = [s.peer.id])],
  ["another model", (s) => (s.options.measureIdeogramOutline = false)],
  [
    "a shared area",
    (s) =>
      (s.options.sharedInpaintGroupIdsByBlock = { [s.selected.id]: ["group"] }),
  ],
  [
    "an independent constraint",
    (s) =>
      (s.options.sourceEraseConstraintsByBlock = {
        [s.other.id]: {
          bounds: { x: 0, y: 0, w: 1, h: 1 },
          data: new Uint8Array(1),
        },
      }),
  ],
  [
    "a mask painted over the original",
    (s) => (s.source[4 * at(60, 92) + 3] = 0),
  ],
  ["a nontitle", (s) => s.source.fill(Buffer.from([80, 80, 80, 255]))],
  [
    "an unchanged header but an altered page",
    (s) => (s.page.imagePath = "other.png"),
  ],
  ["an unrelated OCR entry selected", (s) => (s.options.blockId = s.other.id)],
  ["a failed empty mask", (s) => s.logits.fill(-1)],
];
it.each(denied)("keeps standard peer protection with %s", (_, edit) => {
  const s = fixture();
  edit(s);
  const control = buildPatternPageMask({
    ...s.options,
    measureIdeogramOutline: false,
  });
  const ctx = s.plan();
  expect(ctx.reviewedTitle).toBeUndefined();
  expect(Buffer.from(ctx.pageMask).equals(control.pageMask)).toBe(true);
});

function measuredFixture() {
  const s = fixture(),
    ctx = s.plan();
  const plan = {
    usesTypographySegmentation: true,
    speechBubble: false,
    modelMask: ctx.inpaintWindowMasks[0],
    compositeMask: ctx.inpaintCompositeMasks[0],
    constraint: ctx.inpaintWindowConstraints[0],
  };
  const context: { reviewedTitle?: number } = {};
  const proof = () =>
    reviewedTitlePeer(
      s.options,
      s.selected,
      plan,
      context,
      bboxToPixelRect,
      buildKoharuTypographyCompositeMask,
    );
  return { ...s, plan, context, proof };
}
type Measured = ReturnType<typeof measuredFixture>;
const mismatches: Array<[string, (s: Measured) => void]> = [
  [
    "one hole in a hard constraint",
    (s) => required(s.plan.constraint).data.fill(0),
  ],
  ["a missing hard constraint", (s) => (s.plan.constraint = null)],
  ["a clipped core", (s) => (s.plan.modelMask.data[100] = 0)],
  ["a displaced mask", (s) => s.plan.modelMask.bounds.x--],
  ["an unregistered detection", (s) => (s.mark.box[0] -= 5)],
  [
    "a missing segmentation",
    (s) => (s.options.typographySegmentation = undefined),
  ],
  ["a stale frame", (s) => s.segmentation.imageHeight++],
  ["a second bubble", (s) => (s.plan.speechBubble = true)],
  [
    "a non-typographic source",
    (s) => (s.plan.usesTypographySegmentation = false),
  ],
  ["an altered label", (s) => (s.mark.label = "onomatopoeia")],
  ["an invisible source ink", (s) => s.logits.fill(-1)],
  ["a completely absent detection", (s) => (s.segmentation.detections = [])],
  ["a missing gold face", (s) => s.source.fill(Buffer.from(pink))],
  ["gold at the outer edge", (s) => s.source.fill(Buffer.from(gold))],
  ["a clipped owner", (s) => (s.plan.compositeMask.bounds.w = 12)],
  [
    "a mask crossing the registered box",
    (s) => (s.plan.modelMask.bounds.x = 61),
  ],
  ["an altered owner", (s) => s.plan.compositeMask.data.fill(0)],
  ["a partial page", (s) => (s.options.blockId = s.peer.id)],
  ["an unscoped page", (s) => (s.options.blockId = undefined)],
  ["a missing OCR receipt", (s) => (s.page.pageWorkflow = undefined)],
  [
    "a second overlapping peer",
    (s) => {
      s.other.bbox = s.peer.bbox;
      s.seal();
    },
  ],
  [
    "a scoped bubble",
    (s) => (s.options.bubbleLayoutConstraintBlockIds = [s.selected.id]),
  ],
  ["a different ink association", (s) => (s.mark.score = Number.NaN)],
];
it.each(mismatches)(
  "rejects %s without changing a mask or review record",
  (_, edit) => {
    const s = measuredFixture();
    edit(s);
    const prior = structuredClone(s.plan);
    expect(s.proof()).toBeUndefined();
    expect(s.context.reviewedTitle).toBeUndefined();
    expect(s.plan.constraint?.bounds).toEqual(prior.constraint?.bounds);
    expect(s.plan.modelMask.bounds).toEqual(prior.modelMask.bounds);
    expect(
      Buffer.from(s.plan.modelMask.data).equals(prior.modelMask.data),
    ).toBe(true);
  },
);
it("keeps the existing segmentation size validation", () => {
  const s = fixture();
  s.segmentation.imageHeight++;
  expect(() => s.plan()).toThrow(/segmentation image size/);
});
it.each([56, 62] as const)(
  "uses only measured native lettering at a %ipx manual width",
  (w) => {
    const s = fixture();
    const first = s.plan();
    const manual = box(85 - w / 2, 70, w, 260);
    s.review.manualRegions[0].bbox = { ...manual };
    const authored = normalizedRegionToPixelRect(manual, s.page, 1);
    s.selected.bbox = pixelsToBbox(authored, width, height);
    s.selected.renderBbox = { ...s.selected.bbox };
    const control = buildPatternPageMask({
      ...s.options,
      measureIdeogramOutline: false,
    });
    expect(control.usesKoharuTypographyComposite).toBe(false);
    const actual = s.plan();
    expect(actual.reviewedTitle).toBe(0);
    expect(actual.usesKoharuTypographyComposite).toBe(true);
    expect(actual.inpaintWindowMasks[0].bounds).toEqual(
      first.inpaintWindowMasks[0].bounds,
    );
    expect(Buffer.from(actual.pageMask).equals(first.pageMask)).toBe(true);
    expect(
      Buffer.from(actual.inpaintCompositeMasks[0].data).equals(
        first.inpaintCompositeMasks[0].data,
      ),
    ).toBe(true);
    expect(actual.validationBlockIds).toEqual([s.selected.id]);
  },
);
it("retains the normal empty-mask outcome without the original glyphs", () => {
  const s = fixture();
  s.peer.translatedText = "편집됨";
  const ctx = s.plan();
  expect(ctx.reviewedTitle).toBeUndefined();
  expect(ctx.pageMask.some(Boolean)).toBe(false);
});
it("requires both one-pixel protection rows around the original OCR entry", () => {
  const s = measuredFixture();
  s.peer.bbox = box(61, 76, 45, 248);
  required(s.peer.workflowOrigin).geometryKey = workflowRegionKey(
    s.page,
    s.peer,
  );
  s.seal();
  expect(s.proof()).toBeUndefined();
  expect(s.context.reviewedTitle).toBeUndefined();
});

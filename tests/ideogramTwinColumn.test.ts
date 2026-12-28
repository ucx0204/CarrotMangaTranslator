import { expect, it } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import type { TranslationBlock as Block } from "../src/shared/textTypes";
import type { MangaPage } from "../src/shared/libraryTypes";
import { pixelsToBbox } from "../src/shared/geometry";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../src/shared/pageWorkflowPolicy";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import { nativeInkSampler } from "../src/main/inpainting/ideogramSoundTip";

const width = 240,
  height = 420,
  size = width * height;
const at = (x: number, y: number) => y * width + x;
const box = (x: number, y: number, w: number, h: number) =>
  pixelsToBbox({ x, y, w, h }, width, height);
const gold = [12, 209, 253, 255],
  white = [248, 248, 248, 255],
  pink = [125, 38, 215, 255],
  ornament = [45, 157, 240, 255];
type Options = Parameters<typeof buildPatternPageMask>[0];

function receipt(page: MangaPage, blocks: Block[]) {
  const scan = { ...page, blocks };
  page.pageWorkflow = {
    runId: "scan",
    planKey: "detected",
    stages: ["detect", "ocr"],
    findings: [],
    steps: {
      detect: {
        status: "completed",
        inputKey: workflowStageKey({ ...page, blocks: [] }, "detect"),
        outputKey: workflowStageKey(scan, "detect"),
      },
      ocr: {
        status: "completed",
        inputKey: workflowStageKey(
          {
            ...page,
            blocks: blocks.map((b) => ({ ...b, sourceText: "" })),
          },
          "ocr",
        ),
        outputKey: workflowStageKey(scan, "ocr"),
      },
    },
  };
}

function word(page: MangaPage, x: number, mixed: boolean, source: Buffer) {
  const score = mixed ? 0.48 : 0.72;
  const text = mixed ? "雪の村へ帰る" : "夏の町を望む";
  const common: Block = {
    ...page.blocks[0],
    sourceDirection: "vertical",
    sourceText: text,
    rotationDeg: 0,
    fontSizePx: 16,
  };
  const peer: Block = {
    ...common,
    id: String(x),
    textRole: "ordinary",
    textDisplayMode: "translation-only",
    translatedText: "",
    bbox: box(x, 68, 46, 284),
    confidence: score,
  };
  peer.workflowOrigin = {
    geometryKey: workflowRegionKey(page, peer),
    initialFontSize: peer.fontSizePx,
    initialFontStyle: { textColor: peer.textColor },
  };
  const manual: Block = {
    ...common,
    id: String(x) + "-sound",
    textRole: "sound",
    translatedText: mixed ? "눈 마을로 돌아가" : "여름 마을을 바라보다",
    bbox: mixed ? box(x - 9, 60, 64, 300) : box(x - 4, 60, 54, 300),
  };
  const mark = makeFilledDetection("text", 0, [x, 68, x + 46, 352]);
  const logits = new Float32Array(size).fill(-1);
  mark.mask = { width, height, logits };
  mark.score = score + 0.0000001;
  for (let y = 72; y < 348; y++) {
    if ((y - 72) % 50 >= 26) continue;
    for (let u = x + 7; u < x + 39; u++) {
      const i = at(u, y);
      logits[i] = 1;
      source.set(mixed && y < 222 ? white : gold, i * 4);
    }
  }
  const border = at(x + 1, 84);
  source.set(ornament, border * 4);
  return { peer, manual, mark, logits, border, x };
}
function fixture() {
  const page = makePage();
  page.width = width;
  page.height = height;
  const source = Buffer.alloc(4 * size, Buffer.from(pink));
  const left = word(page, 54, true, source);
  const right = word(page, 138, false, source);
  const words = [left.peer, right.peer],
    sounds = [left.manual, right.manual];
  page.blocks = [...words, ...sounds];
  const review: NonNullable<MangaPage["soundEffectReview"]> = {
    producer: "hayai-regions-v1",
    contractVersion: 3,
    regions: [],
    regionOverrides: [],
    manualRegions: sounds.map((s) => ({
      id: "area-" + s.id,
      bbox: { ...s.bbox },
      detectorConfidence: 1,
      createdAt: page.createdAt,
    })),
    resolvedRegions: sounds.map((s) => ({
      regionId: "area-" + s.id,
      blockId: s.id,
      resolvedAt: page.createdAt,
    })),
  };
  page.soundEffectReview = review;
  const seg = {
    imageWidth: width,
    imageHeight: height,
    detections: [right.mark, left.mark],
  };
  receipt(page, words);
  const o: Options = {
    width,
    height,
    bitmap: source,
    page,
    blockId: left.manual.id,
    mode: "flux-region",
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    typographySegmentation: seg,
  };
  return { page, source, left, right, review, o, seg };
}
type Sample = ReturnType<typeof fixture>;
function prior(page: MangaPage) {
  page.inpaintedImagePath = "previous.png";
  page.inpaintMaskPath = "previous.mask";
  page.maskProvenance = "actual-mask";
}
function action(
  s: Sample,
  model: "ideogram-4.6-q4" | "ideogram-4.6-q8",
  mask?: Uint8Array,
) {
  const { o, page } = s;
  const c = buildPatternPageMask(o),
    source = o.bitmap;
  if (!source) throw Error("missing test bitmap");
  const result = Buffer.alloc(size * 4, Buffer.from([192, 178, 195, 41]));
  c.pageMask.fill(1);
  const paste = () =>
    pasteMeasuredPaper(c, result, width, {
      page,
      runner: { illustratedTitleOptions },
      working: {
        width,
        height,
        bitmap: source,
        assetPath: page.inpaintedImagePath ?? page.imagePath,
      },
      options: { ...o, inpaintingEngine: { model } },
      loadMaskArtifact: mask && (async () => mask),
    });
  return { c, source, result, paste };
}
it.each(["ideogram-4.6-q4", "ideogram-4.6-q8"] as const)(
  "lets %s erase either column first and keeps all other pixels unchanged",
  async (model) => {
    const s = fixture();
    const order = model.endsWith("q4") ? [s.left, s.right] : [s.right, s.left];
    let history: Uint8Array | undefined;
    for (const selected of order) {
      s.o.blockId = selected.manual.id;
      const before = structuredClone(s.page);
      const { c, result, source, paste } = action(s, model, history);
      const check = c.coverChecks?.get(selected.manual.id);
      expect(check?.column).toBe(true);
      expect(c.validationBlockIds).toEqual([selected.manual.id]);
      expect(c.validationWindowMasks[0]).toBe(c.inpaintCompositeMasks[0]);
      const hard = c.inpaintWindowConstraints[0];
      if (!hard) throw Error("missing measured envelope");
      const allowed = nativeInkSampler(hard),
        mask = nativeInkSampler(c.inpaintWindowMasks[0]);
      await paste();
      let wrong = 0,
        changedInk = 0;
      for (let i = 0; i < size; i++) {
        const x = i % width,
          y = Math.floor(i / width),
          k = i * 4;
        const changed = result.readUInt32LE(k) !== source.readUInt32LE(k);
        if (changed !== !!c.pageMask[i]) wrong++;
        if (changed && (!allowed(x, y) || history?.[i])) wrong++;
        if (result[k + 3] !== source[k + 3]) wrong++;
        if (Boolean(mask(x, y)) !== Boolean(selected.logits[i] > 0)) wrong++;
        if (changed && selected.logits[i] > 0) changedInk++;
      }
      expect(changedInk).toBe(6 * 26 * 32);
      expect(wrong).toBe(0);
      expect(c.pageMask[selected.border]).toBe(0);
      expect(s.page).toEqual(before);
      history = c.pageMask;
      s.o.bitmap = result;
      prior(s.page);
    }
  },
);

const refusals: Array<[string, (s: Sample) => void]> = [
  ["translated OCR peer", (s) => (s.left.peer.translatedText = "다른 대사")],
  ["another translated block", (s) => (s.right.peer.translatedText = "대사")],
  ["a local style", (s) => (s.right.peer.opacity = 0.45)],
  ["an edited reading", (s) => (s.left.manual.sourceText = "森の村へ帰る")],
  [
    "another manual change",
    (s) => (s.right.manual.sourceText = "秋の町を望む"),
  ],
  [
    "the same edit to both fields",
    (s) => {
      s.left.manual.sourceText = s.left.peer.sourceText = "森の村へ帰る";
    },
  ],
  ["an empty entry", (s) => (s.left.manual.translatedText = "")],
  ["a protected peer", (s) => (s.left.peer.inpaintExcluded = true)],
  [
    "an adjusted layout",
    (s) => (s.left.manual.renderBbox = s.left.manual.bbox),
  ],
  ["an extra group", (s) => (s.o.sharedInpaintGroupIdsByBlock = { x: ["y"] })],
  ["a different selection", (s) => (s.o.blockIds = [s.right.manual.id])],
  ["an unconfirmed selection", (s) => (s.o.blockId = undefined)],
  ["a changed review", (s) => s.review.manualRegions[0].bbox.x++],
  ["a missing link", (s) => s.review.resolvedRegions.pop()],
  [
    "an ambiguous link",
    (s) => {
      s.review.resolvedRegions[1].regionId = s.review.manualRegions[0].id;
    },
  ],
  ["an unconfirmed detector", (s) => (s.right.manual.confidence = 0.8)],
  ["an edited confidence", (s) => (s.left.peer.confidence = 0.47)],
  ["a stale detector", (s) => (s.right.mark.score = 0.71)],
  ["a displaced mark", (s) => (s.left.mark.box = [45, 69, 73, 341])],
  [
    "an adjacent balloon",
    (s) => {
      s.seg.detections.push(makeFilledDetection("bubble", 1, [38, 76, 51, 98]));
    },
  ],
  ["a second detection", (s) => s.seg.detections.push(s.left.mark)],
  ["a missing mask", (s) => (s.left.mark.mask = undefined)],
  ["empty native ink", (s) => s.left.logits.fill(-1)],
  ["an empty adjacent instance", (s) => s.right.logits.fill(-1)],
  [
    "a malformed neighbouring mask",
    (s) => {
      s.right.mark.mask = { width, height, logits: new Float32Array(2) };
    },
  ],
  ["a changed page", (s) => (s.page.imagePath = "unverified.png")],
  ["an unknown prior edit", (s) => (s.page.inpaintedImagePath = "old.png")],
  ["a retouch mask", (s) => (s.page.maskProvenance = "retouch-updated")],
  ["invisible pixels", (s) => (s.source[at(68, 80) * 4 + 3] = 0)],
  [
    "no gold",
    (s) => {
      s.left.logits.forEach((v, i) => {
        if (v > 0) s.source.set(white, 4 * i);
      });
    },
  ],
  [
    "no pink edge",
    (s) => {
      s.left.logits.forEach((v, i) => {
        if (v < 0) s.source.set(white, 4 * i);
      });
    },
  ],
  [
    "a missing character",
    (s) => s.left.logits.fill(-1, at(0, 100), at(0, 155)),
  ],
  ["a different model", (s) => (s.o.measureIdeogramOutline = false)],
];
it.each(refusals)("retains ordinary ownership for %s", (_name, mutate) => {
  const s = fixture();
  mutate(s);
  const c = buildPatternPageMask(s.o);
  expect(c.coverChecks?.get(s.left.manual.id)?.column).toBeUndefined();
  const expected = buildPatternPageMask({
    ...s.o,
    measureIdeogramOutline: false,
  });
  expect(Buffer.from(c.pageMask).equals(expected.pageMask)).toBe(true);
});

it.each([
  "one glyph",
  "all letters",
  "a prior pixel",
  "a missing mask",
  "a short mask",
])("rolls back a background change when protected by %s", async (kind) => {
  const s = fixture();
  prior(s.page);
  const mask = new Uint8Array(kind === "a short mask" ? 1 : size);
  mask[at(s.right.x + 14, 81)] = 1;
  if (kind === "a prior pixel") mask[at(s.left.x + 13, 85)] = 1;
  const { c, result, source, paste } = action(
    s,
    "ideogram-4.6-q4",
    kind === "a missing mask" ? undefined : mask,
  );
  for (let i = 0; i < size; i++)
    if (
      s.left.logits[i] > 0 &&
      (kind === "all letters" || (kind === "one glyph" && i < at(0, 105)))
    )
      source.copy(result, i * 4, i * 4, i * 4 + 4);
  expect(c.coverChecks?.get(s.left.manual.id)?.column).toBe(true);
  await paste();
  expect(source.equals(result)).toBe(true);
  expect(c.pageMask.some(Boolean)).toBe(false);
});

import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi, onTestFinished } from "vitest";
import {
  automaticQwenPaper,
  makeFilledDetection,
  makePage,
} from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/geometry";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { expandWindowMaskToPage } from "../src/main/inpainting/inpaintingWindowMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { inpaintPatternPage } from "../src/main/inpainting/patternPage";
import { retryDialoguePaper } from "../src/main/inpainting/qwenDialoguePaperRetry";
import { bboxToPixelRect } from "../src/main/inpainting/maskGeometry";

const nativeImage = vi.hoisted(() => ({
  createFromPath: vi.fn(),
  createFromBitmap: vi.fn(),
}));
vi.mock("electron", () => ({ nativeImage }));

type Options = Parameters<typeof buildPatternPageMask>[0];
const width = 144,
  height = 232;
const word = { x: 36, y: 36, w: 58, h: 160 };
const at = (x: number, y: number) => y * width + x;

// Synthetic ink on a projection of white paper. Screen reaches into
// one corner of the OCR box. The detector missed the last small glyph.
function column(detectLast = false) {
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.bbox = pixelsToBbox(word, width, height);
  block.sourceDirection = "vertical";
  block.sourceText = "火水木金土";
  block.textRole = "ordinary";
  block.sourceFontFacePx = 32;
  block.sourceFontSizeConfidence = 0.9;
  block.workflowOrigin = {
    geometryKey: workflowRegionKey(page, block),
    initialFontSize: 32,
  };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const expected = new Uint8Array(width * height);
  const text = makeFilledDetection("text", 0, [36, 36, 94, 196]);
  const logits = new Float32Array(width * height).fill(-1);
  text.mask = { width, height, logits };
  function grey(x: number, y: number, value: number) {
    const i = 4 * at(x, y);
    bitmap.fill(value, i, i + 3);
  }
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const outside =
        x < 32 || x >= 99 || y < 32 || y >= 201 || (x >= 93 && y < 40);
      grey(x, y, outside ? ((x + y) % 3 ? 127 : 30) : 253);
    }
  function stamp(
    x: number,
    y: number,
    side: number,
    bar: number,
    detected = true,
  ) {
    for (let v = 0; v < side; v++)
      for (let u = 0; u < side; u++) {
        const inset = Math.min(u, v, side - 1 - u, side - 1 - v);
        const middle = Math.min(Math.abs(u - side / 2), Math.abs(v - side / 2));
        if (inset >= bar && middle > 0.44 * bar) continue;
        grey(x + u, y + v, 14);
        const k = at(x + u, y + v);
        expected[k] = 1;
        if (detected) logits[k] = 1;
      }
  }
  for (let row = 0; row < 5; row++) {
    const y = 39 + row * 32;
    stamp(42, y, 26, 3);
    if (row === 1) continue;
    stamp(74, y, 11, 1);
    stamp(74, y + 15, 11, 1, row !== 4 || detectLast);
  }
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [text],
  };
  const o: Options = {
    page,
    width,
    height,
    bitmap,
    mode: "flux-region",
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    typographySegmentation: segmentation,
  };
  return { o, block, text, segmentation, expected, grey, logits };
}

type Column = ReturnType<typeof column>;
function automaticColumn() {
  const f = column();
  automaticQwenPaper(f.o);
  return f;
}

function retry({ o, block }: Column) {
  return retryDialoguePaper(
    undefined,
    o,
    block,
    bboxToPixelRect(block.bbox, o.page),
    () => undefined,
  );
}
function verify(f: Column) {
  const { o, block, expected } = f;
  const before = Buffer.from(o.bitmap);
  const ctx = buildPatternPageMask(o);
  expect(ctx.inpaintWindows).toHaveLength(0);
  expect(ctx.measuredPaper).toHaveLength(1);
  expect(ctx.validationBlockIds).toEqual([block.id]);
  expect(o.bitmap.equals(before)).toBe(true);
  expect(Buffer.from(ctx.pageMask).equals(expected)).toBe(true);
  expect(
    Buffer.from(
      expandWindowMaskToPage(ctx.validationWindowMasks[0], width, height),
    ).equals(expected),
  ).toBe(true);
  pasteMeasuredPaper(ctx, o.bitmap, width);
  for (let i = 0; i < expected.length; i++) {
    const pixel = expected[i] ? 0xfffdfdfd : before.readUInt32LE(4 * i);
    if (o.bitmap.readUInt32LE(4 * i) !== pixel)
      throw new Error("Unexpected composite at " + i);
  }
}

describe("Ideogram vertical dialogue with ruby beside screen", () => {
  it("restores every stroke including the missed reading and keeps all other BGRA bytes", () => {
    const f = column();
    expect(f.expected.reduce((a, b) => a + b, 0)).toBe(2255);
    expect(f.logits[at(74, 192)]).toBe(-1);
    expect(f.expected[at(74, 192)]).toBe(1);
    verify(f);
  });
  // Model and composite areas captured before enabling this retry.
  it.each([
    ["Qwen", true, "flux-region", 9889, 11786],
    ["Flux", false, "flux-region", 12040, 7335],
    ["glyph", false, "glyph", 7663, 7663],
    ["Codex", false, "codex-region", 10168, 10168],
  ] as const)(
    "keeps the %s model window",
    (name, conditionOnTypography, mode, modelArea, compositeArea) => {
      const { o, block } = column();
      const context = buildPatternPageMask({
        ...o,
        mode,
        conditionOnTypography,
        measureIdeogramOutline: false,
        measureQwenBrush: name === "Qwen",
      });
      expect(context.inpaintWindows).toHaveLength(1);
      expect(context.measuredPaper).toBeUndefined();
      expect(context.validationBlockIds).toEqual([block.id]);
      expect(context.pageMask.filter(Boolean)).toHaveLength(modelArea);
      expect(
        context.inpaintCompositeMasks[0].data.filter(Boolean),
      ).toHaveLength(compositeArea);
    },
  );
  it.each(["OCR", "native"] as const)(
    "requires a pixel centre strictly inside the %s bottom edge",
    (key) => {
      for (const bottom of [192.49, 192.5, 192.51]) {
        const f = column();
        if (key === "native") f.text.box[3] = bottom;
        else {
          f.block.bbox = pixelsToBbox(
            { ...word, h: bottom - word.y },
            width,
            height,
          );
          f.block.workflowOrigin = {
            initialFontSize: 32,
            geometryKey: workflowRegionKey(f.o.page, f.block),
          };
        }
        if (bottom > 192.5) verify(f);
        else expect(retry(f)).toBeUndefined();
      }
    },
  );

  it.each(["ideogram-4.6-q4", "ideogram-4.6-q8"] as const)(
    "keeps the original and reports incomplete if both paper and %s fail",
    async (model) => {
      const root = mkdtempSync(join(tmpdir(), "ruby-paper-"));
      vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", join(root, "app.log"));
      onTestFinished(() => {
        vi.unstubAllEnvs();
        rmSync(root, { force: true, recursive: true });
      });
      const { o, grey, block } = column();
      grey(41, 80, 0);
      const before = Buffer.from(o.bitmap);
      nativeImage.createFromPath.mockReturnValue({
        getSize: () => ({ width, height }),
        toBitmap: () => o.bitmap,
        isEmpty: () => false,
      });
      const inpaint = vi.fn(async () => undefined);
      const result = await inpaintPatternPage(o.page, {
        typographySegmentation: o.typographySegmentation,
        inpaintingEngine: {
          model,
          backend: "cpu",
          runtimePath: "fixture",
          runRootDir: "fixture",
          inpaint,
          async dispose() {},
        },
      });
      expect(inpaint).toHaveBeenCalledOnce();
      expect(result).toEqual({
        page: o.page,
        blocksErased: 0,
        blocksIncomplete: 1,
        erasedBlockIds: [],
        incompleteBlockIds: [block.id],
      });
      expect(nativeImage.createFromBitmap).not.toHaveBeenCalled();
      expect(o.bitmap.equals(before)).toBe(true);
    },
  );
});

const single = (x: number, y: number) => ({
  bounds: { x, y, w: 1, h: 1 },
  data: new Uint8Array([1]),
});
it("uses the same measured column in fresh automatic Qwen without an Ideogram outline", () => {
  const f = automaticColumn();
  expect(f.logits[at(74, 192)]).toBe(-1);
  verify(f);
  expect(f.o.measureIdeogramOutline).toBe(false);
});

const qwenVetoes: Array<[string, (f: Column) => void]> = [
  ["an explicit full selection", ({ o, block }) => (o.blockIds = [block.id])],
  ["a manual size", ({ block }) => (block.fontSizeIntent = "manual")],
  ["an edited OCR reading", ({ block }) => (block.sourceText += " ")],
  ["horizontal OCR", ({ block }) => (block.sourceDirection = "horizontal")],
  ["an incomplete scan", ({ o }) => (o.page.analysisStatus = "idle")],
  ["a separate dot", ({ grey }) => grey(82, 73, 40)],
  [
    "a competing owner",
    ({ o }) => (o.sourceEraseConstraintsByBlock = { peer: single(103, 63) }),
  ],
  [
    "a second instance",
    ({ segmentation, text }) => segmentation.detections.push(text),
  ],
  ["a missing instance", ({ text }) => delete text.mask],
  [
    "an erased region",
    ({ o, block }) => (o.page.erasedWorkflowRegions = { [block.id]: "old" }),
  ],
  [
    "a changed detector receipt",
    ({ o }) => {
      const step = o.page.pageWorkflow?.steps.detect;
      if (!step) throw Error("Missing detection");
      step.outputKey = "stale";
    },
  ],
  [
    "a prior erase pass",
    ({ o }) => {
      const steps = o.page.pageWorkflow?.steps;
      if (!steps) throw Error("Missing workflow");
      steps.erase = steps.ocr;
    },
  ],
  [
    "an additional recognition box",
    ({ block }) => {
      if (!block.workflowOrigin) throw Error("Missing origin");
      block.workflowOrigin.recognitionBboxes = [[36, 36, 94, 196]];
    },
  ],
  [
    "a segmented reading",
    ({ block }) => {
      if (!block.workflowOrigin) throw Error("Missing origin");
      block.workflowOrigin.recognitionSegments = [
        { x1: 36, y1: 36, x2: 94, y2: 196, ocrText: block.sourceText },
      ];
    },
  ],
];
it.each(qwenVetoes)("keeps the Qwen model window for %s", (_, change) => {
  const f = automaticColumn();
  change(f);
  const { o } = f;
  const prior = buildPatternPageMask({ ...o, measureQwenBrush: false });
  const plan = buildPatternPageMask(o);
  expect(plan.measuredPaper).toBeUndefined();
  expect(plan.inpaintWindows).toHaveLength(1);
  expect(plan.inpaintWindows).toEqual(prior.inpaintWindows);
  expect(Buffer.from(plan.pageMask).equals(prior.pageMask)).toBe(true);
});

it("rejects a detached glyph shifted off the vertical axis", () => {
  const f = column();
  for (let y = 71; y < 97; y++) {
    for (let x = 71; x >= 42; x--) {
      const ink = x >= 46 && f.expected[at(x - 4, y)];
      f.grey(x, y, ink ? 14 : 253);
      f.logits[at(x, y)] = ink ? 1 : -1;
    }
  }
  expect(retry(f)).toBeUndefined();
});

const vetoes: Array<[string, (f: Column) => void]> = [
  ["a single selected block", ({ o, block }) => (o.blockId = block.id)],
  ["a stale selection", ({ o }) => (o.blockIds = ["stale"])],
  ["an exclusion", ({ o }) => (o.excludedBlockIds = ["excluded"])],
  ["the previous output", ({ o }) => (o.page.inpaintedImagePath = "prior.png")],
  ["the previous mask", ({ o }) => (o.page.inpaintMaskPath = "mask.png")],
  ["a retouch", ({ o }) => (o.page.maskProvenance = "retouch-updated")],
  ["a moved selection", ({ block }) => (block.bbox.x += 3)],
  [
    "a shared balloon",
    ({ o, block }) =>
      (o.sharedInpaintGroupIdsByBlock = { [block.id]: ["pair"] }),
  ],
  [
    "a balloon constraint",
    ({ o, block }) => (o.bubbleLayoutConstraintBlockIds = [block.id]),
  ],
  [
    "an owner",
    ({ o, block }) =>
      (o.sourceEraseConstraintsByBlock = { [block.id]: single(0, 0) }),
  ],
  [
    "one peer pixel in the sample",
    ({ o }) => (o.sourceEraseConstraintsByBlock = { other: single(103, 63) }),
  ],
  [
    "another source",
    ({ o, block }) => o.page.blocks.push({ ...block, id: "peer" }),
  ],
  [
    "an excluded peer",
    ({ o, block }) =>
      o.page.blocks.push({ ...block, id: "peer", inpaintExcluded: true }),
  ],
  [
    "a manual balloon",
    ({ block }) =>
      (block.bubbleLayout = {
        version: 1,
        direction: "vertical",
        origin: "manual",
        regions: [],
        confidence: 1,
        insetRatio: 0,
      }),
  ],
  [
    "a moved overlay",
    ({ block }) =>
      (block.generatedLettering = {
        version: 1,
        dataUrl: "",
        sourceText: "",
        translatedText: "",
      }),
  ],
  ["sound", ({ block }) => (block.textRole = "sound")],
  ["rotation", ({ block }) => (block.rotationDeg = 1)],
  ["horizontal text", ({ block }) => (block.sourceDirection = "horizontal")],
  ["foreign characters", ({ block }) => (block.sourceText = "ABCDE")],
  ["a reading over kana", ({ block }) => (block.sourceText = "あいうえお")],
  [
    "a different number of letters",
    ({ block }) => (block.sourceText = "月火水木金土"),
  ],
  ["unmeasured size", ({ block }) => delete block.sourceFontFacePx],
  [
    "an unknown font confidence",
    ({ block }) => delete block.sourceFontSizeConfidence,
  ],
  [
    "an invalid font size",
    ({ block }) => (block.sourceFontFacePx = Number.NaN),
  ],
  [
    "an invalid font confidence",
    ({ block }) => (block.sourceFontSizeConfidence = Number.NaN),
  ],
  [
    "an invalid text confidence",
    ({ block }) => (block.confidence = Number.NaN),
  ],
  ["weak detection", ({ text }) => (text.score = 0.74)],
  ["no instance", ({ text }) => delete text.mask],
  ["an incomplete instance", ({ logits }) => (logits[at(42, 40)] = -1)],
  [
    "missing evidence for a whole reading",
    ({ logits }) => {
      for (let y = 167; y < 178; y++) logits.fill(-1, at(74, y), at(85, y));
    },
  ],
  ["missing main glyph", ({ logits }) => logits.fill(-1, at(0, 38), at(0, 66))],
  [
    "an adjacent sound",
    ({ segmentation }) =>
      segmentation.detections.push(
        makeFilledDetection("onomatopoeia", 1, [101, 45, 115, 102]),
      ),
  ],
  [
    "a cropped instance",
    ({ o, block, segmentation }) =>
      (o.typographySegmentation = {
        ...segmentation,
        contextualText: new Map([[block.id, single(42, 58)]]),
      }),
  ],
  [
    "a single level of transparency",
    ({ o }) => (o.bitmap[at(103, 205) * 4 + 3] = 254),
  ],
  ["a single tinted pixel", ({ o }) => (o.bitmap[at(70, 90) * 4 + 2] = 252)],
  ["a detached screen dot", ({ grey }) => grey(82, 73, 40)],
  ["a detached grey dot", ({ grey }) => grey(82, 73, 190)],
  [
    "a crossing rule",
    ({ grey }) => {
      for (let x = 25; x <= 42; x++) grey(x, 86, 16);
    },
  ],
  ["a short dark stroke", ({ grey }) => grey(41, 80, 0)],
  ["an isolated pale stroke", ({ grey }) => grey(41, 80, 245)],
  ["a distant pale stroke", ({ grey }) => grey(40, 80, 245)],
  ["a discoloured sample", ({ grey }) => grey(37, 80, 241)],
];
it.each(vetoes)("leaves the original paper path intact for %s", (_, change) => {
  const f = column();
  change(f);
  const before = Buffer.from(f.o.bitmap);
  expect(retry(f)).toBeUndefined();
  expect(f.o.bitmap.equals(before)).toBe(true);
});

it.each(["manual", "detected"])("respects a %s effect under review", (kind) => {
  const f = column();
  const region = {
    id: "effect",
    bbox: f.block.bbox,
    createdAt: f.o.page.createdAt,
    detectorConfidence: 1 as const,
  };
  f.o.page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: kind === "manual" ? [] : [region],
    regionOverrides: [],
    manualRegions: kind === "manual" ? [region] : [],
    resolvedRegions: [],
  };
  expect(retry(f)).toBeUndefined();
});

it("keeps the edge of a different owner and ignores unrelated panel geometry", () => {
  const f = column();
  f.o.sourceEraseConstraintsByBlock = { other: single(104, 70) };
  f.segmentation.detections.push(
    makeFilledDetection("panel", 3, [0, 0, width, height]),
  );
  f.grey(34, 90, 22);
  verify(f);
});

it("removes a measured antialiased edge on smooth paper", () => {
  const f = column();
  for (let n = 0; n < 4; n++) {
    f.grey(41, 78 + n, 232 + n * 4);
    f.expected[at(41, 78 + n)] = 1;
  }
  verify(f);
});

it("keeps a six-pixel cluster or continuous line out of a compressed fringe", () => {
  for (const values of [
    [245, 245, 245],
    [249, 249, 249, 249, 249, 249],
    [243, 244, 245, 243, 244, 245],
    [228],
  ]) {
    const f = column(true);
    f.grey(37, 80, 252);
    values.forEach((v, i) => f.grey(40, 75 + i, v));
    expect(retry(f)).toBeUndefined();
  }
});

it("completes only a short compression fringe and keeps the sample untouched", () => {
  const f = column(true);
  f.grey(37, 80, 252);
  for (const y of [76, 77]) {
    f.grey(40, y, 245);
    f.expected[at(40, y)] = 1;
  }
  verify(f);
});

it("rejects an undetected one-pixel dot touching a printed corner on compressed paper", () => {
  const f = column(true);
  f.grey(37, 80, 252);
  f.grey(41, 70, 0);
  expect(retry(f)).toBeUndefined();
});

it("preserves the reading when the missing instance pixels continue a printed stroke", () => {
  const f = column(true);
  f.grey(37, 80, 252);
  for (const y of [71, 72, 78]) f.logits[at(42, y)] = -1;
  verify(f);
});

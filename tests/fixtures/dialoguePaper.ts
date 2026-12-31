import { measureCrossingDialogue } from "../../src/main/inpainting/crossingDialogueInk";
import { DialoguePrintMargins } from "../../src/main/inpainting/dialoguePrintMargins";
import {
  appendPatternValidationBinding,
  createEmptyPatternMaskContext,
} from "../../src/main/inpainting/patternMaskContext";

import { ringingTile } from "./ringingTiles";
import { makeFilledDetection, makePage } from "../koharuTypographyMask.fixture";
import { pixelsToBbox } from "../../src/shared/bboxNormalization";
import type { PixelRect } from "../../src/main/inpainting/maskGeometry";
import type { PaperSelection } from "../../src/main/inpainting/qwenAutomaticDialogue";
import type { ComicPageDetection } from "../../src/main/bubbleLayout/contracts";
import { workflowRegionKey } from "../../src/shared/pageWorkflowPolicy";
import type { MangaPage } from "../../src/shared/libraryTypes";
import type { PageWorkflowReceipt } from "../../src/shared/pageWorkflowReceipt";
import { completeWorkflowReceipt } from "../../src/main/application/pageWorkflowReceipts";
import { initialDialogueRun } from "../../src/main/inpainting/qwenAutomaticDialogue";

export function received(page: MangaPage) {
  page.analysisStatus = "completed";
  for (const b of page.blocks)
    b.workflowOrigin = {
      initialFontSize: 21,
      geometryKey: workflowRegionKey(page, b),
    };
  const stages = ["detect", "ocr", "translate", "typography"] as const;
  let receipt: PageWorkflowReceipt = {
    runId: "original",
    planKey: "all",
    stages: [...stages, "erase"],
    steps: {},
    findings: [],
  };
  const read = page.blocks.map((b) => ({ ...b, translatedText: "" }));
  const chain = [
    { ...page, blocks: [] },
    { ...page, blocks: read.map((b) => ({ ...b, sourceText: "" })) },
    { ...page, blocks: read },
    page,
    page,
  ];
  for (const [i, step] of stages.entries()) {
    const result = completeWorkflowReceipt(
      receipt,
      chain[i],
      chain[i + 1],
      step,
    );
    if (!result.pageWorkflow) throw Error("Missing workflow receipt");
    receipt = result.pageWorkflow;
  }
  page.pageWorkflow = receipt;
  return initialDialogueRun(
    page,
    receipt,
    page.blocks.map((b) => b.id),
  );
}

export function plane(bounds: PixelRect, on = 1) {
  return { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(on) };
}

export function paperScene(word: PixelRect, em = 20) {
  const width = 420,
    height = 360;
  const page = { ...makePage(), width, height };
  const b = page.blocks[0];
  b.textRole = "ordinary";
  b.sourceText = "来てくれて本当にありがとう";
  b.sourceDirection = "vertical";
  b.bbox = pixelsToBbox(word, width, height);
  b.workflowOrigin = { geometryKey: "auto", initialFontSize: em };
  b.sourceFontFacePx = em;
  const layout = {
    version: 1 as const,
    origin: "detected" as const,
    direction: "vertical" as const,
    insetRatio: 0,
    regions: [],
    confidence: 1,
  };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const detections: ComicPageDetection[] = [];
  const segmentation = { imageWidth: width, imageHeight: height, detections };
  const selection: PaperSelection = {
    page,
    bitmap,
    width,
    height,
    typographySegmentation: segmentation,
    mode: "flux-region",
    conditionOnTypography: true,
    measureQwenBrush: false,
    measureIdeogramOutline: true,
    selectedDialogue: new Set([b.id]),
  };
  function paint(x: number, y: number, w: number, h: number, value: number) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const p = 4 * (j * width + i);
        bitmap.fill(value, p, p + 3);
      }
  }
  function detect(label: "bubble" | "text", r: PixelRect, full = true) {
    const d = makeFilledDetection(label, label === "bubble" ? 2 : 0, [
      r.x,
      r.y,
      r.x + r.w,
      r.y + r.h,
    ]);
    const logits = new Float32Array(width * height).fill(-10);
    if (full)
      for (let j = r.y; j < r.y + r.h; j++)
        logits.fill(10, j * width + r.x, j * width + r.x + r.w);
    d.mask = { width, height, logits };
    detections.push(d);
    return logits;
  }
  return {
    width,
    height,
    page,
    b,
    word,
    layout,
    bitmap,
    selection,
    detect,
    paint,
    segmentation,
  };
}

export function crossingPaper() {
  const s = paperScene({ x: 104, y: 89, w: 105, h: 209 }, 32);
  s.b.sourceText = "戻れ」だってっ";
  const { paint } = s;
  // Paired rotated corners. The opening one escaped OCR.
  paint(178, 69, 23, 3, 10);
  paint(198, 69, 3, 18, 10);
  paint(178, 175, 23, 3, 10);
  paint(178, 160, 3, 18, 10);
  paint(182, 90, 15, 21, 10);
  paint(105, 254, 21, 16, 10);
  // The detached final hook lies under an interrupted panel rule.
  paint(129, 276, 12, 3, 10);
  paint(138, 276, 3, 11, 10);
  paint(0, 266, 99, 2, 10);
  paint(158, 266, 160, 2, 10);
  const core = plane({ x: 101, y: 90, w: 100, h: 181 });
  for (let y = 118; y < core.bounds.h; y++)
    core.data.fill(0, y * 100 + 25, (y + 1) * 100);
  const envelope = plane({ x: 96, y: 86, w: 115, h: 191 });
  return { s, core, envelope };
}
export function ringingPaper(
  key: Parameters<typeof ringingTile>[0] = "coarse",
) {
  const width = 216,
    height = 320;
  function grey(b: Buffer, x: number, y: number, g: number) {
    const i = 4 * (width * y + x);
    b.fill(g, i, i + 3);
  }
  const page = { ...makePage(), width, height };
  const b = page.blocks[0];
  b.bbox = { x: 32000 / width, y: 100, w: 152000 / width, h: 800 };
  b.textRole = "ordinary";
  b.bubbleLayout = {
    version: 1,
    direction: "vertical",
    origin: "detected",
    regions: [],
    confidence: 1,
    insetRatio: 0,
  };
  b.workflowOrigin = {
    initialFontSize: 20,
    geometryKey: workflowRegionKey(page, b),
  };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const tile = ringingTile(key);
  for (let y = 32; y < 288; y++)
    for (let x = 32; x < 160; x++)
      grey(bitmap, x, y, tile[(y % 32) * 32 + (x % 32)]);
  // A short panel boundary enters the right edge of the dialogue.
  for (let y = 75; y < 91; y++)
    for (let x = 182; x < 196; x++) grey(bitmap, x, y, 7);
  const owner = {
    bounds: { x: 0, y: 0, w: width, h: height },
    data: new Uint8Array(width * height).fill(1),
  };
  const text = makeFilledDetection("text", 0, [32, 32, 184, 288]);
  return {
    bitmap,
    width,
    height,
    page,
    mode: "flux-region" as const,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    bubbleLayoutConstraintBlockIds: [b.id],
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [text],
    },
  };
}

export function crossing(radius = 7, count = 4) {
  const s = paperScene({ x: 150, y: 74, w: 48, h: 184 }, 42);
  const {
    b,
    page,
    word,
    width,
    height,
    bitmap,
    detect,
    paint,
    selection,
    layout,
    segmentation,
  } = s;
  const bounds = { x: 78, y: 175, w: 200, h: 145 };
  const owner = plane(bounds);
  selection.workflowDialogueRunId = received(page);
  selection.bubbleLayoutConstraintBlockIds = [b.id];
  selection.sharedInpaintGroupIdsByBlock = { [b.id]: ["joined"] };
  selection.blockIds = [b.id];
  b.bubbleLayout = {
    ...layout,
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
    sourceImageRevision: "original",
    modelId: "balloons",
  };
  detect("text", word);
  // The first strokes are printed over a midtone. The last one crosses
  // into the white balloon. A hairline and a neighbouring aside sit close.
  paint(120, 50, 100, 192, 217);
  for (let j = 0; j < count; j++) {
    const y = 84 + 44 * j;
    paint(160 - radius, y - radius, 26 + 2 * radius, 19 + 2 * radius, 255);
    paint(160, y, 26, 19, 11);
  }
  paint(146, 78, 1, 35, 28);
  detect("text", { x: 189, y: 84, w: 18, h: 24 });
  const edge = measureCrossingDialogue(
    { page, bitmap, word, owner, peers: [], reading: b.sourceText },
    segmentation,
  );
  if (!edge) throw Error("Fixture must produce registered detached print");
  selection.sourceEraseConstraintsByBlock = {
    [b.id]: { ...owner, outlinedReading: edge },
  };
  const context = createEmptyPatternMaskContext(width, height);
  context.inpaintWindowMasks.push(edge);
  context.inpaintWindowConstraints.push(edge);
  context.inpaintCompositeMasks.push(edge);
  appendPatternValidationBinding(context, b.id, edge, undefined);
  const apply = () => {
    new DialoguePrintMargins(page.blocks, true).apply(selection, context);
    return context.inpaintCompositeMasks[0];
  };
  return { ...s, edge, context, apply };
}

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

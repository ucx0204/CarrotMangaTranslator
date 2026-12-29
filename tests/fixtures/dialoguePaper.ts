import { makeFilledDetection, makePage } from "../koharuTypographyMask.fixture";
import { pixelsToBbox } from "../../src/shared/bboxNormalization";
import type { PixelRect } from "../../src/main/inpainting/maskGeometry";
import type { PaperSelection } from "../../src/main/inpainting/qwenAutomaticDialogue";
import type { ComicPageDetection } from "../../src/main/bubbleLayout/contracts";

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

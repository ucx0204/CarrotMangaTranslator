import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import type { PaperSelection } from "../src/main/inpainting/qwenAutomaticDialogue";
import type { PixelRect } from "../src/main/inpainting/maskGeometry";
import { measureWorkflowPrint } from "../src/main/inpainting/workflowPrintPaper";

export const width = 220,
  height = 260;
export const word = { x: 68, y: 64, w: 62, h: 128 };
export const dialogue = {
  version: 1 as const,
  direction: "vertical" as const,
  origin: "detected" as const,
  confidence: 0.97,
  insetRatio: 0,
  regions: [
    { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
  ],
};
export const offset = (x: number, y: number) => (x + width * y) * 4;

export function mask(bounds: PixelRect) {
  return { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(1) };
}

export function sample(rect = word) {
  const page = makePage();
  page.width = width;
  page.height = height;
  const b = page.blocks[0];
  b.bbox = pixelsToBbox(rect, width, height);
  b.textRole = "ordinary";
  b.sourceFontFacePx = 20;
  const bitmap = Buffer.alloc(4 * width * height, 255);
  const detection = makeFilledDetection("text", 0, [
    rect.x,
    rect.y,
    rect.x + rect.w,
    rect.y + rect.h,
  ]);
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [detection],
  };
  const o: PaperSelection = {
    bitmap,
    width,
    height,
    page,
    typographySegmentation: segmentation,
    mode: "flux-region",
    measureIdeogramOutline: true,
    conditionOnTypography: true,
    blockIds: [b.id],
    workflowPrintBlockIds: [b.id],
  };
  const paint = (
    x: number,
    y: number,
    w: number,
    h: number,
    value: number | number[],
  ) => {
    const channels = typeof value === "number" ? [value, value, value] : value;
    for (let v = y; v < y + h; v++)
      for (let u = x; u < x + w; u++) bitmap.set(channels, offset(u, v));
  };
  const tiles = (value = 10) => {
    for (let i = 0; i < 4; i++)
      paint(rect.x + 12, rect.y + 10 + i * 25, 11, 14, value);
  };
  const measure = () => measureWorkflowPrint(o, b, rect);
  const erase = () => {
    const result = measure();
    if (!result) throw Error("expected a measured paper patch");
    const output = Buffer.from(bitmap);
    pasteQwenPaperGradient(result, output, width);
    return output;
  };
  return {
    b,
    bitmap,
    detection,
    segmentation,
    o,
    measure,
    paint,
    tiles,
    erase,
  };
}

export function sampleRamp(stroke = 8) {
  const scene = sample({ x: 0, y: 56, w: 90, h: 80 });
  const tone = (y: number) => 30 + Math.floor(y * 0.6);
  for (let y = 0; y < height; y++) scene.paint(0, y, width, 1, tone(y));
  const logits = new Float32Array(width * height).fill(-10);
  const columns = [0, 20, 40, 68];
  for (const x of columns) {
    scene.paint(x, 60, stroke, 66, 255);
    for (let y = 60; y < 126; y++)
      logits.fill(10, y * width + x, y * width + x + stroke + 1);
  }
  scene.detection.mask = { logits, width, height };
  return { ...scene, tone, logits, columns };
}

// Typography sees both islands. The balloon layout clips the left
// edge of the hook and half the dot. A nearby screen dot is unrelated.
export function terminalSample(stop = "？") {
  const scene = sample();
  const { o, b, paint, detection } = scene;
  b.sourceDirection = "vertical";
  b.sourceText = "残った" + stop;
  b.sourceFontFacePx = 17;
  b.bubbleLayout = dialogue;
  o.workflowDialogueRunId = "initial";
  o.measureQwenBrush = false;
  o.selectedDialogue = new Set([b.id]);
  delete o.blockIds;
  const owner = mask(word);
  o.sourceEraseConstraintsByBlock = { [b.id]: owner };
  const logits = new Float32Array(width * height).fill(-10);
  detection.mask = { logits, width, height };
  function stroke(x: number, y: number, w: number, h: number) {
    paint(word.x + x, word.y + y, w, h, 5);
    for (let j = y; j < y + h; j++) {
      const start = (word.y + j) * width + word.x + x;
      logits.fill(10, start, start + w);
    }
  }
  for (const x of [14, 36])
    for (const y of [5, 30, 55, 80]) stroke(x, y, 12, 14);
  if (stop === "！") stroke(18, 103, 4, 11);
  else {
    stroke(15, 103, 10, 2);
    stroke(22, 105, 3, 3);
    stroke(19, 108, 5, 2);
    stroke(18, 110, 3, 5);
  }
  stroke(19, 116, 4, 4);
  for (let y = 103; y < 120; y++)
    owner.data.fill(0, y * word.w, y * word.w + (y < 116 ? 19 : 21));
  paint(word.x + 27, word.y + 114, 3, 3, 10);
  return { ...scene, owner, logits };
}

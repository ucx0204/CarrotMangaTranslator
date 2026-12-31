import {
  automaticQwenPaper,
  makeFilledDetection,
  makePage,
} from "./koharuTypographyMask.fixture";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import type { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { retryDialoguePaper } from "../src/main/inpainting/qwenDialoguePaperRetry";

export const width = 160,
  height = 224;
export const word = { x: 32, y: 40, w: 64, h: 144 };
export const at = (x: number, y: number) => y * width + x;
export const local = (x: number, y: number) =>
  (y - word.y) * word.w + x - word.x;
type Input = Parameters<typeof buildPatternPageMask>[0];

export function fixture(em = 20) {
  const page = { ...makePage(), width, height },
    b = page.blocks[0];
  b.bbox = { x: 200, y: 40e3 / height, w: 400, h: 144e3 / height };
  b.textRole = "ordinary";
  b.sourceText = "ABCDEF";
  b.sourceFontFacePx = em;
  b.bubbleLayout = {
    version: 1,
    direction: "vertical",
    origin: "detected",
    regions: [],
    insetRatio: 0,
    confidence: 1,
  };
  b.workflowOrigin = {
    initialFontSize: em,
    geometryKey: workflowRegionKey(page, b),
  };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const owner = { bounds: word, data: new Uint8Array(word.w * word.h).fill(1) };
  const text = makeFilledDetection("text", 0, [32, 40, 96, 184]);
  const logits = new Float32Array(width * height).fill(-10);
  text.mask = { width, height, logits };
  function mark(
    x: number,
    y: number,
    w: number,
    h: number,
    g: number,
    detected = false,
  ) {
    for (let v = y; v < y + h; v++)
      for (let u = x; u < x + w; u++) {
        const p = at(u, v);
        bitmap.fill(g, 4 * p, 4 * p + 3);
        logits[p] = detected ? 10 : -10;
      }
  }
  mark(0, 0, width, height, 253);
  // The two dark banks disagree with the clean paper on the opposite banks.
  mark(18, 26, 14, 172, 164);
  mark(32, 26, 78, 14, 164);
  mark(32, 26, 4, 172, 22);
  for (let y = 40; y < 184; y++) owner.data.fill(0, local(32, y), local(36, y));
  for (let y = 46; y < 178; y += 22) {
    mark(38, y, 11, 13, 40, true);
    mark(43, y + 5, 2, 4, 253);
    mark(49, y, 1, 13, 199);
    mark(37, y, 1, 13, 203);
    mark(51, y + 1, 1, 3, 241);
  }
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [text],
  };
  const o: Input = {
    page,
    width,
    height,
    bitmap,
    conditionOnTypography: true,
    mode: "flux-region",
    typographySegmentation: segmentation,
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    bubbleLayoutConstraintBlockIds: [b.id],
  };
  automaticQwenPaper(o);
  const retry = (changes: Partial<Input> = {}) =>
    retryDialoguePaper(
      undefined,
      { ...o, ...changes, selectedDialogue: new Set([b.id]) },
      b,
      word,
      () => undefined,
    );
  return { o, b, page, owner, text, bitmap, logits, mark, segmentation, retry };
}

export function sideMarks() {
  const f = fixture(32);
  for (const y of [55, 92, 132, 157]) {
    f.mark(80, y, 1, 6, 48, true);
    f.mark(83, y, 1, 6, 65, true);
    f.mark(81, y + 5, 2, 1, 105, true);
  }
  return f;
}

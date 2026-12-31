import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { expandRect } from "../src/main/inpainting/maskGeometry";
import { dilateBinaryMaskDisk } from "../src/main/inpainting/patternMaskMorphology";
import { dottedColumn } from "../src/main/inpainting/dottedDialoguePaper";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import {
  automaticQwenPaper,
  makeFilledDetection,
  makePage,
} from "./koharuTypographyMask.fixture";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { normalizeBboxTo1000 } from "../src/shared/geometry";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";

type DialogueOptions = Parameters<typeof buildPatternPageMask>[0];
export type Dots = {
  pitch?: number;
  angle?: number;
  shift?: [number, number];
  paper?: number;
  halo?: number;
  small?: boolean;
  horizontal?: boolean;
  tight?: boolean;
};

function lattice({
  pitch = 6.7,
  angle = Math.PI / 4,
  shift = [0.4, 1.2],
  paper = 255,
}: Dots) {
  const x = Math.cos(angle) / pitch,
    y = Math.sin(angle) / pitch;
  return (u: number, v: number) => {
    const a = (u + shift[0]) * x - (v + shift[1]) * y,
      b = (v + shift[1]) * x + (u + shift[0]) * y;
    const r = Math.hypot(a - Math.round(a), b - Math.round(b));
    return Math.round(paper - 228 * Math.exp(-0.5 * (r / 0.132) ** 2));
  };
}

export function screenedPage(dots: Dots = {}) {
  const width = 224,
    height = 224;
  const word = dots.horizontal
    ? { x: 36, y: 68, w: 152, h: 88 }
    : { x: dots.tight ? 75 : 68, y: 36, w: dots.tight ? 81 : 88, h: 152 };
  const at = (x: number, y: number) =>
    dots.horizontal ? x * width + y : y * width + x;
  const page = { ...makePage(), width, height },
    b = page.blocks[0];
  b.textRole = "ordinary";
  b.sourceText = "ABCDEFGHIJ";
  b.bbox = normalizeBboxTo1000(word, page, "pixels");
  b.fontSizePx = 36;
  b.bubbleLayout = {
    version: 1,
    direction: "vertical",
    origin: "detected",
    regions: [],
    insetRatio: 0,
    confidence: 1,
  };
  b.workflowOrigin = {
    initialFontSize: 36,
    geometryKey: workflowRegionKey(page, b),
  };
  const text = makeFilledDetection("text", 0, [
    word.x,
    word.y,
    word.x + word.w,
    word.y + word.h,
  ]);
  const bubble = makeFilledDetection("bubble", 2, [8, 8, 216, 216]);
  const n = width * height,
    logits = new Float32Array(n).fill(-10);
  text.mask = { width, height, logits };
  const type = new Uint8Array(n);
  const put = (
    x: number,
    y: number,
    w: number,
    h: number,
    k: number,
    detected = true,
  ) => {
    for (let i = x; i < x + w; i++)
      for (let j = y; j < y + h; j++) {
        const p = at(i, j);
        type[p] = k;
        if (detected) logits[p] = 10;
      }
  };
  for (const x of [78, 113])
    for (let y = 46; y < 178; y += 28) {
      put(x, y, 4, 20, 1);
      put(x + 15, y, 4, 20, 1);
      put(x + 4, y + 8, 11, 4, 1);
    }
  if (dots.small)
    for (let y = 46; y < 113; y += 11) {
      put(137, y, 2, 6, 2);
      put(139, y + 4, 2, 2, 2);
    }
  const distance = distanceToMask(
    type.map((x) => Number(x !== 0)),
    width,
    height,
  );
  const shade = lattice(dots);
  const bitmap = Buffer.alloc(n * 4, 255),
    clean = new Uint8Array(n);
  const paint = (p: number, v: number) => bitmap.fill(v, 4 * p, 4 * p + 3);
  for (let i = 0; i < n; i++) {
    clean[i] = shade(i % width, Math.floor(i / width));
    let v = clean[i];
    if (distance[i] <= (dots.halo ?? 3)) v = 255;
    if (type[i]) v = type[i] === 1 ? 4 : 60;
    paint(i, v);
  }
  const owner = {
    bounds: { x: 0, y: 0, w: width, h: height },
    data: new Uint8Array(n).fill(1),
  };
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [text, bubble],
  };
  const o: DialogueOptions = {
    width,
    height,
    page,
    bitmap,
    mode: "flux-region",
    conditionOnTypography: true,
    typographySegmentation: segmentation,
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    bubbleLayoutConstraintBlockIds: [b.id],
  };
  automaticQwenPaper(o);
  const base = buildPatternPageMask({ ...o, blockIds: [b.id] });
  const plan: FluxPlan = {
    speechBubble: base.inpaintSpeechBubbleWindows[0],
    usesTypographySegmentation: base.usesKoharuTypographyComposite,
    modelMask: base.inpaintWindowMasks[0],
    compositeMask: base.inpaintCompositeMasks[0],
    constraint: base.inpaintWindowConstraints[0],
    featherPx: base.inpaintCompositeFeatherPx[0],
  };
  return {
    o,
    b,
    base,
    page,
    plan,
    owner,
    clean,
    text,
    bubble,
    segmentation,
    bitmap,
    at,
    paint,
    logits,
    type,
    word,
  };
}
export function dottedPaperColumn(pitch = 9.7, angle = Math.PI / 4, pad = 14) {
  const s = paperScene({ x: 144, y: 70, w: 49, h: 219 }, 32);
  const { b, word, selection, page, width, height, detect, paint, bitmap } = s;
  const bounds = expandRect(word, width, height, pad);
  const owner = plane(expandRect(word, width, height, 36));
  selection.workflowDialogueRunId = received(page);
  selection.blockIds = [b.id];
  selection.bubbleLayoutConstraintBlockIds = [b.id];
  selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
  b.bubbleLayout = {
    ...s.layout,
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
    sourceImageRevision: "original",
    modelId: "balloons",
  };
  b.renderBbox = pixelsToBbox(owner.bounds, width, height);
  b.renderBboxSpace = "normalized_1000";
  const bubble = detect("bubble", owner.bounds),
    text = detect("text", word, false);
  const at = (x: number, y: number) => y * width + x;
  const data = plane(bounds, 0).data;
  const shade = lattice({ pitch, angle });
  const left = word.x - bounds.x,
    top = word.y - bounds.y;
  for (let i = 0; i < data.length; i++) {
    const x = i % bounds.w,
      y = Math.floor(i / bounds.w);
    paint(
      x + bounds.x,
      y + bounds.y,
      1,
      1,
      255 - Math.round(246 * ((255 - shade(x, y)) / 228) ** 1.7),
    );
    const dx = x - left,
      dy = y - top - 7,
      n = Math.floor(dy / 37),
      t = dy % 37;
    if (dx < 9 || dx > 39 || n < 0 || n > 5 || t >= 26) continue;
    if (
      n >= 4 ? dx >= 21 && dx <= 26 : t < 5 || t >= 21 || (dx >= 21 && dx <= 26)
    ) {
      data[i] = 1;
      text[at(x + bounds.x, y + bounds.y)] = 10;
    }
  }
  const paper = Buffer.from(bitmap);
  const keyline = dilateBinaryMaskDisk(data, bounds.w, bounds.h, 3);
  for (let i = 0; i < data.length; i++)
    if (keyline[i])
      paint(
        bounds.x + (i % bounds.w),
        bounds.y + Math.floor(i / bounds.w),
        1,
        1,
        data[i] ? 5 : 255,
      );
  const patch = {
    bounds,
    data: keyline,
    pixels: new Uint8Array(data.length * 3).fill(255),
  };
  const run = () => dottedColumn(selection, b, word, patch);
  return { ...s, bubble, text, bounds, at, owner, paper, patch, run, data };
}

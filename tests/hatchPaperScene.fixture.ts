import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { expandRect } from "../src/main/inpainting/maskGeometry";
import { resolveKoharuTypographyCoreDilationPx } from "../src/main/inpainting/koharuTypographyMask";
import { dilateBinaryMaskDisk } from "../src/main/inpainting/patternMaskMorphology";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { measureScreenedDialogue } from "../src/main/inpainting/screenedDialoguePaper";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";

function printedInk(x: number, y: number) {
  if (x < 29 || x >= 55 || y < 30 || y >= 185) return false;
  const stem = (y - 30) % 43;
  return (
    stem < 6 || (stem < 25 && x >= 39 && x < 46) || (stem >= 22 && stem <= 28)
  );
}
export function stipple(slope = 0.9, flip = false, frequency = 7) {
  const s = paperScene({ x: 144, y: 70, w: 56, h: 188 }, 32);
  const { b, word, selection, page, width, height, detect, paint, bitmap } = s;
  const bounds = expandRect(word, width, height, 14);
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
  for (let i = 0; i < data.length; i++) {
    const x = i % bounds.w,
      y = Math.floor(i / bounds.w);
    const v = y - bounds.h / 2 + slope * (x - bounds.w / 2);
    const wave = Math.cos((2 * Math.PI * v) / frequency);
    const fade = Math.min(1, Math.max(0, 0.5 + v / 138));
    const level = 255 - 246 * fade + 58 * wave * Math.sin(Math.PI * fade);
    paint(
      x + bounds.x,
      y + bounds.y,
      1,
      1,
      Math.round(flip ? 255 - level : level),
    );
    // Four deliberately angular letters with a close white outline.
    if (printedInk(x, y)) {
      data[i] = 1;
      text[at(x + bounds.x, y + bounds.y)] = 10;
    }
  }
  const paper = Buffer.from(bitmap);
  const radius = resolveKoharuTypographyCoreDilationPx(b, page);
  const keyline = dilateBinaryMaskDisk(data, bounds.w, bounds.h, 4);
  for (let i = 0; i < data.length; i++)
    if (keyline[i])
      paint(
        bounds.x + (i % bounds.w),
        bounds.y + Math.floor(i / bounds.w),
        1,
        1,
        data[i] ? 5 : 255,
      );
  const plan: FluxPlan = {
    modelMask: { bounds, data },
    compositeMask: {
      bounds,
      data: dilateBinaryMaskDisk(data, bounds.w, bounds.h, radius),
    },
    constraint: plane(bounds),
    featherPx: 0,
    usesTypographySegmentation: true,
    speechBubble: true,
  };
  const run = () => measureScreenedDialogue(selection, b, plan);
  return { ...s, bubble, text, bounds, at, owner, plan, paper, run };
}

export function printedPanel(mirror: boolean, rule = true) {
  const width = 176,
    height = 192;
  const original = Buffer.alloc(width * height * 4, 255);
  const stencil = new Uint8Array(width * height),
    paper = stencil.slice();
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + (mirror ? width - 1 - x : x);
      const wave = ((x + y) * Math.PI) / 5;
      const level = Math.round(
        220 + 24 * Math.cos(wave) + 7 * Math.sin(1.5 * wave),
      );
      const row = [23, 79, 138].find((top) => y >= top - 3 && y < top + 29);
      const left = row === 79 ? 32 : 39;
      const selected = row !== undefined && x >= left - 3 && x <= 66;
      const ink =
        row !== undefined && y >= row && y < row + 26 && x >= left && x <= 63;
      const panel = rule && x >= 28 && x <= 30;
      paper[i] = panel ? 5 : level;
      original.fill(
        panel || ink ? 5 : selected ? 254 : level,
        4 * i,
        4 * i + 3,
      );
      stencil[i] = selected ? 255 : 0;
    }
  return { original, stencil, width, height, paper };
}

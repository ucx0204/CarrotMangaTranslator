import { expect, it } from "vitest";
import { plane, paperScene } from "./fixtures/dialoguePaper";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { DialoguePrintMargins } from "../src/main/inpainting/dialoguePrintMargins";
import { readWindowMaskPixel as at } from "../src/main/inpainting/koharuTypographyMask";
import type { InpaintingWindowMask as Mask } from "../src/main/inpainting/inpaintingEngine";
import type { PixelRect } from "../src/main/inpainting/maskGeometry";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { selectedInkPlan } from "../src/main/inpainting/qwenSelectedPlan";

function compose(
  s: ReturnType<typeof paperScene>,
  model: Mask,
  composite: Mask,
  limit: Mask,
  grouped = false,
) {
  const { page, b, width, height, selection: o } = s;
  const pageMask = createEmptyPatternMaskContext(width, height);
  const margins = new DialoguePrintMargins(page.blocks, true);
  const plan = {
    ...selectedInkPlan(model),
    compositeMask: composite,
    constraint: limit,
    usesTypographySegmentation: true,
  };
  pageMask.inpaintWindowMasks = [grouped ? { ...model } : model];
  pageMask.inpaintCompositeMasks = [composite];
  pageMask.inpaintWindowConstraints = [limit];
  pageMask.inpaintCompositeFeatherPx = [13];
  margins.remember({ ...o, selectedDialogue: margins.selected }, b, plan);
  margins.apply(o, pageMask);
  const allowed = pageMask.inpaintWindowConstraints[0];
  if (!allowed) throw Error("Expected a constrained reading");
  expect(pageMask.inpaintWindowMasks[0].data).toBe(model.data);
  return {
    paste: pageMask.inpaintCompositeMasks[0],
    allowed,
    feather: pageMask.inpaintCompositeFeatherPx[0],
  };
}

function rules(s: ReturnType<typeof paperScene>, r: PixelRect) {
  s.paint(r.x, r.y, r.w, 1, 10);
  s.paint(r.x, r.y, 1, r.h, 10);
  s.paint(r.x + r.w - 1, r.y, 1, r.h, 10);
  s.paint(r.x, r.y + r.h - 1, r.w, 1, 10);
}
it("preserves a double caption frame even when grouping replaces an adjacent text's paste envelope", () => {
  const s = paperScene({ x: 224, y: 109, w: 83, h: 133 });
  const frame = { x: 67, y: 49, w: 153, h: 153 };
  const owner = plane({ x: 75, y: 57, w: 137, h: 137 });
  const peer = {
    ...s.b,
    id: "caption",
    bbox: pixelsToBbox(owner.bounds, s.width, s.height),
    bubbleLayout: s.layout,
  };
  s.page.blocks.push(peer);
  s.selection.sourceEraseConstraintsByBlock = { caption: owner };
  const model = plane({ x: 225, y: 108, w: 79, h: 129 });
  const envelope = plane({ x: 199, y: 82, w: 131, h: 181 });
  const run = () => compose(s, model, envelope, envelope);
  rules(s, frame);
  expect(run().paste).toBe(envelope);
  rules(s, { x: 74, y: 56, w: 139, h: 139 });
  const { allowed, paste } = run();
  expect(allowed).toBe(paste);
  expect(at(paste, 212, 167)).toBe(0);
  expect(at(paste, 219, 201)).toBe(0);
  expect(at(paste, 224, 201)).toBe(1);
  expect(at(paste, 211, 212)).toBe(1);
  expect(at(envelope, 219, 201)).toBe(1);
  const overlapping = plane({ x: 198, y: 120, w: 120, h: 80 });
  expect(compose(s, overlapping, envelope, envelope).paste).toBe(envelope);
});

function crossingType() {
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
  const run = (grouped = false) => compose(s, core, core, envelope, grouped);
  return { ...s, run, core };
}
it("includes the opening corner, final hook and interrupted rule with one-to-one source registration", () => {
  const { run, core } = crossingType();
  const { paste, allowed } = run();
  for (const [x, y] of [
    [178, 70],
    [139, 285],
    [151, 267],
  ]) {
    expect(at(core, x, y)).toBe(0);
    expect(at(paste, x, y)).toBe(1);
    expect(at(allowed, x, y)).toBe(1);
  }
  expect(at(paste, 184, 54)).toBe(0);
  expect(run(true).paste).toBe(core);
});
it("leaves arbitrary punctuation, a manually owned area and neighboring strokes alone", () => {
  const { b, run, page, core, selection } = crossingType();
  const text = b.sourceText;
  b.sourceText = "今日はよく晴れた";
  expect(run().paste).toBe(core);
  b.sourceText = text;
  page.blocks.push({ ...b, id: "peer" });
  expect(run().paste).toBe(core);
  page.blocks.pop();
  selection.sourceEraseConstraintsByBlock = { [b.id]: core };
  expect(run().paste).toBe(core);
});

function illuminatedTitle() {
  const s = paperScene({ x: 95, y: 115, w: 225, h: 87 }, 46);
  s.b.sourceDirection = "horizontal";
  const { word: r, bitmap, width, height } = s;
  const frame = plane(r);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x),
        d = Math.max(0, r.y - y - 4);
      const v = Math.max(20, 255 - d * 11);
      bitmap.fill(v, i, i + 3);
      if (at(frame, x, y) && x % 15 < 4) bitmap.set([29, 50, 200], i);
      if (y > r.y + r.h + 5 && y < r.y + r.h + 21) bitmap.set([24, 23, 99], i);
    }
  return { ...s, frame, run: () => compose(s, frame, frame, frame) };
}
it("extends a measured white glow over printed colour but stops before a different banner", () => {
  const { run, frame, paint } = illuminatedTitle();
  const { paste, allowed, feather } = run();
  expect(at(paste, 156, 95)).toBe(1);
  expect(at(allowed, 156, 209)).toBe(0);
  expect(paste).toBe(allowed);
  expect(feather).toBe(0);
  paint(0, 0, 420, 115, 245);
  expect(run().paste).toBe(frame);
});

it("stops before larger coloured type beyond a neutral column, but keeps its final glyph", () => {
  const s = paperScene({ x: 130, y: 42, w: 37, h: 170 }, 31);
  const model = plane(s.word);
  const outer = plane({ x: 110, y: 20, w: 77, h: 216 });
  const run = () => compose(s, model, outer, outer);
  const colour = (top: number, height: number) => {
    for (let y = top; y < top + height; y++)
      for (let x = 118; x < 183; x++) {
        const p = 4 * (y * s.width + x);
        s.bitmap.fill(48, p, p + 2);
        s.bitmap[p + 2] = 182;
      }
  };
  colour(215, 5);
  expect(run().paste).toBe(outer);
  colour(220, 48);
  const { paste, allowed } = run();
  expect(paste).toBe(allowed);
  expect(at(paste, 130, 211)).toBe(1);
  expect(at(paste, 153, 221)).toBe(0);
  expect(at(outer, 153, 221)).toBe(1);
  expect(compose(s, model, outer, outer, true).paste).toBe(outer);
  s.selection.blockId = s.b.id;
  expect(run().paste).toBe(outer);
  s.selection.blockId = undefined;
  colour(206, 6);
  expect(run().paste).toBe(outer);
});

it("requires independently repeated neighbouring ink and excludes the next small baseline", () => {
  const s = paperScene({ x: 65, y: 95, w: 212, h: 84 }, 24);
  s.b.sourceDirection = "horizontal";
  const model = plane({ x: 70, y: 99, w: 167, h: 80 });
  const expanded = plane({ x: 55, y: 84, w: 197, h: 110 });
  const run = () => compose(s, model, expanded, expanded);
  for (let x = 80; x <= 165; x += 10) s.paint(x, 188, 4, 6, 36);
  const stamp = (x: number) => {
    s.paint(x, 104, 4, 18, 0);
    s.paint(x + 10, 105, 8, 16, 0);
    s.paint(x + 28, 103, 9, 21, 0);
  };
  stamp(211);
  expect(run().paste).toBe(expanded);
  stamp(257);
  const { allowed, paste } = run();
  expect(at(paste, 286, 106)).toBe(1);
  expect(at(allowed, 286, 106)).toBe(1);
  expect(at(allowed, 82, 188)).toBe(0);
  expect(at(expanded, 82, 188)).toBe(1);
});

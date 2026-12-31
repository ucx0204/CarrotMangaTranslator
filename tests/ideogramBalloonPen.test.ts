import { expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import {
  createEmptyPatternMaskContext,
  finalizeMeasuredPaper,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import type { SoundEdit } from "../src/main/inpainting/ideogramSoundScope";
import { restoreBalloonPen } from "../src/main/inpainting/ideogramBalloonPen";
import {
  bboxToPixelRect,
  rectsTouchOrOverlap,
} from "../src/main/inpainting/maskGeometry";
import { pixelsToBbox } from "../src/shared/bboxNormalization";

const width = 316,
  height = 292;
const radius = 86,
  frame = { x: 91, y: 38, w: 142, h: 105 };
const at = (x: number, y: number) => y * width + x;
const radial = (i: number) =>
  Math.hypot((i % width) - 162, Math.floor(i / width) - 177);
const stroke = (d: number, pen: number) =>
  Math.round(
    255 * Math.min(1, Math.max(0, Math.abs(d - radius) - 0.5 * pen + 0.5)),
  );
function paint(b: Buffer, i: number, v: number) {
  b.fill(v, 4 * i, 4 * i + 3);
}

// Three printed strokes run into a separate balloon in the same frame.
// The source contains the ink junctions. The plate omits only the SFX.
function sample(pen = 2.6) {
  const source = Buffer.alloc(width * height * 4, 255),
    result = Buffer.from(source),
    plate = Buffer.from(source);
  const logits = new Float32Array(width * height);
  const c = createEmptyPatternMaskContext(width, height);
  for (let i = 0; i < logits.length; i++) {
    const x = i % width,
      y = Math.floor(i / width),
      d = radial(i);
    logits[i] = radius - d;
    const caption = x >= 153 && x < 169 && y >= 171 && y < 203 && y % 12 < 8;
    const text =
      d >= radius &&
      y > 48 &&
      y <= 114 &&
      x >= 113 &&
      x <= 203 &&
      (x - 113) % 38 < 10;
    const selected =
      x >= frame.x &&
      x < frame.x + frame.w &&
      y >= frame.y &&
      y < frame.y + frame.h;
    const tone = caption ? 0 : stroke(d, pen);
    paint(plate, i, tone);
    paint(source, i, text ? 0 : tone);
    if (selected) c.pageMask[i] = 1;
    else paint(result, i, source[i * 4 + 1]);
  }
  const page = { ...makePage(), width, height },
    b = page.blocks[0];
  b.textRole = "sound";
  b.bbox = pixelsToBbox(frame, width, height);
  b.sourceText = "ドドド";
  const bubble = makeFilledDetection("bubble", 2, [74, 89, 250, 265]);
  bubble.mask = { width, height, logits };
  const text = makeFilledDetection("text", 0, [151, 168, 174, 207]);
  const effect = makeFilledDetection("onomatopoeia", 1, [110, 47, 209, 116]);
  const seg = {
    imageWidth: width,
    imageHeight: height,
    detections: [text, bubble, effect],
  };
  const edit: SoundEdit = {
    page,
    runner: { illustratedTitleOptions },
    working: { width, height, assetPath: page.imagePath, bitmap: source },
    options: {
      inpaintingEngine: { model: "ideogram-4.6-q4" },
      blockIds: [b.id],
      typographySegmentation: seg,
    },
  };
  const mask = () => ({
    bounds: frame,
    data: new Uint8Array(frame.w * frame.h).fill(1),
  });
  const core = mask(),
    owner = mask(),
    hard = mask();
  c.inpaintWindowConstraints.push(hard);
  c.inpaintWindowMasks.push(core);
  c.inpaintCompositeMasks.push(owner);
  c.inpaintWindows.push(frame);
  c.inpaintSpeechBubbleWindows.push(false);
  c.inpaintCompositeFeatherPx.push(0);
  c.validationWindowMasks.push(core);
  c.validationBlockIds.push(b.id);
  c.inpaintWindowGroupIds.push(["qwen-printed-art"]);
  const run = () =>
    restoreBalloonPen(edit, result, c, {
      bboxToPixelRect,
      rectsTouchOrOverlap,
    });
  return {
    edit,
    page,
    seg,
    b,
    c,
    owner,
    hard,
    source,
    plate,
    result,
    bubble,
    text,
    effect,
    run,
  };
}
type Example = ReturnType<typeof sample>;

it.each([1.8, 2.2, 2.8, 3.5, 4.6])(
  "retains the visible %fpx pen, including antialiasing, at a masked SFX junction",
  (pen) => {
    const { source, c, edit, result, plate } = sample(pen);
    const raw = Buffer.from(source),
      prior = Buffer.from(result),
      active = c.pageMask.slice();
    pasteMeasuredPaper(c, result, width, edit);
    expect(source.equals(raw)).toBe(true);
    let missing = 0,
      outer = 0,
      ok = 0;
    for (let i = 0; i < active.length; i++) {
      const p = 4 * i;
      if (!active[i] && result[p] !== prior[p])
        throw Error("changed a pixel outside the composite");
      if (result[p] < source[p]) throw Error("added ink");
      if (!c.pageMask[i] && source[p] !== result[p])
        throw Error("changed an unrecorded pixel");
      if (!active[i]) continue;
      if (result[p] < 130 && plate[p] > 226) outer++;
      if (plate[p] < 110) {
        if (result[p] >= 175) missing++;
        else ok++;
      }
    }
    expect(ok).toBeGreaterThan(145);
    expect(missing).toBeLessThan(ok * 0.12);
    expect(outer).toBeLessThan(16);
    expect(result[4 * at(155, 73)]).toBe(255);
    const once = Buffer.from(result),
      mask = c.pageMask.slice();
    pasteMeasuredPaper(c, result, width, edit);
    expect(result.equals(once)).toBe(true);
    expect(c.pageMask).toEqual(mask);
  },
);

it.each(["hard", "composite", "changed", "protected"] as const)(
  "keeps a hole in the %s mask",
  (kind) => {
    const { result, edit, c, hard, owner, run } = sample(),
      i = at(162, 91),
      j = (91 - frame.y) * frame.w + 162 - frame.x;
    if (kind === "hard") hard.data[j] = 0;
    if (kind === "composite") owner.data[j] = 0;
    if (kind === "changed") c.pageMask[i] = 0;
    if (kind === "protected") {
      edit.options.protectedMask = new Uint8Array(width * height);
      edit.options.protectedMask[i] = 1;
    }
    run();
    expect(result[4 * i]).toBe(255);
    expect(result[4 * (i + 1)]).toBeLessThan(130);
  },
);

function surface(s: Example, kind: string) {
  const { bubble, source, result, seg } = s;
  if (kind === "weak") bubble.score = 0.45;
  if (kind === "missing") bubble.mask = undefined;
  if (kind === "false") bubble.mask?.logits.fill(-1);
  if (kind === "unrelated") s.text.box = [0, 0, 30, 25];
  if (kind === "block") s.text.score = 0.2;
  if (kind === "color") source[4 * at(162, 91)] = 230;
  if (kind === "tint") result[4 * at(162, 91)] = 0;
  if (kind === "small") bubble.box = [151, 172, 170, 204];
  if (kind === "far") bubble.box = [4, 215, 301, 274];
  if (kind === "mismatch") seg.imageWidth++;
  alterLine(s, kind);
}
function alterLine(s: Example, kind: string) {
  const { source, result, c } = s;
  if (kind === "shifted")
    for (let i = 0; i < width * height; i++)
      if (c.pageMask[i] && Math.abs(radial(i) - radius + 4) < 1)
        paint(result, i, 0);
  if (kind === "speckled")
    for (let i = 0; i < width * height; i++)
      if (radial(i) < 80 && i % 2) paint(source, i, 18);
  if (kind === "incomplete")
    for (let i = 0; i < width * height; i++)
      if (c.pageMask[i] && i % width < 170) paint(result, i, s.plate[4 * i]);
}
it.each([
  "weak",
  "missing",
  "false",
  "unrelated",
  "block",
  "color",
  "tint",
  "small",
  "far",
  "shifted",
  "speckled",
  "incomplete",
  "mismatch",
])("does not infer a balloon edge from %s evidence", (kind) => {
  const s = sample();
  surface(s, kind);
  const before = Buffer.from(s.result),
    prior = s.c.pageMask.slice();
  s.run();
  expect(s.result.equals(before)).toBe(true);
  expect(s.c.pageMask).toEqual(prior);
});

it.each([
  "prior",
  "mask",
  "provenance",
  "workflow",
  "ordinary",
  "manual",
  "rotated",
  "speaker",
  "soft",
  "unbounded",
  "inactive",
  "stale",
  "overlap",
  "context",
])("leaves %s edits alone", (kind) => {
  const { c, b, edit, result, page, run, owner, seg } = sample();
  if (kind === "prior") page.inpaintedImagePath = "old.png";
  if (kind === "mask") page.inpaintMaskPath = "mask.png";
  if (kind === "provenance") page.maskProvenance = "retouch-updated";
  if (kind === "workflow") edit.options.workflowDialogueRunId = "auto";
  if (kind === "ordinary") b.textRole = "ordinary";
  if (kind === "manual") b.inpaintExcluded = true;
  if (kind === "rotated") b.rotationDeg = 25;
  if (kind === "speaker") c.inpaintSpeechBubbleWindows[0] = true;
  if (kind === "soft") c.inpaintCompositeFeatherPx[0] = 2;
  if (kind === "unbounded") c.inpaintWindowConstraints[0] = null;
  if (kind === "inactive") c.validationBlockIds = [];
  if (kind === "stale") edit.working.assetPath = "prior.png";
  if (kind === "overlap") {
    c.inpaintCompositeMasks.push(owner);
    c.validationBlockIds.push("unrelated");
  }
  if (kind === "context")
    edit.options.typographySegmentation = {
      ...seg,
      contextualText: new Map([[b.id, owner]]),
    };
  const before = Buffer.from(result);
  run();
  expect(result.equals(before)).toBe(true);
});

it.each(["ordinary", "sound"] as const)(
  "commits a measured %s patch with a local text detection and no model windows",
  async (role) => {
    const { edit, b, seg, source } = sample();
    b.textRole = role;
    const c = createEmptyPatternMaskContext(width, height);
    const patch = {
      bounds: { x: 113, y: 54, w: 5, h: 3 },
      data: new Uint8Array(15).fill(1),
      pixels: new Uint8Array([251, 252, 253]),
    };
    edit.options.typographySegmentation = {
      ...seg,
      contextualText: new Map([[b.id, patch]]),
    };
    c.measuredPaper = [{ blockId: b.id, patch }];
    finalizeMeasuredPaper(c, width);
    expect(c.validationBlockIds).toEqual([b.id]);
    expect(c.inpaintCompositeMasks).toHaveLength(0);
    const result = Buffer.from(source);
    const expected = Buffer.from(source);
    for (let y = 54; y < 57; y++)
      for (let x = 113; x < 118; x++) expected.set(patch.pixels, at(x, y) * 4);
    await pasteMeasuredPaper(c, result, width, edit);
    expect(result.equals(expected)).toBe(true);
    expect(c.pageMask.reduce((n, x) => n + Number(!!x), 0)).toBe(15);
  },
);

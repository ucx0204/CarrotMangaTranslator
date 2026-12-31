import type { MeasuredPaperPatch } from "./inpaintingEngine";
import type { TranslationBlock } from "../../shared/textTypes";
import { tryWorkflowPrefix } from "../runtimeSupport/nativeWorkflowPrint";
import { contourArc, contourEnds, rasterContour } from "./dialogueContourTrace";
import { mergeMaskIntoPage, type PixelRect } from "./maskGeometry";
import { dilateBinaryMaskDisk as grow } from "./patternMaskMorphology";

import { maskComponents, visitMaskComponents } from "./rasterMasks";
import { interpolatePaper, type PrintField } from "./workflowPrintDetail";
import { tiltedPause } from "./workflowSideInk";

type Counter = {
  box: PixelRect;
  center: number;
  indices: number[];
  selected: number;
  top: number;
};

function counter(
  f: PrintField,
  box: PixelRect,
  runs: readonly number[],
  paper: MeasuredPaperPatch,
) {
  const indices: number[] = [];
  let selected = 0,
    light = 0;
  for (let j = 0; j < runs.length; j += 2) {
    for (let i = runs[j]; i < runs[j + 1]; i++) {
      indices.push(i);
      selected += Number(f.mark[i] && paper.data[i]);
      light += Number(f.o.bitmap[f.at(i)] > 211);
    }
  }
  if (light < 0.25 * indices.length) return;
  const top = box.y + f.bounds.y - f.word.y;
  return { box, center: box.x + box.w / 2, indices, selected, top };
}

function counters(f: PrintField, paper: MeasuredPaperPatch) {
  const {
    bounds: { w, h, x },
    word,
    em,
  } = f;
  const holes = f.mark.map((_, i) => Number(f.o.bitmap[f.at(i)] > 125));
  const parts: Counter[] = [];
  visitMaskComponents(holes, w, h, 2, (runs, area, box) => {
    if (
      area < em * em * 0.045 ||
      area > em * em * 0.45 ||
      box.w < 0.2 * em ||
      box.w > em
    )
      return;
    if (
      box.x + x < word.x ||
      box.x + x + box.w > word.x + word.w ||
      !box.y ||
      box.y + box.h >= h ||
      box.h > em * 1.9
    )
      return;
    const part = counter(f, box, runs, paper);
    if (part) parts.push(part);
  });
  return parts.sort((a, b) => a.top - b.top);
}

function leadingStrokes(parts: Counter[], em: number) {
  // Two hollow strokes above the reading must line up with two independently
  // detected outlined glyphs. Isolated dots, eyes and panel rules don't qualify.
  const selected = parts.filter(
    (c) => c.selected > 0.85 * c.indices.length && c.box.h >= 0.5 * em,
  );
  for (const first of selected) {
    if (first.top < 0 || first.top > 0.55 * em) continue;
    const aligned = (p: Counter) =>
      Math.abs(p.center - first.center) < 0.23 * em;
    const next = selected.find(
      (c) => aligned(c) && c.top > first.top + first.box.h,
    );
    if (!next || next.top - first.top - first.box.h > 0.68 * em) continue;
    const above = parts.filter((p) => aligned(p) && p.top < 0 && !p.selected);
    if (above.length !== 2) continue;
    const [top, bottom] = above;
    const gap = first.top - bottom.top - bottom.box.h;
    if (
      gap > 0 &&
      gap < em * 0.65 &&
      bottom.top - top.top - top.box.h < 0.5 * em
    )
      return above;
  }
}

function outlinedColumn(
  f: PrintField,
  b: TranslationBlock,
  paper: MeasuredPaperPatch,
) {
  return (
    b.bubbleLayout?.origin === "detected" &&
    !f.o.sharedInpaintGroupIdsByBlock?.[b.id]?.length &&
    f.word.h > f.word.w &&
    f.em >= 14 &&
    f.em <= 64 &&
    paper.pixels.length === 3 &&
    paper.pixels[0] === 255
  );
}

// A dark border on one side of a missing outline can bleed across the
// whole gap. Refine the smooth estimate against similar nearby edge tones.
function sharpenBoundary(
  f: PrintField,
  mask: Uint8Array,
  paper: Uint8Array,
  pixels: Uint8Array,
) {
  const { w, h } = f.bounds;
  const border = grow(mask, w, h, 1);
  const points: number[] = [];
  for (let i = 0; i < mask.length; i++)
    if (border[i] && !mask[i]) points.push(i);
  if (!points.length || points.length > 512) return;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % w,
      y = Math.floor(i / w);
    let tone = pixels[i * 3];
    for (let pass = 0; pass < 2; pass++) {
      let sum = 0,
        total = 0;
      for (const j of points) {
        const v = paper[j] ? 255 : f.o.bitmap[f.at(j)];
        const d = 4 + (x - (j % w)) ** 2 + (y - Math.floor(j / w)) ** 2;
        const weight = 1 / (d * d * (1 + ((v - tone) / 40) ** 2));
        total += weight;
        sum += weight * v;
      }
      tone = sum / total;
    }
    pixels.fill(Math.round(tone), 3 * i, 3 * i + 3);
  }
}

function prefixHoles(
  f: PrintField,
  paper: MeasuredPaperPatch,
  registeredGray?: Uint8Array,
) {
  // Only a registered workflow surface has a gray plane guaranteed to
  // represent the same samples as the field's custom accessor.
  if (registeredGray) {
    const result = tryWorkflowPrefix(f, registeredGray, paper.data);
    if (result !== undefined) return result;
  }
  const above = leadingStrokes(counters(f, paper), f.em);
  if (!above) return;
  const holes = new Uint8Array(f.mark.length);
  for (const part of above) for (const i of part.indices) holes[i] = 1;
  return holes;
}

/** Recover a dropped first outlined character over the top of a detected
 * balloon. This is restricted to measured white dialogue, before peer clipping. */
export function completeOutlineColumn(
  f: PrintField,
  b: TranslationBlock,
  ink: Uint8Array,
  paper: MeasuredPaperPatch,
  registeredGray?: Uint8Array,
) {
  if (!outlinedColumn(f, b, paper)) return;
  const holes = prefixHoles(f, paper, registeredGray);
  if (!holes) {
    if (
      f.o.sourceEraseConstraintsByBlock?.[b.id] &&
      /\.{2}|⋯|‥/u.test(b.sourceText.normalize("NFKC"))
    )
      restoreOutlinedPause(f, ink, paper);
    return;
  }
  const extra = grow(holes, f.bounds.w, f.bounds.h, Math.ceil(0.2 * f.em));
  const pixels = interpolatePaper(f, extra, true);
  if (!pixels) return;
  sharpenBoundary(f, extra, paper.data, pixels);
  for (let i = 0; i < ink.length; i++) {
    if (extra[i]) paper.data[i] = ink[i] = 1;
    else if (paper.data[i]) pixels.fill(255, i * 3, i * 3 + 3);
  }
  paper.pixels = pixels;
}

type Hollow = ReturnType<typeof maskComponents>[number];

// The pale centres of outlined dots can be squashed by scan resolution.
// Check spacing using their original centres and equivalent ink sizes.
function pauseCores(parts: Hollow[], cap: PixelRect, em: number) {
  const end = cap.y + cap.h;
  const dots = parts
    .filter(
      ({ rect: r, area }) =>
        r.y >= end &&
        r.y < end + em * 1.15 &&
        r.x >= cap.x - em * 0.4 &&
        r.x <= cap.x + cap.w + em * 0.4 &&
        Math.max(r.w, r.h) <= em * 0.33 &&
        Math.max(r.w, r.h) <= 2 * Math.min(r.w, r.h) &&
        area >= r.w * r.h * 0.56,
    )
    .sort((a, b) => a.rect.y - b.rect.y);
  if (dots.length !== 3 || dots[0].rect.y - end > em * 0.42) return;
  const round = dots.map((p) => {
    const { x, y, w, h } = p.rect,
      d = Math.round(Math.sqrt(p.area));
    return {
      ...p,
      rect: { x: x + (w - d) / 2, y: y + (h - d) / 2, w: d, h: d },
    };
  });
  if (tiltedPause(round)) return dots;
}

function leadSize(lead: Hollow, em: number) {
  const { w, h } = lead.rect;
  return (
    Math.min(w, h) >= em * 0.65 &&
    w <= em * 2 &&
    h <= em * 2.6 &&
    lead.area >= em * em * 0.17
  );
}

function hollowReading(
  f: PrintField,
  gray: Uint8Array,
  paper: MeasuredPaperPatch,
) {
  const {
    bounds: { w, h, x, y },
    em,
    word,
  } = f;
  const holes = maskComponents(
    gray.map((v) => Number(v > 153)),
    w,
    h,
    3,
  ).filter(
    ({ rect: r }) =>
      r.x + x >= word.x &&
      r.x + x + r.w <= word.x + word.w &&
      r.y + y >= word.y &&
      r.y + y + r.h <= word.y + word.h,
  );
  for (const lead of holes) {
    const r = lead.rect;
    if (r.y + y - word.y > em * 0.72 || !leadSize(lead, em)) continue;
    const dots = pauseCores(holes, r, em);
    if (!dots) continue;
    const core = new Uint8Array(gray.length);
    for (const p of [lead, ...dots]) mergeMaskIntoPage(core, w, p.rect, p.data);
    let inside = 0;
    for (let i = 0; i < core.length; i++) {
      if (!core[i]) continue;
      if (f.mark[i] || paper.data[i]) return;
      if (f.allowed(i)) inside++;
    }
    if (inside < lead.area * 0.6) return;
    return { core, cap: r };
  }
}

// Blank the measurement window only in a private guide. Both exposed ends
// must point through the outlined reading on the same thin balloon curve.
function interruptedArc(
  f: PrintField,
  gray: Uint8Array,
  cap: PixelRect,
  extra: Uint8Array,
  gain: number,
  margin: number,
) {
  const {
    bounds: { w, h },
    em,
  } = f;
  const size = { width: w, height: h };
  const field = Buffer.alloc(gray.length * 4);
  for (let i = 0; i < gray.length; i++) {
    const x = (i % w) - cap.x,
      y = Math.floor(i / w) - cap.y;
    const hidden =
      x >= -margin && x < cap.w + margin && y >= -margin && y < cap.h + margin;
    field[4 * i + 1] =
      hidden || extra[i] ? 255 : Math.max(0, 255 - gain * (255 - gray[i]));
  }
  const tips = contourEnds(field, size, cap, em, "local").filter(
    (p) =>
      p.y >= cap.y - margin &&
      p.y <= cap.y + cap.h + margin + 1 &&
      p.x >= cap.x - margin - 1 &&
      p.x <= cap.x + cap.w + margin + 1,
  );
  if (tips.length !== 2) return;
  const [p, q] = tips;
  if (
    Math.abs(p.width - q.width) > Math.min(p.width, q.width) * 0.32 ||
    Math.max(p.width, q.width) > em * 0.2
  )
    return;
  const arc = contourArc(p, q, Math.hypot(p.x - q.x, p.y - q.y));
  if (!arc) return;
  const across = arc.points.filter(
    ({ x, y }) => extra[Math.round(y) * w + Math.round(x)],
  );
  if (across.length >= arc.points.length * 0.42) return arc;
}

function restoreOutlinedPause(
  f: PrintField,
  ink: Uint8Array,
  paper: MeasuredPaperPatch,
) {
  const {
    gray,
    em,
    bounds: { w, h },
  } = f;
  if (!gray) return;
  const glyph = hollowReading(f, gray, paper);
  if (!glyph) return;
  const stroke = Math.ceil(em * 0.2);
  const extra = grow(glyph.core, w, h, stroke);
  visitMaskComponents(
    extra.map((v) => Number(!v)),
    w,
    h,
    1,
    (runs, area, box) => {
      if (
        area > em * em * 0.38 ||
        !box.x ||
        !box.y ||
        box.x + box.w === w ||
        box.y + box.h === h
      )
        return;
      for (let j = 0; j < runs.length; j += 2)
        extra.fill(1, runs[j], runs[j + 1]);
    },
  );
  const gain = 1.6;
  const guide = gray.map((v, i) => (paper.data[i] ? 255 : v));
  if (!whiteBank(guide, extra, w, h)) return;
  // Ignore nearby screen dots first. On a tight bend trace closer to
  // the glyph before giving up, keeping the same tangent and width tests.
  const trace = (margin: number) =>
    interruptedArc(f, guide, glyph.cap, extra, gain, margin);
  const arc = trace(Math.round(em / 3)) ?? trace(stroke);
  if (!arc) return;
  const pixels = new Uint8Array(3 * ink.length).fill(255);
  for (let i = 0; i < ink.length; i++)
    if (extra[i] && f.inWord(i)) ink[i] = paper.data[i] = 1;
  rasterContour({ width: w, height: h }, arc, (i, v) => {
    if (extra[i])
      pixels.fill(
        Math.min(pixels[3 * i], 255 - Math.ceil((255 - v) / gain)),
        3 * i,
        3 * i + 3,
      );
  });
  paper.pixels = pixels;
}

function whiteBank(gray: Uint8Array, extra: Uint8Array, w: number, h: number) {
  const edge = grow(extra, w, h, 1);
  let light = 0,
    bank = 0;
  for (let i = 0; i < edge.length; i++) {
    if (!edge[i] || extra[i]) continue;
    bank++;
    if (gray[i] >= 236) light++;
  }
  return light >= bank * 0.91;
}

import type { TranslationBlock } from "../../shared/textTypes";
import { contourArc, type Endpoint } from "./dialogueContourTrace";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel as read,
} from "./koharuTypographyMask";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { PixelRect as Rect } from "./maskGeometry";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import {
  automaticIdeogramDialogue,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import { median } from "./qwenSoundRim";

type Arc = NonNullable<ReturnType<typeof contourArc>>;
export type CrossingField = {
  o: PaperSelection & { hasProtectedMask?: boolean };
  word: Rect;
  vertical: boolean;
  balloon: Mask;
  em: number;
};
type Bank = (
  f: CrossingField,
  arc: Arc,
  offset: number,
) => { inside: boolean; value: number } | undefined;
export type CrossingEdge = {
  arc: Arc;
  low: number;
  high: number;
  divider?: (
    i: number,
    x: number,
    d: number,
    radius: number,
  ) => number | undefined;
};

function anchor(o: PaperSelection, x: number, y: number) {
  if (y < 0 || y + 13 > o.height) return;
  const profile = [];
  for (let k = -3; k <= 3; k++) {
    const values = Array.from(
      { length: 13 },
      (_, j) => o.bitmap[4 * ((y + j) * o.width + x + k) + 1],
    );
    if (!k && values.some((v) => v > 63)) return;
    profile.push(median(values));
  }
  if (
    profile[0] > 174 &&
    profile[1] > 174 &&
    profile[5] > 174 &&
    profile[6] > 174
  )
    return profile;
}

// A caption may straddle both the curved balloon rim and a hidden divider.
// Require a matching exposed rule above and below, not just its detected box.
type Divider = { x: number; side: number; step: number; profile: number[] };
function ruleFrom(
  o: PaperSelection,
  r: Rect,
  em: number,
  edge: number,
  side: number,
) {
  const rules: Divider[] = [];
  if (edge < r.x + 9 || edge >= r.x + r.w - 9) return rules;
  const reach = Math.round(1.25 * em);
  for (let v = edge - 3; v <= edge + 3; v++) {
    for (const step of [1, -1]) {
      const head = step === 1 ? r.y - 15 : r.y + r.h + 2,
        tail = step === 1 ? r.y + r.h + reach : r.y - 13 - reach;
      const profile = anchor(o, v, head),
        other = anchor(o, v, tail);
      if (
        profile &&
        other &&
        Math.abs(profile[2] - other[2]) < 50 &&
        Math.abs(profile[4] - other[4]) < 50
      )
        rules.push({ x: v, side, step, profile });
    }
  }
  return rules;
}
function separator(o: PaperSelection, r: Rect, em: number) {
  const rules: Divider[] = [];
  for (const d of o.typographySegmentation?.detections ?? []) {
    const [x, y, right, bottom] = d.box;
    if (
      d.label !== "panel" ||
      d.score < 0.9 ||
      y > r.y - 17 ||
      bottom < r.y + r.h + 17
    )
      continue;
    rules.push(
      ...ruleFrom(o, r, em, Math.round(x), 1),
      ...ruleFrom(o, r, em, Math.round(right), -1),
    );
  }
  if (rules.length === 1) return rules[0];
}

function selection(o: PaperSelection, r: Rect, em: number) {
  const close = (delta: number) => Math.abs(delta) < 0.2 * em;
  const words = (o.typographySegmentation?.detections ?? []).filter(
    ({ label, score, box: [x, y, right, bottom] }) =>
      label === "text" &&
      score >= 0.35 &&
      close(x - r.x) &&
      close(y - r.y) &&
      close(right - r.x - r.w) &&
      close(bottom - r.y - r.h),
  );
  if (words.length === 1) return nativeKoharuTextInstance(words[0], o.page);
}
// A bold upright can also present long clean ends, even on opposite sides
// of one reading. Check the measured arm all the way back into the page.
function outside(mark: Mask, p: Endpoint) {
  let printed = 0;
  for (let j = 0; j < p.length; j++) {
    const x = Math.round(p.x - j * p.dx),
      y = Math.round(p.y - j * p.dy);
    if (read(mark, x, y)) printed++;
  }
  return printed <= 1;
}
function lips(r: Rect, d: Divider, mark: Mask, ends: Endpoint[], em: number) {
  const clean = ends.filter(
    (p) =>
      p.length >= 13 &&
      p.shade < 90 &&
      p.noise < 0.16 &&
      p.width >= 1 &&
      p.width <= 2.4 &&
      Math.abs(p.dy) > 0.6 &&
      outside(mark, p),
  );
  const arm = (p: Endpoint, k: number) => {
    const distance = k * d.side * (d.x - p.x);
    return distance > 0.18 * em && distance < 1.12 * em;
  };
  const top = clean.filter(
    (p) => p.dy > 0 && p.y >= r.y && p.y < r.y + 0.23 * r.h && arm(p, d.step),
  );
  const bottom = clean.filter(
    (p) =>
      p.dy < 0 && p.y >= r.y + 0.77 * r.h && p.y < r.y + r.h && arm(p, -d.step),
  );
  if (top.length !== 1 || bottom.length !== 1) return;
  const p = top[0],
    q = bottom[0];
  if (Math.min(p.width, q.width) < 0.65 * Math.max(p.width, q.width)) return;
  const arc = contourArc(p, q, Math.hypot(q.x - p.x, q.y - p.y));
  if (arc && arc.points.every((v) => v.x > r.x + 3 && v.x < r.x + r.w - 3))
    return arc;
}

function wedge(
  o: PaperSelection,
  r: Rect,
  d: Divider,
  tip: Endpoint,
  mask: Mask,
) {
  const tones: number[] = [];
  for (
    let y = d.step === 1 ? r.y : r.y + r.h - 1;
    d.step * (tip.y - y) > 0;
    y += d.step
  )
    for (let x = d.x - 3 * d.side; d.side * (x - tip.x) > 0; x -= d.side) {
      if (read(mask, x, y)) continue;
      const value = o.bitmap[4 * (y * o.width + x) + 1];
      if (value < 235 && value >= 170) tones.push(value);
    }
  if (tones.length < 32) return;
  const value = median(tones);
  if (
    tones.filter((t) => Math.abs(t - value) <= 12).length >=
    0.65 * tones.length
  )
    return value;
}

function clearPrint(o: PaperSelection, r: Rect, em: number, mark: Mask) {
  const matte = new Uint8Array(r.w * r.h);
  let ink = 0,
    known = 0;
  for (let i = 0; i < matte.length; i++) {
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w);
    if (read(mark, x, y)) matte[i] = 1;
    if (o.bitmap[4 * (y * o.width + x) + 1] < 135) {
      ink++;
      known += matte[i];
    }
  }
  if (ink > 0.04 * matte.length && known > 0.85 * ink)
    return dilateBinaryMaskDisk(matte, r.w, r.h, Math.ceil(0.24 * em));
}
function eligible({ o, word: r }: CrossingField, b: TranslationBlock) {
  return (
    r.h >= 2 * r.w &&
    !!o.workflowDialogueRunId &&
    !!o.blockIds &&
    automaticIdeogramDialogue(o, b) &&
    !o.hasProtectedMask &&
    !o.page.inpaintedImagePath &&
    !o.page.inpaintMaskPath &&
    !o.page.erasedWorkflowRegions &&
    !o.page.maskProvenance
  );
}
function whiteSides(f: CrossingField, d: Divider, arc: Arc, bank: Bank) {
  const offset = Math.round(0.9 * f.em) * d.side;
  const inside = bank(f, arc, -offset),
    outside = bank(f, arc, offset);
  return inside?.inside && outside?.inside === false && outside.value >= 249;
}

// Delimit the matte by the actual text logits. The rule stops at the rim,
// leaving the rest of the balloon interior and the original highlights alone.
function palette(d: Divider, paper: number, halo: Uint8Array) {
  return (i: number, x: number, delta: number, radius: number) => {
    if (!halo[i] && (!radius || Math.abs(delta) > radius + 1)) return;
    if (d.side * delta > 0) {
      if (Math.abs(x - d.x) <= 1) return d.profile[x - d.x + 3];
      if (d.side * (x - d.x) < 0) return paper;
    }
    return 255;
  };
}
export function crossedDivider(
  f: CrossingField,
  b: TranslationBlock,
  ends: Endpoint[],
  bank: Bank,
): CrossingEdge | undefined {
  const { o, word: r, em } = f;
  if (!eligible(f, b)) return;
  const d = separator(o, r, em);
  if (!d) return;
  const mark = selection(o, r, em);
  if (!mark) return;
  const arc = lips(r, d, mark, ends, em);
  if (!arc || !whiteSides(f, d, arc, bank)) return;
  const paper = wedge(o, r, d, d.step === 1 ? arc.p : arc.q, mark);
  if (!paper) return;
  const halo = clearPrint(o, r, em, mark);
  if (halo)
    return { arc, low: 255, high: 255, divider: palette(d, paper, halo) };
}

export function crossedInk(
  edge: CrossingEdge,
  i: number,
  x: number,
  d: number,
  radius: number,
  ink: number,
) {
  if (!radius && Math.abs(d) < 3) return;
  const tone = edge.divider
    ? edge.divider(i, x, d, radius)
    : d < 0
      ? edge.low
      : edge.high;
  if (tone === undefined) return;
  // The two measured thin tips need a shorter transition than a thick border.
  const spread = edge.divider ? 0.58 : 0.95;
  const alpha = Math.max(
    0,
    Math.min(1, (radius + spread - Math.abs(d)) / (2 * spread)),
  );
  return Math.round(tone + (ink - tone) * alpha);
}

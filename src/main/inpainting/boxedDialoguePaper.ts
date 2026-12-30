import type { TranslationBlock } from "../../shared/textTypes";
import { fillEnclosedMaskHoles } from "../bubbleLayout/bubbleMaskComponents";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import {
  bboxToPixelRect,
  expandRect,
  mergeMaskIntoPage,
  rectsTouchOrOverlap,
  type PixelRect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { distanceToMask } from "./pageMaskComposite";
import {
  automaticIdeogramDialogue,
  automaticQwenDialogue,
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import type { FluxPlan } from "./qwenSelectedPlan";
import { median } from "./qwenSoundRim";
import { maskComponents } from "./rasterMasks";

type Field = {
  bounds: PixelRect;
  gray: Uint8Array;
  core: Uint8Array;
  allowed: Uint8Array;
};
type Edge = {
  base: number;
  along: number;
  inward: number;
  length: number;
  span: number;
};
type Box = {
  ink: Uint8Array;
  w: number;
  h: number;
  origin: number;
  stride: number;
};
type Profile = { along: number; outer: number; inner: number; valid: boolean };
function selected(
  o: PaperSelection & { hasProtectedMask?: boolean },
  b: TranslationBlock,
  p: FluxPlan,
) {
  return (
    /^\p{Script=Han}$/u.test(b.sourceText.trim()) &&
    !!o.workflowDialogueRunId &&
    !o.hasProtectedMask &&
    !p.sharedDialogueIds?.length &&
    o.blockIds?.length === o.page.blocks.length &&
    b.bboxSpace === "normalized_1000" &&
    o.width === o.page.width &&
    o.height === o.page.height &&
    (automaticIdeogramDialogue(o, b) || automaticQwenDialogue(o, b))
  );
}
function scope(o: PaperSelection, b: TranslationBlock) {
  const word = bboxToPixelRect(b.bbox, o.page);
  const side = Math.min(word.w, word.h);
  if (side < 42 || side > 112 || Math.max(word.w, word.h) > side * 1.4) return;
  const bounds = expandRect(word, o.width, o.height, 18);
  if (bounds.w !== word.w + 36 || bounds.h !== word.h + 36) return;
  const near = (r: PixelRect) => rectsTouchOrOverlap(word, r);
  if (
    o.page.blocks.some(
      (t) => t.id !== b.id && near(bboxToPixelRect(t.bbox, o.page)),
    )
  )
    return;
  if (
    o.page.soundEffectReview?.regions.some((t) =>
      near(bboxToPixelRect(t.bbox, o.page)),
    )
  )
    return;
  return bounds;
}
// Trace each outside edge of the same closed component. This can follow
// slanted ruling in a handwritten caption, including a stem touching the pen.
function profiles(f: Field, e: Edge, ink: Uint8Array) {
  const rows: Profile[] = [];
  for (let j = 5; j < e.length - 5; j++) {
    const at = e.base + e.along * j;
    const tone = (k: number) => f.gray[at + e.inward * k];
    let outer = 0;
    while (outer < e.span / 3 && !ink[at + e.inward * outer]) outer++;
    let inner = outer;
    while (inner < e.span / 2 && tone(inner) < 210) inner++;
    const valid =
      inner - outer <= Math.ceil(e.span * 0.115) &&
      tone(inner + 1) > 225 &&
      tone(inner + 2) > 225;
    rows.push({ along: j, outer, inner, valid });
  }
  return rows;
}
function square(rows: Profile[]) {
  const marks = rows.filter((s) => s.valid);
  if (marks.length < 0.66 * rows.length) return;
  const off = median(marks.map((m) => m.inner - m.outer)),
    length = rows.length;
  if (off < 1 || off > 8) return;
  let sx = 0,
    sy = 0,
    sxx = 0,
    sxy = 0;
  for (const p of marks) {
    sx += p.along;
    sy += p.outer;
    sxx += p.along * p.along;
    sxy += p.outer * p.along;
  }
  const n = marks.length,
    slope = (n * sxy - sx * sy) / (n * sxx - sx * sx),
    start = (sy - slope * sx) / n;
  const linear = (j: number) => start + j * slope;
  if (
    Math.abs(slope) > 0.23 ||
    marks.filter((m) => Math.abs(linear(m.along) - m.outer) < 2.2).length <
      0.62 * length
  )
    return;
  return { off, linear };
}
// If ink hides a short part of a rule, infer the inner edge only
// between its exposed neighbours. Longer gaps use the measured slope.
function penDepth(
  rows: Profile[],
  m: Profile,
  fit: NonNullable<ReturnType<typeof square>>,
) {
  const trusted = (p: Profile) =>
    p.valid &&
    Math.abs(p.outer - fit.linear(p.along)) <= 3 &&
    p.inner - p.outer <= fit.off + 1;
  if (trusted(m)) return m.inner;
  const left = rows
      .slice()
      .reverse()
      .find((p) => p.along < m.along && trusted(p)),
    right = rows.find((p) => p.along > m.along && trusted(p));
  if (left && right && right.along - left.along < 16)
    return Math.round(
      left.inner +
        ((right.inner - left.inner) * (m.along - left.along)) /
          (right.along - left.along),
    );
  return Math.round(fit.linear(m.along) + fit.off);
}
function limit(f: Field, mask: Uint8Array, e: Edge, ink: Uint8Array) {
  const rows = profiles(f, e, ink);
  const line = square(rows);
  if (!line) return false;
  for (const m of rows) {
    const start = e.base + e.along * m.along;
    const cut = penDepth(rows, m, line);
    for (let i = 0; i < cut; i++) mask[start + i * e.inward] = 0;
  }
  return true;
}
function interior(f: Field, { w, h, origin: a, stride: k, ink }: Box) {
  const mask = new Uint8Array(f.gray.length);
  for (let i = 5; i < h - 5; i++)
    mask.fill(1, a + i * k + 5, a + i * k + w - 5);
  const edges = [
    { base: a, along: 1, inward: k, length: w, span: h },
    { base: a + k * (h - 1), along: 1, inward: -k, length: w, span: h },
    { base: a, along: k, inward: 1, length: h, span: w },
    { base: a + w - 1, along: k, inward: -1, length: h, span: w },
  ];
  if (edges.every((e) => limit(f, mask, e, ink))) return mask;
}
// The outside screentone can be darker than the frame. Work on just
// this connected rule, even when another component encloses the whole panel.
function enclosed(f: Field) {
  const {
    gray,
    bounds: { w, h },
  } = f;
  const ink = gray.map((g) => Number(g < 145)),
    panes: Box[] = [];
  for (const c of maskComponents(ink, w, h, 160)) {
    const r = c.rect;
    if (Math.min(r.x, r.y, w - r.x - r.w, h - r.y - r.h) < 2) continue;
    if (Math.min(r.w, r.h) < 0.76 * Math.max(r.w, r.h)) continue;
    if (Math.abs(2 * r.x + r.w - w) > 16 || Math.abs(2 * r.y + r.h - h) > 16)
      continue;
    if (Math.max(Math.abs(r.w - w + 36), Math.abs(r.h - h + 36)) > 23) continue;
    const surface = fillEnclosedMaskHoles(c.data, r.w, r.h);
    if (surface.reduce((a, b) => a + Number(!!b), 0) < r.w * r.h * 0.79)
      continue;
    const stamp = new Uint8Array(gray.length);
    mergeMaskIntoPage(stamp, w, r, c.data);
    panes.push({
      ink: stamp,
      w: r.w,
      h: r.h,
      origin: r.y * w + r.x,
      stride: w,
    });
  }
  if (panes.length === 1) return interior(f, panes[0]);
}
function admitted(p: ReturnType<typeof maskComponents>[number], f: Field) {
  const {
      bounds: { w },
      core,
      allowed,
    } = f,
    r = p.rect;
  const ids: number[] = [];
  let registered = 0;
  for (let j = 0; j < p.data.length; j++)
    if (p.data[j]) {
      const i = (r.y + Math.floor(j / r.w)) * w + r.x + (j % r.w);
      if (core[i]) registered++;
      if (allowed[i]) ids.push(i);
    }
  // Do not mistake a short line of the illustration extending into a
  // caption for a registered part of the character.
  if (registered === 0 && p.area < 0.009 * core.length) return [];
  if (registered >= 0.81 * p.area && ids.length >= 0.989 * p.area) return ids;
}
// A bar, double rule or isolated spot is not enough to identify a glyph.
function complexGlyph(mask: Uint8Array, w: number, h: number) {
  const row = new Uint16Array(h),
    column = new Uint16Array(w);
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) {
      if (!mask[i - 1]) row[Math.floor(i / w)]++;
      if (!mask[i - w]) column[i % w]++;
    }
  return (
    row.filter((x) => x >= 3).length >= 5 &&
    column.filter((x) => x >= 3).length >= 5
  );
}
function marginSpeck(inside: Uint8Array, stride: number, r: PixelRect) {
  if (Math.max(r.w, r.h) > stride * 0.085) return false;
  const center = (r.y + (r.h >> 1)) * stride + r.x + (r.w >> 1);
  const u = (r.w >> 1) + 3,
    v = ((r.h >> 1) + 3) * stride;
  return [u, -u, v, -v].some((d) => !inside[center + d]);
}
function stamped(f: Field, inside: Uint8Array) {
  const {
    bounds: { w, h },
    gray,
  } = f;
  const mark = gray.map((g, i) => Number(inside[i] && g < 211));
  const selected = new Uint8Array(gray.length);
  const parts = maskComponents(mark, w, h, 12);
  let count = 0;
  for (const p of parts) {
    if (
      Math.min(p.rect.w, p.rect.h) < 3 ||
      p.area < 22 ||
      marginSpeck(inside, w, p.rect)
    )
      continue;
    const owned = admitted(p, f);
    if (!owned) return;
    for (const i of owned) selected[i] = 1;
    count += owned.length;
  }
  if (
    count >= 0.07 * w * h &&
    count < 0.23 * w * h &&
    complexGlyph(selected, w, h)
  )
    return selected;
}
function restore(f: Field, inside: Uint8Array) {
  const { bounds, allowed, gray } = f;
  const cells = gray.filter((_, i) => !!inside[i]).sort();
  if (cells[Math.floor(0.5 * cells.length)] < 249) return;
  const white = cells[Math.floor(0.85 * cells.length)];
  const ink = stamped(f, inside);
  if (!ink) return;
  const reach = distanceToMask(ink, bounds.w, bounds.h);
  const data = ink.map((v, i) =>
    Number(
      v ||
        (inside[i] &&
          allowed[i] &&
          reach[i] <= 2.75 &&
          gray[i] >= 211 &&
          gray[i] < white),
    ),
  );
  return { bounds, data, pixels: new Uint8Array(data.length * 3).fill(white) };
}
// Single-character time labels are often printed on small white cards
// on top of artwork. A detector may find the character without the card.
// Never enlarge the issued masks to infer its interior.
export function measureBoxedCaption(
  o: PaperSelection,
  b: TranslationBlock,
  p: FluxPlan,
) {
  if (!selected(o, b, p)) return;
  const bounds = scope(o, b);
  if (!bounds) return;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const core = projectWindowMask(p.modelMask, bounds),
    allowed = permitted(o, b, p, bounds);
  const f = { bounds, gray, core, allowed },
    inside = enclosed(f);
  if (inside && translatedQwenPage(o, bboxToPixelRect))
    return restore(f, inside);
}
function permitted(
  o: PaperSelection,
  b: TranslationBlock,
  p: FluxPlan,
  bounds: PixelRect,
) {
  const allowed = projectWindowMask(p.compositeMask, bounds);
  for (const mask of [o.sourceEraseConstraintsByBlock?.[b.id], p.constraint]) {
    if (!mask) continue;
    const m = projectWindowMask(mask, bounds);
    for (let i = 0; i < m.length; i++) if (!m[i]) allowed[i] = 0;
  }
  for (const [id, m] of Object.entries(o.sourceEraseConstraintsByBlock ?? {})) {
    if (id === b.id || !rectsTouchOrOverlap(m.bounds, bounds)) continue;
    const peer = projectWindowMask(m, bounds);
    for (let i = 0; i < peer.length; i++) if (peer[i]) allowed[i] = 0;
  }
  return allowed;
}

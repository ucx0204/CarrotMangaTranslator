import type { PixelRect } from "./maskGeometry";
import {
  contourEnds,
  contourArc,
  rasterContour,
  sampleContour,
  type Endpoint,
} from "./dialogueContourTrace";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel as read,
} from "./koharuTypographyMask";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import type { ComicPageDetection } from "../bubbleLayout/contracts";

import { fillHalftone } from "./soundPanelScreen";
type Edge = { sx: number; sy: number; u: number; v: number };
type Layer = {
  o: PaperSelection;
  r: PixelRect;
  data: Uint8Array;
  gray: Uint8Array;
  bounds: PixelRect;
};

function panelValid(d: ComicPageDetection) {
  return d.label === "panel" && Number.isFinite(d.score) && d.score >= 0.85;
}
function atCorner({ r }: Layer, d: ComicPageDetection): Edge | undefined {
  if (!panelValid(d)) return;
  const [x, y, end, bottom] = d.box;
  if (end - x < r.w * 1.8 || bottom - y < r.h * 1.8) return;
  const sx = Math.abs(r.x - x) < Math.abs(end - r.x - r.w) ? -1 : 1;
  const sy = Math.abs(r.y - y) < Math.abs(bottom - r.y - r.h) ? 1 : -1;
  const u = sx > 0 ? end - r.x : r.x + r.w - x,
    v = sy > 0 ? y - r.y : r.y + r.h - bottom;
  if (u < r.w * 0.64 || u > r.w - 3 || v < 0 || v > 0.16 * r.h) return;
  return { sx, sy, u, v };
}

function local(c: Layer, e: Edge) {
  const { r, gray, data, bounds: b } = c;
  const U = (x: number) => (e.sx > 0 ? x - r.x : r.x + r.w - 1 - x);
  const V = (y: number) => (e.sy > 0 ? y - r.y : r.y + r.h - 1 - y);
  const position = (x: number, y: number) => (y - b.y) * b.w + x - b.x;
  const index = (u: number, v: number) => {
    const x = e.sx > 0 ? r.x + u : r.x + r.w - 1 - u;
    const y = e.sy > 0 ? r.y + v : r.y + r.h - 1 - v;
    return position(x, y);
  };
  const value = (u: number, v: number) => {
    const i = index(u, v);
    return data[i] ? 255 : gray[i];
  };
  return { ...c, ...e, w: r.w, h: r.h, U, V, position, index, value };
}
type Field = ReturnType<typeof local>;
type Gap = { x: number; start: number; end: number; shade: number };

function validBand(start: number, end: number, h: number) {
  return start >= 4 && start <= 0.24 * h && end >= 0.73 * h && end <= h - 3;
}
function interrupted(c: Field, u: number) {
  const { h, value } = c;
  let start = 0,
    end = h - 1;
  while (start < h && value(u, start) < 90) start++;
  while (end > start && value(u, end) < 90) end--;
  if (!validBand(start, end, h)) return;
  let pale = 0;
  for (let v = start; v <= end; v++) if (value(u, v) >= 224) pale++;
  if (pale < 0.91 * (end - start + 1)) return;
  const shade = Math.round((value(u, start - 2) + value(u, h - 1)) * 0.5);
  if (shade < 36) return { x: u, start, end, shade };
}
function stripe(c: Field) {
  const hold: Gap[] = [];
  const left = Math.floor(c.u) - 10,
    right = Math.min(Math.ceil(c.u) + 2, c.w - 2);
  for (let u = Math.max(6, left); u <= right; u++) {
    const gap = interrupted(c, u);
    if (gap) hold.push(gap);
  }
  if (!alignedBand(c, hold)) return;
  let covered = 0,
    total = 0;
  for (const col of hold)
    for (let v = col.start; v <= col.end; v++) {
      total++;
      covered += c.data[c.index(col.x, v)];
    }
  if (covered > 0.18 * total) return hold;
}
function alignedBand(c: Field, hold: Gap[]) {
  const n = hold.length;
  if (n < 3 || n > 8 || hold[0].x + n - 1 !== hold[n - 1].x) return;
  const x = hold[0].x;
  if (x < 20) return;
  for (const col of hold) {
    if (
      Math.abs(col.start - hold[0].start) > 2 ||
      Math.abs(col.end - hold[0].end) > 2
    )
      return;
    if (c.value(col.x, 2) > 40) return;
  }
  for (let u = x - 20; u < x; u++) if (c.value(u, Math.round(c.v)) > 98) return;
  return true;
}

function anchors(c: Field, x: number) {
  const tips = contourEnds(c.o.bitmap, c.o, c.r, 26, true).filter(
    (t) =>
      t.width > 1.17 &&
      t.width < 2.5 &&
      t.length >= 13 &&
      t.shade < 41 &&
      t.noise < 0.29 &&
      c.U(t.x) > 1 &&
      c.U(t.x) < x - 1 &&
      c.V(t.y) > 4 &&
      c.V(t.y) < c.h - 1 &&
      !c.data[c.position(Math.round(t.x), Math.round(t.y))],
  );
  const heads = tips.filter(
    (t) =>
      t.dx * c.sx > (t.turned ? 0.69 : 0.9) &&
      c.U(t.x) < 0.25 * c.w &&
      c.V(t.y) < 0.36 * c.h,
  );
  const ends = tips.filter(
    (t) =>
      !t.turned &&
      t.dy * c.sy < -0.9 &&
      c.V(t.y) > 0.65 * c.h &&
      x - c.U(t.x) < 0.2 * c.w,
  );
  if (heads.length !== 1 || ends.length !== 1) return;
  const a = heads[0],
    b = ends[0];
  if (
    Math.abs(a.width - b.width) > (a.turned ? 0.39 : 0.23) * a.width ||
    Math.abs(a.shade - b.shade) > 28
  )
    return;
  return cornerArc(c, a, b);
}
type Arc = ReturnType<typeof sampleContour>;

function clear(c: Field, arc: Arc) {
  let overlap = 0;
  for (const [i, t] of arc.points.entries()) {
    const u = Math.round(c.U(t.x)),
      v = Math.round(c.V(t.y));
    if (u < 2 || v < 2 || u >= c.w - 2 || v >= c.h - 2) return false;
    if (i > 3 && i < arc.points.length - 4 && c.value(u, v) < 230) return false;
    overlap += c.data[c.index(u, v)];
  }
  return overlap > 0.12 * arc.points.length;
}

function cornerArc(c: Field, a: Endpoint, b: Endpoint) {
  const distance = Math.hypot(b.x - a.x, b.y - a.y);
  const tangent = a.dx * b.dx + a.dy * b.dy;
  if (distance > 105 || distance < 25) return;
  const arc = a.turned
    ? contourArc(a, b, distance)
    : tangent >= 0.09 && tangent <= 0.55
      ? sampleContour(a, b, distance, 0.405 * distance)
      : undefined;
  if (!arc || !clear(c, arc)) return;
  const detections = c.o.typographySegmentation?.detections ?? [];
  const matches = detections.filter((d) => inside(c, d, arc));
  if (matches.length === 1) return arc;
}

function overlapsBubble({ r }: Field, d: ComicPageDetection) {
  const [x, y, end, bottom] = d.box;
  return (
    d.label === "bubble" &&
    d.score >= 0.73 &&
    end > r.x &&
    bottom > r.y &&
    x < r.x + r.w &&
    y < r.y + r.h &&
    (end - x) * (bottom - y) < 600000
  );
}
function inside(c: Field, d: ComicPageDetection, arc: Arc) {
  if (!overlapsBubble(c, d)) return false;
  const mask = nativeKoharuTextInstance(d, c.o.page, "bubble");
  if (!mask) return false;
  const span = Math.min(c.w, c.h);
  const k =
    (arc.p.turned
      ? Math.min(36, Math.round(0.53 * span))
      : Math.max(18, Math.min(26, Math.round(0.36 * span)))) *
    c.sx *
    c.sy;
  let n = 0;
  for (const { x, y } of arc.points) {
    const projection = (t: number) =>
      read(mask, Math.round(x - t * arc.dy), Math.round(y + t * arc.dx));
    n += projection(k) - projection(-k);
  }
  return Math.abs(n) >= 0.91 * arc.points.length;
}

function render(c: Field, gaps: Gap[], arc: Arc) {
  const pixels = new Uint8Array(c.gray.length * 3).fill(255);
  function shade(i: number, v: number) {
    if ((!c.data[i] && c.gray[i] <= v) || v >= pixels[i * 3]) return;
    pixels.fill(v, i * 3, i * 3 + 3);
    c.data[i] = 1;
  }
  for (const col of gaps) {
    for (let y = col.start; y <= col.end; y++)
      shade(c.index(col.x, y), col.shade);
  }
  rasterContour(c.o, arc, (j, value) => {
    const x = j % c.o.width,
      y = Math.floor(j / c.o.width);
    if (c.U(x) < 0 || c.V(y) < 0 || c.U(x) >= c.w || c.V(y) >= c.h) return;
    const i = c.position(x, y);
    if (
      c.data[i] ||
      c.gray[i] > 224 ||
      (arc.p.turned && Math.hypot(x - arc.q.x, y - arc.q.y) < 1.65)
    )
      shade(i, value);
  });
  fillHalftone(c, gaps[gaps.length - 1], pixels);
  return pixels;
}

export function recoverSoundCorner(c: Layer) {
  if (Math.min(c.r.w, c.r.h) < 36) return;
  const panels = c.o.typographySegmentation?.detections.flatMap((d) => {
    const e = atCorner(c, d);
    return e ? [e] : [];
  });
  if (panels?.length !== 1) return;
  const bank = local(c, panels[0]);
  const line = stripe(bank);
  if (!line) return;
  const arc = anchors(bank, line[0].x);
  if (arc) return render(bank, line, arc);
}

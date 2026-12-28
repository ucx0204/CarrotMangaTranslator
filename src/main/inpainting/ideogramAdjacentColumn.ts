import { preserveCrossingCurves } from "./ideogramCrossingCurves";
import { captionParts } from "./ideogramSoundTip";
import {
  monochrome,
  readManualColumn,
  type ColumnInk,
  type PrintedPart,
} from "./ideogramManualColumn";

type Rect = PrintedPart["rect"];
const mid = (r: Rect) => r.x + r.w / 2;

function lost(q: PrintedPart, m: ColumnInk) {
  const { data, rect: r, area } = q;
  let dark = 0,
    erased = 0;
  for (let i = 0; i < data.length; i++)
    if (data[i]) {
      const k = (r.y + Math.floor(i / r.w)) * m.w + r.x + (i % r.w);
      dark += Number(m.raw[k] < 75);
      erased += m.erased[k];
    }
  return dark >= 0.6 * area && erased >= 0.8 * area;
}
function body({ rect: r, area }: PrintedPart, d: number) {
  return (
    r.w >= 0.35 * d &&
    r.w <= 1.5 * d &&
    r.h >= 0.35 * d &&
    r.h <= 1.5 * d &&
    area >= 0.1 * d * d
  );
}
function corner(m: ColumnInk, q: PrintedPart) {
  const { pitch: d, h } = m,
    { rect: r, area } = q;
  return (
    r.w >= 0.7 * d &&
    r.h >= 0.7 * d &&
    r.y > 0.5 * h &&
    r.y + r.h >= h - 0.6 * d &&
    area >= d * d * 0.3 &&
    Math.min(r.x, m.w - r.x - r.w) <= 0.25 * d
  );
}
function flipped(m: ColumnInk) {
  const { w, h, at } = m;
  const reverse = (v: Uint8Array) =>
    v.map((_, i) => v[(Math.floor(i / w) + 1) * w - (i % w) - 1]);
  const raw = reverse(m.raw),
    erased = reverse(m.erased);
  const parts = captionParts(
    raw.map((v) => Number(v < 145)),
    w,
    h,
  );
  return {
    ...m,
    at: (x: number, y: number) => at(w - x - 1, y),
    raw,
    erased,
    parts,
  };
}

// The removed column must explain a full sequence of characters, including
// two components at the same height as the separate corner glyph.
function follows(m: ColumnInk, first: Rect, top: Rect, end: Rect) {
  const { pitch: d, w } = m;
  const y0 = top.y + top.h / 2;
  const slope = (mid(end) - mid(top)) / (end.y + end.h / 2 - y0);
  const center = (y: number) => mid(top) + (y - y0) * slope;
  if (
    slope < 0.1 ||
    slope > 0.6 ||
    center(first.y) - first.x - first.w < 0.45 * d
  )
    return false;
  const slots = Array.from(m.text, () => ({ ink: 0, offset: 0 }));
  for (let i = 0; i < m.erased.length; i++)
    if (m.erased[i]) {
      const y = Math.floor(i / w),
        offset = (i % w) - center(y);
      if (Math.abs(offset) > 0.5 * d) continue;
      const slot = slots[Math.floor(y / d)];
      slot.ink++;
      slot.offset += offset;
    }
  return slots.every(
    (q) => q.ink >= 0.06 * d * d && Math.abs(q.offset) < 0.25 * d * q.ink,
  );
}
function placement(m: ColumnInk) {
  const { w, pitch: d } = m;
  const parts = m.parts.filter((q) => body(q, d) && lost(q, m));
  const first = parts.find((q) => corner(m, q))?.rect;
  if (!first || first.x + first.w > w / 2) return;
  const top = parts
    .filter(({ rect: r }) => r.y <= d && r.h >= 0.65 * d && r.w >= 0.6 * d)
    .sort((a, b) => b.area - a.area)[0]?.rect;
  const tails = parts
    .map((q) => q.rect)
    .filter(
      (r) => r.x >= w / 2 && r.y + r.h > first.y && r.y < first.y + first.h,
    );
  const end = tails.sort((a, b) => b.y - a.y)[0];
  if (top && tails.length >= 2 && follows(m, first, top, end))
    return { first, end };
}
function patch(m: ColumnInk, x: number, y: number, w: number, h: number) {
  const { source, height, box: b } = m.image;
  if (b.y + y + h > height) return;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) {
    const k = m.at(x + (i % w), y + Math.floor(i / w));
    if (!monochrome(source, k)) return;
    mask[i] = Number(source[k * 4 + 1] < 205);
  }
  return captionParts(mask, w, h).map((q) => ({
    ...q,
    rect: { ...q.rect, x: q.rect.x + x, y: q.rect.y + y },
  }));
}
// A filled sign, screen stripe or simple frame does not establish another
// word. Look for multiple separate strokes along both image axes.
export function hasPrintStrokes({ rect: r, data, area }: PrintedPart) {
  if (area >= 0.8 * r.w * r.h) return false;
  const rows = new Uint16Array(r.h),
    cols = new Uint16Array(r.w);
  for (let i = 0; i < data.length; i++)
    if (data[i]) {
      const x = i % r.w,
        y = Math.floor(i / r.w);
      if (!x || !data[i - 1]) rows[y]++;
      if (!y || !data[i - r.w]) cols[x]++;
    }
  return (
    rows.filter((n) => n >= 2).length >= r.h / 4 &&
    cols.filter((n) => n >= 2).length >= r.w / 4 &&
    rows.some((n) => n >= 3) &&
    cols.some((n) => n >= 3)
  );
}
function crosses(r: Rect, f: Rect, h: number, d: number) {
  return (
    r.y >= f.y + f.h &&
    r.y < h &&
    r.y + r.h > h + 0.5 * d &&
    r.h >= 0.7 * d &&
    r.h <= 1.4 * d &&
    r.w >= 0.5 * d &&
    r.w <= 1.5 * d &&
    Math.abs(mid(r) - mid(f)) < 0.5 * d
  );
}
function adjacent(m: ColumnInk, a: Rect) {
  const { pitch: d, h } = m;
  const w = Math.ceil(m.w / 2),
    extent = Math.ceil(1.5 * d);
  const parts = patch(m, 0, h - extent, w, 2 * extent)?.filter(
    (q) => q.area > 0.1 * d * d,
  );
  const first = parts?.find(
    ({ rect: r }) => Math.abs(r.x - a.x) <= 2 && Math.abs(r.y - a.y) <= 2,
  );
  if (!parts || !first || !hasPrintStrokes(first)) return;
  const f = first.rect;
  if (f.x + f.w > w - 2 || f.y + f.h > h) return;
  const tails = parts.filter(({ rect: r }) => crosses(r, f, h, d));
  if (tails.length !== 1 || !hasPrintStrokes(tails[0])) return;
  const next = tails[0],
    n = next.rect;
  if (
    parts.some(
      ({ rect: r }) =>
        r.y >= n.y + n.h &&
        r.y <= n.y + n.h + 0.4 * d &&
        r.h >= 0.35 * d &&
        r.w >= 0.35 * d &&
        Math.abs(mid(r) - mid(n)) < 0.5 * d,
    )
  )
    return [first, next];
}
function extend(
  m: ColumnInk,
  x: number,
  y: number,
  points: Set<number>,
  radius = 1,
) {
  for (let v = Math.max(0, y - radius); v <= y + radius && v < m.h; v++)
    for (let u = Math.max(0, x - radius); u <= x + radius && u < m.w; u++)
      points.add(m.at(u, v));
}
function footprint(m: ColumnInk, parts: PrintedPart[]) {
  const {
    image: { source, result },
    at,
    h,
  } = m;
  const points = new Set<number>(),
    ink = new Set<number>(),
    clearance = new Set<number>();
  for (const { rect: r, data } of parts) {
    let total = 0,
      removed = 0;
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue;
      const x = r.x + (i % r.w),
        y = r.y + Math.floor(i / r.w);
      if (y < h) {
        const k = at(x, y);
        ink.add(k);
        total++;
        removed += Number(result[4 * k + 1] > 185);
      }
      extend(m, x, y, points);
      extend(m, x, y, clearance, 2);
    }
    if (!total || removed < 0.85 * total) return;
  }
  for (const k of clearance) if (!ink.has(k) && source[k * 4 + 1] < 180) return;
  return points;
}
function terminal(m: ColumnInk, e: Rect) {
  if (!/[!?]$/u.test(m.text)) return;
  const { pitch: d } = m;
  const dots = m.parts.filter(
    ({ rect: r, area }) =>
      r.y >= e.y + e.h &&
      r.y <= e.y + e.h + 0.25 * d &&
      r.w <= 0.25 * d &&
      r.h <= 0.25 * d &&
      r.x >= e.x &&
      r.x + r.w <= e.x + e.w + 2 &&
      area > 0.012 * d * d,
  );
  if (dots.length !== 1 || !lost(dots[0], m)) return;
  const dot = dots[0].rect;
  return dot.y + dot.h;
}
function spans(r: Rect, area: number, m: ColumnInk) {
  const { pitch: d, w, h } = m;
  return (
    r.x < w - 0.12 * d &&
    r.y < h - 0.12 * d &&
    r.x + r.w > w + 0.35 * d &&
    r.y + r.h > h + 0.35 * d &&
    area > 0.35 * d * d
  );
}
// A dot separated from an ornament by a blank row belongs to the
// punctuation. Keep only the corner below it if the original dense
// shape continues well past both edges of the manual rectangle.
function bottomCorner(m: ColumnInk, e: Rect) {
  const {
    w,
    h,
    at,
    pitch: d,
    image: { box: b, width },
  } = m;
  const from = terminal(m, e),
    side = Math.floor((2 * d) / 3),
    left = w - side;
  if (!from || from < h - 0.6 * d || from > h - 0.12 * d || left < w / 2)
    return;
  const margin = at(0, 0) < at(1, 0) ? width - b.x - w : b.x;
  if (margin < side) return;
  for (let x = left; x < w; x++) if (m.raw[from * w + x] < 220) return;
  const parts = patch(m, left, from, 2 * side, h - from + Math.floor(d));
  if (!parts || parts.filter((q) => spans(q.rect, q.area, m)).length !== 1)
    return;
  if (parts.some(({ rect: r }) => r.y + r.h <= h && r.x + r.w <= w)) return;
  return { from, left };
}
function ornament(m: ColumnInk, e: Rect, points: Set<number>) {
  const region = bottomCorner(m, e);
  if (!region) return;
  const { w, h, pitch: d, at } = m,
    { from, left } = region;
  let erased = 0;
  for (let y = from; y < h; y++)
    for (let x = left; x < w; x++) erased += m.erased[y * w + x];
  if (erased < 0.03 * d * d) return;
  for (let y = from; y < h; y++)
    for (let x = left; x < w; x++) points.add(at(x, y));
}
export function preserveAdjacentColumn(
  ...args: Parameters<typeof readManualColumn>
) {
  const scan = readManualColumn(...args);
  if (!scan) return;
  if ([...scan.text].length === 4) return preserveCrossingCurves(scan);
  const edge = scan.parts.filter(
    (q) => corner(scan, q) && body(q, scan.pitch) && lost(q, scan),
  );
  if (edge.length !== 1) return;
  const m = mid(edge[0].rect) < scan.w / 2 ? scan : flipped(scan);
  const position = placement(m);
  if (!position) return;
  const chain = adjacent(m, position.first);
  const points = chain && footprint(m, chain);
  if (!points) return;
  ornament(m, position.end, points);
  const { source, result, mask } = m.image;
  for (const k of points) {
    source.copy(result, 4 * k, 4 * k, 4 * k + 4);
    mask[k] = 0;
  }
}

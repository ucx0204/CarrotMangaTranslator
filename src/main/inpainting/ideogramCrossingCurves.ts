import { captionParts } from "./ideogramSoundTip";
import type { ColumnInk, PrintedPart } from "./ideogramManualColumn";
import { paintCurve, traceCurve } from "./ideogramCurveTrace";
type Rect = PrintedPart["rect"];
const middle = (r: Rect) => r.y + r.h / 2;
function pane(m: ColumnInk) {
  const {
    w,
    h,
    raw,
    at,
    image: { result },
  } = m;
  const columns = new Uint16Array(w),
    bars = new Uint16Array(h),
    source = new Uint16Array(w);
  let white = 0;
  const rim = Math.floor(w / 10);
  for (let i = 0; i < raw.length; i++) {
    const x = i % w,
      y = Math.floor(i / w),
      v = result[4 * at(x, y) + 1];
    white += Number(v > 230);
    source[x] += Number(raw[i] < 210);
    columns[x] += Number(v < 210);
    if (x >= w - rim && raw[i] < 215 && v < 215) bars[y]++;
  }
  if (white < 0.82 * w * h) return false;
  const strong = Array.from(columns.keys()).filter(
    (x) => columns[x] > 0.85 * h && source[x] > 0.45 * h,
  );
  if (strong.length < 2 || strong.length > 6) return false;
  const gap = strong[strong.length - 1] - strong[0];
  return gap >= w * 0.08 && gap <= w * 0.25 && rails(bars, rim);
}
function rails(rows: Uint16Array, rim: number) {
  let last = -rows.length,
    count = 0;
  for (let y = 0; y < rows.length; y++) {
    if (rows[y] < 0.75 * rim || y - last < rows.length * 0.17) continue;
    last = y;
    count++;
  }
  return count >= 3;
}
function removed(m: ColumnInk, { data, area, rect: r }: PrintedPart) {
  let erased = 0;
  for (let i = 0; i < data.length; i++)
    if (data[i]) {
      const k = r.x + (i % r.w) + (r.y + Math.floor(i / r.w)) * m.w;
      erased += m.erased[k];
    }
  return erased >= 0.7 * area;
}
function hollow(q: PrintedPart, d: number) {
  const { rect: r, data, area } = q;
  if (
    Math.min(r.w, r.h) < 0.38 * d ||
    Math.max(r.w, r.h) > 0.8 * d ||
    area < 0.08 * d * d
  )
    return false;
  const x = r.w >> 1,
    y = r.h >> 1;
  const row = data.subarray(y * r.w, (y + 1) * r.w);
  const col = new Uint8Array(r.h);
  for (let i = 0; i < r.h; i++) col[i] = data[i * r.w + x];
  return !row[x] && hole(row) && hole(col);
}
function hole(line: Uint8Array) {
  const a = line.indexOf(1),
    b = line.lastIndexOf(1);
  return a >= 0 && a <= line.length / 4 && b >= 0.75 * line.length;
}
// Each half needs a separate cluster before the hollow letter. Small
// writing, a panel decoration alone or unrelated short dashes do not qualify.
function repeat(m: ColumnInk, parts: PrintedPart[]) {
  const { pitch: d, w, h } = m;
  const pairs = parts
    .filter((q) => hollow(q, d))
    .sort((a, b) => a.rect.y - b.rect.y);
  if (pairs.length !== 2) return;
  const [first, last] = pairs.map((q) => q.rect);
  if (
    Math.abs(first.x - last.x) > 0.2 * d ||
    Math.abs(last.y - first.y - h / 2) > 0.25 * d
  )
    return;
  const substantial = parts.filter(
    ({ rect: r, area }) =>
      r.x > 0 &&
      r.x + r.w < w &&
      area > 0.02 * d * d &&
      area < 0.08 * d * d &&
      area > r.w * 0.06 * d,
  );
  for (const [i, q] of pairs.entries()) {
    const row = substantial.filter(
      ({ rect: r }) => r.y >= (i * h) / 2 && r.y + r.h < q.rect.y,
    );
    if (row.length < 3 || !removed(m, q) || !row.every((p) => removed(m, p)))
      return;
  }
  return first;
}
function pieces(m: ColumnInk, parts: PrintedPart[], box: Rect) {
  const { w, h, pitch: d } = m;
  const marks = parts.filter(
    ({ rect: r, area }) =>
      r.w >= 0.08 * w && r.w > r.h * 1.7 && area <= 0.06 * d * r.w,
  );
  if (
    marks.length !== 5 ||
    !marks.every(
      (p) => p.rect.y >= 4 && p.rect.y + p.rect.h < h - 4 && removed(m, p),
    )
  )
    return;
  const sorted = marks.sort((a, b) => middle(a.rect) - middle(b.rect));
  const left = sorted.filter((q) => !q.rect.x),
    right = sorted.filter((q) => q.rect.x + q.rect.w === w);
  const inner = marks.find((q) => q.rect.x > 0 && q.rect.x + q.rect.w < w);
  if (left.length !== 2 || right.length !== 2 || !inner) return;
  const r = inner.rect;
  if (
    r.x <= box.x ||
    r.x + r.w >= box.x + box.w ||
    r.y <= box.y ||
    r.y + r.h >= box.y + box.h
  )
    return;
  const upper = [left[0], inner, right[0]],
    lower = [left[1], right[1]];
  if (
    lower.some((v) => v.rect.y < h / 2) ||
    upper.some((v) => v.rect.y + v.rect.h >= h / 2)
  )
    return;
  return { upper, lower };
}
export function preserveCrossingCurves(m: ColumnInk) {
  if (!pane(m)) return;
  const parts = captionParts(
    m.raw.map((v) => Number(v < 70)),
    m.w,
    m.h,
  );
  const box = repeat(m, parts);
  const lines = box && pieces(m, parts, box);
  if (!lines) return;
  const a = traceCurve(m, lines.upper),
    b = traceCurve(m, lines.lower);
  if (
    !a ||
    !b ||
    Math.abs(a.width - b.width) > 0.25 * Math.max(a.width, b.width)
  )
    return;
  paintCurve(m, a);
  paintCurve(m, b);
}

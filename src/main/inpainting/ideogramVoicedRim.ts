import type { PrintedPart } from "./ideogramManualColumn";
import type { StripeView } from "./ideogramStripeTrace";

type Row = {
  x: number;
  top: number;
  stroke: number;
  changed: number;
  dark: number;
};
type Edit = { index: number; shade: number };
const dark = (v: number) => v < 105;
// Top edge of the large, verified letter component. The original stroke
// must have both a bright rim and a dark vertical body.
function column(f: StripeView, q: PrintedPart, x: number) {
  const { pitch: d } = f,
    { rect: r, data } = q;
  if (x < r.x || x >= r.x + r.w) return;
  let y = 0;
  while (y < r.h && !data[x - r.x + y * r.w]) y++;
  const top = y + r.y,
    n = Math.ceil(0.17 * d);
  const limit = top + Math.ceil(d / 26);
  if (top < 3 || top > r.y + 0.18 * d || limit + n >= f.h) return;
  return body(f, x, top, limit, n);
}
function body(f: StripeView, x: number, top: number, limit: number, n: number) {
  const { w, raw } = f;
  const at = (v: number) => raw[x + v * w];
  let stroke = top;
  while (stroke <= limit && (!dark(at(stroke)) || !dark(at(stroke + 1))))
    stroke++;
  if (
    stroke > limit ||
    Math.max(at(stroke - 1), at(stroke - 2), at(stroke - 3)) < 222
  )
    return;
  return stem(f, x, top, stroke, n);
}
function stem(
  f: StripeView,
  x: number,
  top: number,
  stroke: number,
  n: number,
) {
  const { raw, on, filled, w } = f;
  const k = x + w * top;
  let ink = 0,
    changed = 0;
  for (let i = 0; i < n; i++) {
    const j = k + i * w;
    changed += Number(!!on[j] && Math.abs(raw[j] - filled[j]) >= 30);
    const p = j + w * (stroke - top);
    ink += Number(!!on[p] && dark(raw[p]));
  }
  return { x, top, stroke, changed, dark: ink };
}
function bars(f: StripeView, q: PrintedPart) {
  const runs: Row[][] = [];
  const n = Math.ceil(f.pitch * 0.17);
  for (let x = q.rect.x; x < q.rect.x + q.rect.w; x++) {
    const c = column(f, q, x);
    if (!c || c.dark < n / 2) continue;
    const current = runs.at(-1);
    if (!current || current[current.length - 1].x !== x - 1) runs.push([c]);
    else current.push(c);
  }
  return runs.filter((row) => row.length >= 0.065 * f.pitch);
}
function stable(a: Row[], d: number) {
  const heights = a.map((r) => r.stroke);
  return (
    a.length <= 0.2 * d &&
    Math.max(...heights) - Math.min(...heights) <= 2 &&
    a.every((r) => r.changed >= 3) &&
    a.reduce((sum, r) => sum + r.changed, 0) >= a.length * 0.035 * d
  );
}
function pair(f: StripeView, q: PrintedPart) {
  const [a, b, other] = bars(f, q);
  if (!a || !b || other || !stable(a, f.pitch) || !stable(b, f.pitch)) return;
  const wide = Math.max(a.length, b.length),
    small = Math.min(a.length, b.length);
  const gap = b[0].x - a[a.length - 1].x - 1;
  const rise = a[0].top - b[0].top;
  if (
    small < 0.67 * wide ||
    gap < 2 ||
    gap >= small ||
    rise < small / 4 ||
    rise > wide * 1.5
  )
    return;
  return [a, b];
}
// Read the nearest intact sample above and the already reconstructed one
// below. The second row also has to be a bright continuation of the rim.
function bright(v: number, before: number, inside: number, next: number) {
  return v >= 175 || (next >= 220 && before <= 128 && inside <= 100);
}
function spread(before: number, far: number, inside: number) {
  return before >= 180 &&
    before > far + 24 &&
    before > inside + 12 &&
    Math.abs(far - inside) < 128
    ? 2
    : 1;
}
function marks(f: StripeView, c: Row) {
  const { raw, on, filled, w } = f;
  const k = c.x + (c.top - 1) * w;
  if (c.stroke - c.top >= 4 || on[k] || on[k - w] || on[k - 2 * w]) return;
  const v = raw[k],
    before = raw[k - w],
    far = raw[k - 2 * w],
    inside = filled[k + w];
  if (v < Math.max(before, inside) + 12) return;
  if (!bright(v, before, inside, raw[k + w])) return;
  const depth = spread(before, far, inside);
  const base = raw[k - w * depth],
    out: Edit[] = [];
  for (let d = depth; d > 0; d--) {
    const index = k - (d - 1) * w,
      shade = Math.round((base * d + inside * (depth + 1 - d)) / (depth + 1));
    out.push({ index, shade });
  }
  return out;
}
// Test each row and the two together. Intervening dark pixels
// can separate a thin horizontal rule from a second highlight.
function highlight(above: number, a: number, b: number, below: number) {
  const peak = Math.max(a, b);
  const contrast = Math.max(
    a - Math.max(above, b),
    b - Math.max(a, below),
    peak - Math.max(above, below),
  );
  return peak >= 180 && contrast >= 20;
}
// A highlight extending past the cap may be part of the drawing.
function crosses(f: StripeView, c: Row, sign: number) {
  const { w, raw, on } = f;
  for (let d = 2; d <= 3; d++) {
    const x = c.x + d * sign,
      i = x + (c.top - 1) * w;
    if (
      x < 0 ||
      x >= w ||
      on[i] ||
      !highlight(raw[i - 2 * w], raw[i - w], raw[i], raw[i + w])
    )
      return false;
  }
  return true;
}
function line(f: StripeView, q: PrintedPart, bar: Row[]) {
  const first = bar[0],
    end = bar[bar.length - 1];
  if (crosses(f, first, -1) || crosses(f, end, 1)) return;
  const pending: Edit[][] = [];
  for (let x = first.x - 1; x <= end.x + 1; x++) {
    const c = column(f, q, x);
    const values =
      c && Math.abs(c.top - first.top) <= 1 ? marks(f, c) : undefined;
    pending.push(values ?? []);
  }
  const result: Edit[] = [];
  for (let i = 0; i < pending.length;) {
    const start = i;
    while (pending[i]?.length) i++;
    if (i - start >= 3) result.push(...pending.slice(start, i).flat());
    i++;
  }
  if (result.length >= bar.length / 2) return result;
}
export function voiceRim(f: StripeView, upper: PrintedPart, reading: string) {
  if (!reading.normalize("NFKD").trim().endsWith("\u3099")) return;
  const twin = pair(f, upper);
  if (!twin) return;
  const [a, b] = twin.map((t) => line(f, upper, t));
  if (a && b) return [...a, ...b];
}

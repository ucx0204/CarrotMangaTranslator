import { captionParts } from "./ideogramSoundTip";
import { median } from "./qwenSoundRim";
import type { PrintedPart } from "./ideogramManualColumn";

type Stripe = { t: number; low: number; high: number };
type Piece = { rect: PrintedPart["rect"]; rows: Stripe[] };
export type StripeView = {
  w: number;
  h: number;
  pitch: number;
  raw: Uint8Array;
  on: Uint8Array;
  filled: Uint8Array;
};
type Match = { head: Stripe; middle: Stripe; tail: Stripe };
type Tones = { ink: number; paper: number };
type Segment = Tones & { left: Stripe; right: Stripe; curve: boolean };
type Write = { index: number; shade: number };

function longest(values: number[], t: number) {
  let len = 0,
    best = 0,
    high = 0;
  for (const [i, z] of values.entries()) {
    len = values[i - 1] === z + 2 ? len + 1 : 1;
    if (len > best) {
      best = len;
      high = z + 2 * len - 2;
    }
  }
  return { t, low: high - 2 * best + 2, high };
}
// On a rising diagonal t=x+y the visible section of the stripe
// occupies consecutive samples of z=y-x, spaced two units apart.
function piece({ data, rect: r }: PrintedPart): Piece {
  const cross = Array.from({ length: r.w + r.h - 1 }, (): number[] => []);
  for (let x = 0; x < r.w; x++)
    for (let y = 0; y < r.h; y++)
      if (data[y * r.w + x]) cross[x + y].push(y + r.y - x - r.x);
  const rows = cross.flatMap((v, k) =>
    v.length ? [longest(v, k + r.x + r.y)] : [],
  );
  return { rect: r, rows };
}
function anchor(rows: Stripe[], t: number) {
  const low = median(rows.map((v) => v.low)) - 1,
    high = median(rows.map((v) => v.high)) + 1;
  const consistent = rows.filter(
    (v) =>
      Math.abs(v.high + v.low - (high + low)) <= 0.5 * (high - low) &&
      v.high - v.low + 2 >= 0.6 * (high - low),
  );
  if (consistent.length < 0.7 * rows.length) return;
  return { low, high, t };
}
function spaced(a: Piece, b: Piece, pitch: number) {
  const p = a.rect,
    q = b.rect;
  const d = b.rows[0].t - a.rows[a.rows.length - 1].t;
  return p.x < q.x && p.y < q.y && d >= 0.06 * pitch && d <= 0.35 * pitch;
}
const band = (v: Stripe) => v.high - v.low;
function measure(d: number, a: Piece, b: Piece, c: Piece): Match | undefined {
  const n = Math.ceil(0.16 * d);
  const head = anchor(
    a.rows.slice(-n),
    a.rows[a.rows.length - 1].t - Math.floor(n / 5),
  );
  const middle = anchor(b.rows, b.rows[Math.floor(b.rows.length / 2)].t);
  const tail = anchor(
    c.rows.slice(0, Math.ceil(n / 2)),
    c.rows[0].t + Math.floor(n / 5),
  );
  if (!head || !middle || !tail || a.rows.length < n || c.rows.length < n / 2)
    return;
  if (!aligned(head, middle, d) || !tapered(middle, tail, c, n)) return;
  return { head, middle, tail };
}
function aligned(head: Stripe, middle: Stripe, d: number) {
  if (
    band(head) < d / 16 ||
    band(head) > d / 5 ||
    band(middle) < 0.75 * band(head) ||
    band(middle) > 1.5 * band(head)
  )
    return;
  if (
    Math.abs(head.high - middle.high) > 0.25 * band(head) ||
    Math.abs(head.low - middle.low) > 0.5 * band(head)
  )
    return;
  return true;
}
function tapered(middle: Stripe, tail: Stripe, c: Piece, n: number) {
  if (band(tail) < 0.25 * band(middle) || band(tail) > 0.75 * band(middle))
    return;
  if (
    tail.high <= middle.high ||
    tail.high - middle.high > 0.5 * band(middle) ||
    tail.low - middle.low > 0.5 * (tail.t - middle.t)
  )
    return;
  const last = c.rows.slice(-Math.floor(n / 3));
  if (
    median(last.map((v) => v.high)) <= tail.high + 1 ||
    median(last.map((v) => v.high - v.low)) >= band(tail)
  )
    return;
  return true;
}
function darkBank(f: StripeView, row: Stripe) {
  const { t, high } = row;
  for (let d = 2; d <= 6; d += 2) {
    const x = (t - high - d) / 2,
      y = t - x,
      k = y * f.w + x;
    if (x >= 0 && y < f.h && !f.on[k] && f.raw[k] < 150) return f.raw[k];
  }
}
function bank(f: StripeView, rows: Stripe[]) {
  const ink = rows
    .map((row) => darkBank(f, row))
    .filter((v) => v !== undefined);
  if (ink.length < rows.length / 2) return;
  const shade = median(ink);
  if (median(ink.map((v) => Math.abs(v - shade))) < 10) return;
  const paper = rows.map(({ t, low, high }) => {
    const x = Math.round((t - (low + high) / 2) / 2);
    return f.raw[x + (t - x) * f.w];
  });
  return { ink: shade, paper: median(paper) };
}
// One straight section, an opening between strokes, and a narrowing
// continuation must all have visible paper and a textured dark edge.
function joined(f: StripeView, a: Piece, b: Piece, c: Piece) {
  const n = Math.ceil(0.16 * f.pitch);
  const head = bank(f, a.rows.slice(-n)),
    mid = bank(f, b.rows),
    tail = bank(f, c.rows);
  if (!head || !mid || !tail) return;
  const m = measure(f.pitch, a, b, c);
  if (m)
    return {
      ...m,
      ink: median([head.ink, mid.ink, tail.ink]),
      paper: median([head.paper, mid.paper, tail.paper]),
    };
}
function matchStripe(f: StripeView) {
  const { w, h, raw, on, pitch: d } = f;
  const marks = captionParts(
    raw.map((v, k) => Number(!on[k] && v >= 224)),
    w,
    h,
  ).filter(
    (q) =>
      q.rect.y > h * 0.33 &&
      q.rect.x > 0 &&
      q.rect.x + q.rect.w < w &&
      q.area >= 0.003 * d * d &&
      q.area <= 0.04 * d * d,
  );
  if (marks.length > 20) return;
  const parts = marks.map(piece);
  const found: (Match & Tones)[] = [];
  for (const b of parts) {
    if (b.rect.y < h / 2 || b.rect.h > 0.25 * d || b.rect.w > 0.25 * d)
      continue;
    const a = parts.filter((v) => spaced(v, b, d)),
      c = parts.filter((v) => spaced(b, v, d));
    for (const first of a) {
      const candidates = c.map((last) => joined(f, first, b, last));
      found.push(...candidates.filter((m) => m !== undefined));
    }
  }
  if (found.length === 1) return found[0];
}
function at(s: Segment, t: number) {
  const { left: a, right: b, curve } = s;
  const u = (t - a.t) / (b.t - a.t);
  const ease = curve ? 0.5 * u * u * (3 - u) : u;
  return {
    t,
    low: a.low + (b.low - a.low) * ease,
    high: a.high + (b.high - a.high) * ease,
  };
}
const clamp = (v: number) => Math.max(0, Math.min(1, v));
function paint(f: StripeView, row: Stripe, writes: Write[], tones: Tones) {
  const { t, low, high } = row;
  for (
    let x = Math.floor((t - high - 2) / 2);
    x <= Math.ceil((t - low + 5) / 2);
    x++
  ) {
    const z = t - 2 * x,
      y = t - x,
      index = x + f.w * y;
    if (x < 0 || x >= f.w || y < 0 || y >= f.h || !f.on[index]) continue;
    const light = Math.min(
      clamp((z - low + 1.8) / 3.6),
      clamp((high - z + 1.8) / 3.6),
    );
    const dark = clamp(1 - Math.abs(z - low + 2.1) / 2.7);
    const v = f.filled[index];
    const base = v * (1 - dark) + Math.min(tones.ink, v) * dark;
    const shade = Math.round(
      base * (1 - light) + Math.max(tones.paper, base) * light,
    );
    if (shade !== v) writes.push({ index, shade });
  }
}
function onPage(f: StripeView, x: number, y: number) {
  return x >= 0 && x < f.w && y >= 0 && y < f.h;
}
// A single uninterrupted masked interval must cross each segment.
// The visible anchors and all pixels outside the owner stay untouched.
function segment(f: StripeView, s: Segment, writes: Write[]) {
  const { w, on, raw, filled, pitch: d } = f;
  let gap = 0,
    last = -1,
    ink = 0,
    covered = 0;
  const first = s.curve ? s.left.t + 1 : s.left.t;
  for (let t = first; t <= s.right.t; t++) {
    const row = at(s, t);
    const x = Math.round((t - (row.low + row.high) / 2) / 2),
      y = t - x,
      k = x + w * y;
    if (!onPage(f, x, y)) return false;
    if (!on[k]) {
      if (raw[k] < 205) return false;
    } else {
      if (gap && t !== last + 1) return false;
      gap++;
      last = t;
      ink += Number(raw[k] < 155);
      covered += Number(filled[k] < 165);
    }
    paint(f, row, writes, s);
  }
  return (
    gap >= 0.08 * d && gap <= 0.4 * d && ink > 0.5 * gap && covered > 0.85 * gap
  );
}
export function stripePatches(f: StripeView) {
  const match = matchStripe(f);
  if (!match) return;
  const { head, middle, tail, ...tones } = match;
  const writes: Write[] = [];
  if (
    segment(f, { ...tones, left: head, right: middle, curve: false }, writes) &&
    segment(f, { ...tones, left: middle, right: tail, curve: true }, writes)
  )
    return writes;
}

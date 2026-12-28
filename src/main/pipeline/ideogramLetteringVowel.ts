export type Channel = {
  top: number;
  bottom: number;
  width: number;
  tip?: number;
  left: (row: number) => number;
};
export type Counter = {
  l: number;
  r: number;
  t: number;
  b: number;
  x: number;
  y: number;
  w: number;
  h: number;
  fill: number;
};

export function profile({ pixels, w }: { pixels: Uint8Array; w: number }) {
  const ink = (x: number, y: number) =>
    pixels[Math.floor(y) * w + Math.floor(x)] >= 128;
  function edge(x: number, y: number, dx: number, dy: number) {
    x = Math.floor(x);
    y = Math.floor(y);
    while (ink(x, y)) {
      x += dx;
      y += dy;
    }
    return dx ? x + Number(dx < 0) : y + Number(dy < 0);
  }
  function edgeAt(l: number, x: number, row: number) {
    let start = l;
    while (start < x && !ink(start, row)) start++;
    const i = row * w + start;
    return start + 1 - (pixels[i - 1] + pixels[i]) / 255;
  }
  return {
    ink,
    edgeAt,
    l: (x: number, y: number) => edge(x, y, -1, 0),
    r: (x: number, y: number) => edge(x, y, 1, 0),
    t: (x: number, y: number) => edge(x, y, 0, -1),
    b: (x: number, y: number) => edge(x, y, 0, 1),
  };
}
export type Profile = ReturnType<typeof profile>;

// A pair of branches touching ㅇ encloses a second, narrow counter.
// Its own boundaries determine both tips. Reflect the opposite curve of
// the ring so a vertical slice cannot flatten its side or erase a tip.
function paired(c: Counter, v: Counter, unit: number) {
  return (
    v.l > c.r &&
    v.r - c.l <= unit * 0.56 &&
    c.w >= 15 &&
    c.w >= unit * 0.17 &&
    c.w <= unit * 0.37 &&
    v.w >= 5 &&
    v.w <= c.w * 0.6 &&
    Math.abs(c.y - v.y) <= c.h * 0.12 &&
    v.h >= c.h * 0.49 &&
    v.h <= c.h * 1.08 &&
    v.fill >= 0.65
  );
}
export function vowelOpening(
  d: Profile,
  c: Counter,
  v: Counter | undefined,
  unit: number,
): Channel | undefined {
  if (!v || c.fill < 0.62 || !paired(c, v, unit)) return;
  const l = d.l(c.l - 1, c.y),
    r = d.r(c.r, c.y),
    stem = d.r(v.r, c.y),
    pen = stem - v.r;
  if (
    pen < 6 ||
    pen > unit * 0.19 ||
    Math.abs(c.l - l - pen) > pen * 0.36 ||
    Math.abs(r - c.r - pen) > pen * 0.36
  )
    return;
  if (!branches(d, c, v, stem, pen)) return;
  const top = d.t(v.x, v.t - 1) - 1,
    bottom = d.b(v.x, v.b) + 2;
  return curved(d, c, v, { top, bottom, pen, l, r });
}
function branches(
  d: Profile,
  c: Counter,
  v: Counter,
  stem: number,
  pen: number,
) {
  if (
    d.b(v.r + 1, c.y) - d.t(v.r + 1, c.y) < c.h * 2 ||
    !d.ink(stem + pen, c.y) ||
    d.ink(stem + pen * 0.3, c.y)
  )
    return false;
  const upper = v.t - d.t(v.x, v.t - 1),
    lower = d.b(v.x, v.b) - v.b;
  return (
    Math.min(upper, lower) >= pen * 0.45 &&
    Math.max(upper, lower) <= pen * 1.6 &&
    Math.min(d.r(c.r, v.t - 2), d.r(c.r, v.b + 1)) >= stem - 1
  );
}
function curved(
  d: Profile,
  c: Counter,
  v: Counter,
  {
    top,
    bottom,
    pen,
    l,
    r,
  }: { top: number; bottom: number; pen: number; l: number; r: number },
) {
  const width = pen * 0.28;
  function edge(j: number) {
    let x = l;
    while (x < c.x && !d.ink(x, j)) x++;
    return x;
  }
  const left = (j: number) =>
    l + r - pen * 0.1 - (edge(j - 1) + edge(j) * 2 + edge(j + 1)) * 0.25;
  for (let j = top; j < bottom; j++) {
    if (!d.ink(c.l - 2, j) && !d.ink(c.x, j)) return;
    if (left(j) < c.r - pen * 0.5) return;
    if ((j < v.t || j >= v.b) && left(j) + width > v.r - pen * 0.55) return;
  }
  return { top, bottom, width, left };
}
// In the automatic heavy face, verify a tall stem and two broad
// branches enclosing a nearly square second counter.
function compactPair(c: Counter, v: Counter, unit: number) {
  return (
    c.w >= unit * 0.07 &&
    c.w <= unit * 0.21 &&
    c.h > c.w * 1.35 &&
    c.fill > 0.74 &&
    v.w >= c.w * 0.55 &&
    v.w <= c.w * 1.45 &&
    Math.abs(c.y - v.y) < c.h * 0.14 &&
    v.h > c.h * 0.28 &&
    v.h < c.h * 0.75 &&
    v.fill >= 0.82
  );
}
function branchSpan(
  d: Profile,
  c: Counter,
  v: Counter,
  stem: number,
  pen: number,
) {
  const t = d.t(v.x, v.t - 1),
    b = d.b(v.x, v.b);
  if (
    Math.min(v.t - t, b - v.b) < pen * 0.54 ||
    Math.max(v.t - t, b - v.b) > pen * 1.48
  )
    return;
  if (Math.min(d.r(c.r, v.t - 2), d.r(c.r, v.b + 1)) < stem - 1) return;
  if (d.t(v.r + 2, v.y) >= t || d.b(v.r + 2, v.y) <= b) return;
  return { top: t - 2, bottom: b + 2 };
}
export function compactOpening(
  d: Profile,
  c: Counter,
  v: Counter | undefined,
  unit: number,
): Channel | undefined {
  if (!v || !compactPair(c, v, unit)) return;
  const l = d.l(c.l - 1, c.y),
    r = d.r(c.r, c.y),
    stem = d.r(v.r, c.y),
    pen = stem - v.r;
  if (
    r !== v.l ||
    pen < 12 ||
    pen > unit * 0.24 ||
    Math.max(Math.abs(c.l - l - pen), Math.abs(r - c.r - pen)) > pen * 0.22
  )
    return;
  const span = branchSpan(d, c, v, stem, pen);
  if (!span) return;
  // Reflect the actual antialiased outside of the ring. Keep both
  // branch tips on one vertical line and retain at least a third of a stem.
  const width = pen * 0.2,
    tip = r + width;
  if (tip > v.r - pen * 0.35) return;
  const left = (row: number) => l + r - d.edgeAt(l, c.x, row);
  for (let j = span.top; j < span.bottom; j++) {
    const edge = left(j);
    if (edge < c.r + pen * 0.32 || edge > tip - width * 0.6) return;
  }
  return { ...span, width, left, tip };
}

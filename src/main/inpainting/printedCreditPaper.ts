import { distanceToMask } from "./pageMaskComposite";
import { hasPairedCreatorCredit } from "./qwenCreatorCaption";
import type { maskComponents } from "./rasterMasks";
import type { PixelRect } from "./maskGeometry";
type Sheet = { bitmap: Buffer; stride: number; bounds: PixelRect };
type Strip = { x: number; y: number; w: number; h: number; unit: number };
type Mask = { data: Uint8Array; pixels: Uint8Array };
type Parts = typeof maskComponents;
type Tone = number[];
type Band = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  reading: number;
};
type Sample = ReturnType<typeof sample>;
function sample(sheet: Sheet, strip: Strip) {
  const { stride, bounds } = sheet,
    { x, y } = strip;
  return (i: number, j: number) =>
    4 * ((j + y + bounds.y) * stride + i + x + bounds.x);
}
function delta(a: Tone, b: Tone) {
  return Math.max(
    Math.abs(a[0] - b[0]),
    Math.abs(a[1] - b[1]),
    Math.abs(a[2] - b[2]),
  );
}
// Follow coloured bands at a slant. The ordering must be the same on both
// sides of the erased area. A vertical blend alone leaves two ghost edges.
function transport(a: Tone[], b: Tone[], reach: number) {
  const n = a.length;
  const score = new Float32Array(n * n).fill(Infinity),
    step = new Int8Array(n * n);
  score[0] = 0;
  for (let y = 0; y < n; y++) {
    const end = Math.min(n, y + reach + 1);
    for (let x = Math.max(0, y - reach); x < end; x++) {
      const i = x + y * n;
      if (!i) continue;
      const diagonal = x && y ? score[i - n - 1] : Infinity,
        left = x ? score[i - 1] + 8 : Infinity,
        up = y ? score[i - n] + 8 : Infinity;
      const best = Math.min(diagonal, left, up);
      step[i] = best === diagonal ? 0 : best === left ? -1 : 1;
      score[i] = best + delta(a[x], b[y]) + 0.12 * Math.abs(x - y);
    }
  }
  return trace(step, a, b);
}
function trace(step: Int8Array, a: Tone[], b: Tone[]) {
  const n = a.length,
    path = [];
  let x = n - 1,
    y = n - 1,
    error = 0,
    lost = 0;
  while (true) {
    path.push({ x, y });
    const d = delta(a[x], b[y]);
    error += d;
    lost += Number(d > 48);
    if (!x && !y) break;
    const turn = step[x + y * n];
    if (turn !== 1) x--;
    if (turn !== -1) y--;
  }
  if (error <= 16 * path.length && lost <= path.length * 0.12)
    return path.reverse();
}
function row(line: Band, r: PixelRect) {
  line.left = Math.min(line.left, r.x);
  line.top = Math.min(line.top, r.y);
  line.right = Math.max(line.right, r.x + r.w);
  line.bottom = Math.max(line.bottom, r.y + r.h);
  line.reading++;
}
function rows(parts: Parts, ink: Uint8Array, { w, h, unit }: Strip) {
  const glyphs = parts(ink, w, h, Math.max(3, Math.round(unit * unit * 0.003)));
  const lines: Band[] = [];
  for (const { rect: r, area } of glyphs.sort((a, b) => a.rect.y - b.rect.y)) {
    if (r.h > unit * 1.15 || r.w > unit * 1.8 || area > unit * unit * 0.48)
      return;
    const last = lines.at(-1);
    if (!last || r.y > last.bottom + unit * 0.13)
      lines.push({ left: w, top: h, right: 0, bottom: 0, reading: 0 });
    row(lines[lines.length - 1], r);
  }
  if (lines.length < 2 || lines.length > 3) return;
  return coverage(lines, w, unit);
}
function coverage(lines: Band[], w: number, unit: number) {
  for (const l of lines) {
    if (
      l.reading < 5 ||
      l.left < unit * 0.26 ||
      l.right > w - unit * 0.26 ||
      l.right - l.left < 0.57 * w ||
      l.bottom - l.top < unit * 0.44 ||
      l.bottom - l.top > unit * 1.12
    )
      return;
  }
  const min = Math.min(...lines.map((l) => l.left)),
    max = Math.max(...lines.map((l) => l.right));
  if (lines.some((l) => Math.max(l.left - min, max - l.right) > unit * 0.42))
    return;
  return {
    top: lines[0].top,
    bottom: lines[lines.length - 1].bottom,
    min,
    max,
  };
}
function smooth(p: Buffer, at: Sample, start: number, end: number, y: number) {
  const bank: Tone[] = [];
  let jumps = 0;
  for (let x = start; x <= end; x++) {
    const q = at(x, y),
      tone = [...p.subarray(q, q + 3)];
    if (bank.length && delta(tone, bank[bank.length - 1]) > 20) jumps++;
    if (Math.min(...tone) > 230 || Math.max(...tone) < 160) return;
    bank.push(tone);
  }
  if (jumps <= bank.length * 0.06) return bank;
}
function axes(p: Buffer, at: Sample, { w, h }: Strip) {
  const channels = [0, 1, 2].filter((c) => {
    let dark = 0;
    for (let x = 0; x < w; x++) {
      if (Math.min(p[at(x, 2) + c], p[at(x, h - 3) + c]) < 167) dark++;
    }
    return dark < w * 0.01;
  });
  if (channels.length === 2) return channels;
}
function printing(s: Sheet, strip: Strip, at: Sample, parts: Parts) {
  const { bitmap: p } = s,
    { w, h } = strip;
  const c = axes(p, at, strip);
  if (!c) return;
  const ink = new Uint8Array(w * h);
  let white = 0,
    dark = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = at(x, y);
      if (Math.min(p[i + c[0]], p[i + c[1]]) < 156) {
        ink[y * w + x] = 1;
        dark++;
      }
      if (Math.min(p[i], p[i + 1], p[i + 2]) > 230) white++;
    }
  if (
    dark < 0.035 * ink.length ||
    dark > 0.17 * ink.length ||
    white < dark * 0.75 ||
    white > 0.47 * ink.length
  )
    return;
  const lines = rows(parts, ink, strip);
  if (lines) return { ...lines, ink };
}
function mix(a: number, b: number, t: number) {
  return a + (b - a) * t;
}
function paint(
  patch: Mask,
  s: Sheet,
  r: Strip,
  top: number,
  bottom: number,
  left: number,
  a: Tone[],
  b: Tone[],
  path: NonNullable<ReturnType<typeof transport>>,
  limit: Float32Array,
) {
  const { bitmap: p, stride, bounds } = s;
  const edge = Math.max(3, 0.12 * r.unit);
  for (let y = top + 1; y < bottom; y++) {
    const t = (y - top) / (bottom - top);
    const depth = (u: { x: number; y: number }) => mix(u.x, u.y, t);
    let j = 1;
    for (let x = 1; x < a.length - 1; x++) {
      while (depth(path[j]) < x) j++;
      const padding = 0.75 * r.unit - limit[y * r.w + x + left];
      if (padding <= 0) continue;
      const prev = path[j - 1],
        next = path[j];
      const span = depth(next) - depth(prev);
      const f = (x - depth(prev)) / span;
      const gain = Math.min(
        1,
        padding / (0.39 * r.unit),
        Math.min(y - top, bottom - y, x, a.length - 1 - x) / edge,
      );
      const i = (y + r.y) * bounds.w + x + r.x + left;
      const k = 4 * ((y + r.y + bounds.y) * stride + r.x + x + left + bounds.x);
      let change = false;
      for (let c = 0; c < 3; c++) {
        const tone = mix(
          mix(a[prev.x][c], b[prev.y][c], t),
          mix(a[next.x][c], b[next.y][c], t),
          f,
        );
        const value = Math.round(mix(p[k + c], tone, gain));
        patch.pixels[3 * i + c] = value;
        change ||= value !== p[k + c];
      }
      patch.data[i] = Number(change);
    }
  }
}
export function finishPrintedCredits(
  patch: Mask,
  s: Sheet,
  band: PixelRect,
  unit: number,
  parts: Parts,
  source?: string,
) {
  if (!source?.split(/\r?\n/u).some(hasPairedCreatorCredit)) return;
  const r = strip(s, band, unit);
  if (!r) return;
  const { w, h } = r;
  const at = sample(s, r),
    line = printing(s, r, at, parts);
  if (!line) return;
  const pad = Math.floor(0.31 * unit),
    t = line.top - pad,
    b = line.bottom + pad;
  if (t < 2 || b > h - 2) return;
  const left = Math.max(0, line.min - pad * 2);
  const right = Math.min(w - 1, line.max + pad * 2);
  const a = smooth(s.bitmap, at, left, right, t),
    z = smooth(s.bitmap, at, left, right, b);
  if (!a || !z) return;
  const path = transport(a, z, Math.round(0.47 * (b - t)));
  if (path) {
    const limit = distanceToMask(line.ink, w, h);
    paint(patch, s, r, t, b, left, a, z, path, limit);
  }
}
function strip(s: Sheet, band: PixelRect, unit: number) {
  const x = Math.max(0, band.x - Math.round(0.4 * band.w)),
    y = band.y + band.h + Math.round(0.2 * unit),
    w = Math.min(s.bounds.w, band.x + band.w + Math.round(0.6 * unit)) - x,
    h = s.bounds.h - y - Math.round(0.14 * unit);
  const r = { x, y, w, h, unit };
  if (w > 740 || unit < 19 || h < unit * 1.9 || h > unit * 4.2 || w < 2 * h)
    return;
  return r;
}

import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import type {
  PixelRect as Rect,
  expandRect,
  pointInRect,
} from "./maskGeometry";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { nativeInkSampler } from "./ideogramSoundTip";
import { median } from "./qwenSoundRim";

import {
  penRim,
  type PenField as Field,
  type PenTip as Tip,
} from "./ideogramPenRim";

export type PenGeometry = {
  expandRect: typeof expandRect;
  pointInRect: typeof pointInRect;
};
type Ridge = { center: number; mass: number };
export type IdeogramPenGap = {
  step: number;
  centers: number[];
  extra: number[];
  mass: number;
};

function ridge(f: Field, x: number, y: number): Ridge | undefined {
  const { gray: g, across: d } = f;
  if (y < 3 || y >= f.rows - 3) return;
  const i = f.index(x, y),
    v = g[i];
  if (f.detected(i) || v >= 170 || v >= g[i - d] || v > g[i + d]) return;
  const lo = Math.max(g[i - 2 * d], g[i - 3 * d]);
  const hi = Math.max(g[i + 2 * d], g[i + 3 * d]);
  if (Math.min(lo, hi) < Math.max(178, v + 65)) return;
  const a = Math.max(0, lo - g[i - d] - 8);
  const b = Math.max(0, hi - g[i + d] - 8);
  const mass = Math.max(lo, hi) - v - 8 + a + b;
  return { center: y + (b - a) / mass, mass };
}

function follow(f: Field, x: number, center: number) {
  const n = Math.round(center);
  let hit;
  for (let j = n - 2; j <= n + 2; j++) {
    const p = ridge(f, x, j);
    if (!p || Math.abs(p.center - center) >= 1.4) continue;
    if (hit) return;
    hit = p;
  }
  return hit;
}

function fit(trace: Ridge[], x: number, sign: number) {
  const n = trace.length,
    t = (n - 1) / 2;
  const mean = trace.reduce((sum, p) => sum + p.center, 0) / n;
  let ss = 0,
    sy = 0;
  for (let j = 0; j < n; j++) {
    ss += (j - t) ** 2;
    sy += (j - t) * (trace[j].center - mean);
  }
  const d = sy / ss,
    center = mean - t * d;
  const noisy = trace.filter(
    (p, j) => Math.abs(p.center - center - d * j) > 0.4,
  );
  if (
    noisy.length > Math.floor(n / 5) ||
    Math.abs(d) > 1.04 ||
    Math.abs(trace[0].center - center) > 0.75
  )
    return;
  return {
    center,
    x,
    sign,
    length: n,
    slope: -sign * d,
    mass: median(trace.map((p) => p.mass)),
  };
}

function tip(f: Field, x: number, first: Ridge, sign: number) {
  if (follow(f, x + sign, first.center)) return;
  const trace = [first];
  for (let j = 1; j < (f.rim ? 8 : 10); j++) {
    const p = follow(f, x - j * sign, trace[j - 1].center);
    if (!p) break;
    trace.push(p);
  }
  if (trace.length >= 5) return fit(trace, x, sign);
}

function inspectRidge(f: Field, x: number, y: number, ends: Tip[]) {
  const p = ridge(f, x, y);
  if (!p) return;
  for (const sign of [-1, 1]) {
    if (
      !f.owned(f.index(x + sign * 4, y)) &&
      !f.owned(f.index(x + sign * 2, y))
    )
      continue;
    const hit = tip(f, x, p, sign);
    if (hit) ends.push(hit);
  }
}

function tips(f: Field) {
  const ends: Tip[] = [];
  for (let x = 9; x < f.cols - 9; x++) {
    for (let y = 3; y < f.rows - 3; y++) {
      if (f.gray[f.index(x, y)] < 170) inspectRidge(f, x, y, ends);
    }
    if (ends.length > 96) return [];
  }
  return ends;
}
function aligns(a: Tip, b: Tip) {
  const gap = b.x - a.x;
  if (gap < 12 || gap > 42 || Math.max(a.length, b.length) < 8) return false;
  const slope = (b.center - a.center) / gap;
  return (
    Math.max(Math.abs(a.slope - slope), Math.abs(b.slope - slope)) < 0.15 &&
    Math.max(a.mass, b.mass) < 1.95 * Math.min(a.mass, b.mass)
  );
}
// The interruption must be a single detected black stroke, with its
// opaque white keyline still visible on each side in the original.
function occluded(f: Field, path: number[]) {
  const black = (i: number) =>
    f.gray[i] < 96 && f.core(i) && f.owned(i) && f.detected(i);
  const first = path.findIndex(black);
  const last = path.length - 1 - [...path].reverse().findIndex(black);
  const n = path.length - 1 - last;
  if (Math.min(first, n) < 4 || Math.max(first, n) > 11 || last - first < 5)
    return false;
  if (!path.slice(first, last + 1).every(black)) return false;
  const rim = (a: number, b: number) => {
    const p = path[a],
      q = path[b];
    return (
      f.owned(p) &&
      f.owned(q) &&
      Math.min(f.gray[p], f.gray[q]) >= 175 &&
      f.gray[p] + f.gray[q] >= 425
    );
  };
  return rim(first - 2, first - 3) && rim(last + 2, last + 3);
}

function include(f: Field, i: number, extra: number[], end = false) {
  for (const d of [-1, 0, 1]) {
    if (end && !d) continue;
    const p = i + d * f.across;
    if (!f.owned(p) && !f.core(p) && f.gray[p] >= (end ? 195 : 178))
      extra.push(f.page(p));
  }
}

function bridge(f: Field, a: Tip, b: Tip) {
  const slope = (b.center - a.center) / (b.x - a.x);
  const path = [];
  for (let x = a.x + 1; x < b.x; x++) {
    const y = Math.round(a.center + slope * (x - a.x));
    if (y < 3 || y >= f.rows - 3) return;
    path.push(f.index(x, y));
  }
  if (!occluded(f, path)) return;
  const extra: number[] = [];
  for (let j = 0; j < path.length; j++) {
    const i = path[j];
    if (f.owned(i)) continue;
    if (j >= 3 && path.length - j > 3) return;
    if (f.gray[i] < 178) return;
    include(f, i, extra);
  }
  if (!extra.length) return;
  for (const t of [a, b])
    include(f, f.index(t.x, Math.round(t.center)), extra, true);
  return {
    step: f.pageStep,
    centers: path.map(f.page),
    extra,
    mass: (a.mass + b.mass) / 2,
  };
}

function scan(f: Field) {
  const all = tips(f);
  const start = all.filter((t) => t.sign === 1);
  const end = all.filter((t) => t.sign === -1);
  const gaps: IdeogramPenGap[] = [];
  for (const a of start) {
    const matches = end.filter((b) => aligns(a, b));
    if (matches.length !== 1) continue;
    const b = matches[0];
    if (start.some((t) => t !== a && aligns(t, b))) continue;
    const gap = f.rim ? penRim(f, a, b, include) : bridge(f, a, b);
    if (gap) gaps.push(gap);
  }
  return gaps;
}

function monochrome(bitmap: Buffer, width: number, r: Rect) {
  const gray = new Uint8Array(r.w * r.h);
  let paper = 0;
  for (let y = 0; y < r.h; y++) {
    let p = 4 * ((r.y + y) * width + r.x);
    for (let x = 0; x < r.w; x++, p += 4) {
      const v = bitmap[p];
      if (bitmap[p + 3] !== 255 || v !== bitmap[p + 1] || v !== bitmap[p + 2])
        return;
      gray[y * r.w + x] = v;
      paper += Number(v >= 210);
    }
  }
  if (paper >= 0.42 * gray.length) return gray;
}

function hasOutline(core: Mask, owner: Mask) {
  const { x, y, w } = owner.bounds;
  const sample = nativeInkSampler(core);
  return owner.data.some(
    (v, i) => !!v && !sample(x + (i % w), y + Math.floor(i / w)),
  );
}
function crossesPanel(r: Rect, source?: KoharuTypographySegmentation) {
  // A real white gutter can interrupt aligned lines on neighbouring panels.
  return source?.detections.some(({ label, box: [l, t, x, y] }) => {
    if (label !== "panel") return false;
    const right = r.x + r.w + 4,
      end = r.y + r.h + 4,
      left = r.x - 4,
      top = r.y - 4;
    if (right < l || end < t || left > x || top > y) return false;
    return left < l || top < t || right > x || end > y;
  });
}

// Do not infer a missing line from one bank alone. The candidate contains
// only the pale margins next to two matching native pen ends, never text.
export function proposeIdeogramPen(
  image: {
    bitmap: Buffer;
    width: number;
    typographySegmentation?: KoharuTypographySegmentation;
  },
  r: Rect,
  plan: { compositeMask: Mask; modelMask: Mask },
  native: Mask,
  geometry: PenGeometry,
) {
  const { width, bitmap } = image;
  const { w, h } = r;
  if (w * h > 480000) return;
  if (crossesPanel(r, image.typographySegmentation)) return;
  // A first owner outside the model stencil could change which worker
  // fallback is eligible. Only extend an existing brush outline.
  if (!hasOutline(plan.modelMask, plan.compositeMask)) return;
  const read = (box: Rect, rim = false) => {
    const { w, h } = box;
    const gray = monochrome(bitmap, width, box);
    if (!gray) return;
    const at = (m: Mask) => {
      const sample = nativeInkSampler(m);
      return (i: number) =>
        !!sample(box.x + (i % w), box.y + Math.floor(i / w));
    };
    const field = {
      gray,
      rim,
      owned: at(plan.compositeMask),
      core: at(plan.modelMask),
      detected: at(native),
      page: (i: number) =>
        (box.y + Math.floor(i / w)) * width + box.x + (i % w),
    };

    const axes: Field[] = [
      {
        ...field,
        cols: h,
        rows: w,
        across: 1,
        pageStep: 1,
        index: (x, y) => x * w + y,
      },
      {
        ...field,
        cols: w,
        rows: h,
        across: w,
        pageStep: width,
        index: (x, y) => x + y * w,
      },
    ];
    return axes;
  };
  const axes = read(r);
  if (!axes) return;
  const gaps = axes.flatMap(scan),
    detected = axes[0].detected;
  const base = marks(gaps, detected, r, width);
  if (!base || gaps.length < 2) return base;
  // Read beyond the source edge only to check the direction of both ends.
  const padded = read(
    geometry.expandRect(r, width, bitmap.length / 4 / width, 12),
    true,
  );
  if (!padded) return base;
  const more = padded.flatMap(scan);
  if (more.length !== 1) return base;
  const inside = (i: number) =>
    geometry.pointInRect({ x: i % width, y: Math.floor(i / width) }, r);
  if (!more[0].centers.every(inside) || !more[0].extra.every(inside))
    return base;
  const extended = marks([...gaps, ...more], detected, r, width);
  return extended ? { ...extended, fallback: base } : base;
}
function marks(
  gaps: IdeogramPenGap[],
  detected: Field["detected"],
  r: Rect,
  width: number,
) {
  const { w, h } = r;
  if (!gaps.length || gaps.length > 16) return;
  // Dense screens and crossing pairs cannot identify a unique path.
  if (gaps.some((line) => crowded(gaps, line, width))) return;
  const claimed = new Set<number>();
  const data = new Uint8Array(w * h);
  for (const gap of gaps) {
    for (const i of gap.centers) {
      if (claimed.has(i)) return;
      claimed.add(i);
    }
    for (const i of gap.extra) {
      const p = (Math.floor(i / width) - r.y) * w + (i % width) - r.x;
      if (data[p] || detected(p)) return;
      data[p] = 1;
    }
  }
  return { gaps, mark: { bounds: r, data } };
}
function crowded(gaps: IdeogramPenGap[], line: IdeogramPenGap, width: number) {
  const mid = (g: IdeogramPenGap) => g.centers[g.centers.length >> 1];
  const i = mid(line);
  return (
    gaps.filter((g) => {
      if (g.step !== line.step) return false;
      const j = mid(g);
      return (
        Math.hypot(
          (i % width) - (j % width),
          Math.floor(i / width) - Math.floor(j / width),
        ) <= 14
      );
    }).length > 2
  );
}

function penMass(bitmap: Buffer, i: number, d: number) {
  const p = 4 * i;
  if (!neutral(bitmap, p)) return 0;
  const at = (offset: number) => bitmap[4 * (i + d * offset) + 1];
  const v = Math.min(at(-1), at(0), at(1));
  const lo = Math.max(at(-3), at(-2)),
    hi = Math.max(at(3), at(2));
  if (v >= 206 || Math.min(lo, hi) - v < 28) return 0;
  return (
    Math.max(0, lo - at(-1)) +
    Math.max(0, (lo + hi) / 2 - at(0)) +
    Math.max(0, hi - at(1))
  );
}

function confirmed(g: IdeogramPenGap, bitmap: Buffer) {
  const masses = g.centers.map((i) => penMass(bitmap, i, g.step));
  return (
    masses.every((v) => v > 0.28 * g.mass && v < 1.9 * g.mass) &&
    median(masses) > 0.49 * g.mass
  );
}

function neutral(pixels: Buffer, p: number) {
  const lo = Math.min(pixels[p], pixels[p + 1], pixels[p + 2]);
  const hi = Math.max(pixels[p], pixels[p + 1], pixels[p + 2]);
  return pixels[p + 3] === 255 && hi - lo <= 8;
}
function candidate(source: Buffer, pixels: Buffer, i: number) {
  const p = i * 4;
  return (
    neutral(pixels, p) &&
    Math.max(pixels[p], pixels[p + 1], pixels[p + 2]) <= source[p] - 12
  );
}

// The model must actually continue the same narrow pen across the full
// crossing. Withdraw unsupported additions before persisting the page mask.
export function finishIdeogramPen(
  gaps: IdeogramPenGap[],
  source: Buffer,
  result: Buffer,
  pageMask: Uint8Array,
) {
  for (const g of gaps) {
    const agreed = confirmed(g, result);
    for (const i of g.extra) {
      if (agreed && candidate(source, result, i)) continue;
      result.writeUInt32LE(source.readUInt32LE(i * 4), i * 4);
      pageMask[i] = 0;
    }
  }
}

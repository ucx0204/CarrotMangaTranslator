import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { maskComponents } from "./rasterMasks";
import { neutralCrop } from "./neutralBitmap";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { distanceToMask } from "./pageMaskComposite";

type Part = ReturnType<typeof maskComponents>[number];
type Input = {
  source: Buffer;
  result: Buffer;
  width: number;
  em: number;
  changed: Uint8Array;
  model: Mask;
  composite: Mask;
  limit: Mask;
};
type Scene = {
  gray: Uint8Array;
  active: Uint8Array;
  allowed: Uint8Array;
  core: Uint8Array;
  target: Uint8Array;
  w: number;
  h: number;
};
function eligible({ rect: r, area }: Part, s: Scene, em: number) {
  const z = r.w * r.h;
  return (
    area >= 94 &&
    area >= z * 0.27 &&
    area < z * 0.75 &&
    Math.min(r.w, r.h) > 11 &&
    Math.max(r.w, r.h) < 1.2 * em &&
    Math.min(r.x, r.y, s.w - r.x - r.w, s.h - r.y - r.h) >= 6
  );
}
function eachPixel(
  p: Part,
  s: Scene,
  draw: (i: number, x: number, y: number) => void,
) {
  const { rect: r } = p;
  for (let i = 0; i < p.data.length; i++)
    if (p.data[i]) {
      const x = i % r.w,
        y = Math.floor(i / r.w);
      draw((r.y + y) * s.w + r.x + x, x, y);
    }
}
// A sloped gray/white boundary must be visible on the original, free of
// detected ink. White islands in the middle of print do not prove a highlight.
function edgeTone(p: Part, s: Scene) {
  const { w, gray, active } = s;
  const neighbours = [-1, 1, w - 1, w, w + 1, -w - 1, -w, -w + 1];
  let xy = 0,
    xx = 0,
    yy = 0,
    n = 0,
    a = 0,
    b = 0,
    tone = 0;
  eachPixel(p, s, (i, x, y) => {
    tone += gray[i];
    if (
      !neighbours.some(
        (d) => !active[i + d] && gray[i + d] >= 145 && gray[i + d] < 222,
      )
    )
      return;
    n++;
    a += x;
    b += y;
    xx += x * x;
    yy += y * y;
    xy += x * y;
  });
  if (n < 11 || tone < 242 * p.area) return;
  const vx = xx / n - (a / n) ** 2,
    vy = yy / n - (b / n) ** 2,
    c = xy / n - (a * b) / (n * n);
  if (vx > 5 && vy > 5 && c * c > 0.83 * vx * vy)
    return Math.round(tone / p.area);
}
function gap(s: Scene, p: Part) {
  const { w, gray, active, allowed, core, target } = s;
  const m = new Uint8Array(w * s.h);
  const ends = new Int32Array(p.rect.w).fill(-1);
  let dark = 0,
    light = 0,
    near = 0,
    total = 0,
    unchanged = 0,
    min = 255,
    max = 0,
    invalid = false;
  eachPixel(p, s, (i, x) => {
    if (ends[x] >= 0) {
      for (let j = ends[x] + w; j < i; j += w) {
        if (!active[j] || !allowed[j]) invalid = true;
        total++;
        m[j] = 1;
        if (gray[j] < 150) dark++;
        if (gray[j] > 226) light++;
        if (core[j]) near++;
        if (Math.abs(target[j] - gray[j]) < 12) unchanged++;
        min = Math.min(min, target[j]);
        max = Math.max(max, target[j]);
      }
    }
    ends[x] = i;
  });
  if (
    invalid ||
    total < 0.15 * p.area ||
    total > 0.7 * p.area ||
    dark < 5 ||
    light < 0.61 * total ||
    near < 5 ||
    unchanged > 0.15 * total
  )
    return;
  if (min > 145 && max < 224 && max - min < 28) return m;
}
function blend(s: Scene, i: number, support: Float32Array) {
  let count = 0,
    n = 0;
  for (let dy = -3; dy <= 3; dy++)
    for (let dx = -3; dx <= 3; dx++) {
      if (dx * dx + dy * dy > 9) continue;
      count++;
      if (support[i + dx + dy * s.w] <= 1) n++;
    }
  return Math.max(0, Math.min(1, (n / count - 0.46) * 2.3 + 0.5));
}
function apply(s: Scene, p: Part, m: Uint8Array, tone: number, out: Input) {
  const { w, h, active, allowed, target, gray } = s;
  const close = distanceToMask(m, w, h);
  eachPixel(p, s, (i) => (m[i] = 1));
  const support = distanceToMask(m, w, h),
    r = out.model.bounds;
  for (let i = 0; i < target.length; i++) {
    if (
      !active[i] ||
      !allowed[i] ||
      support[i] > 2 ||
      close[i] >= 5 ||
      target[i] === gray[i]
    )
      continue;
    if (target[i] < 145 || target[i] > 224) continue;
    const amount = blend(s, i, support) * Math.min(1, (5 - close[i]) / 2);
    if (!amount) continue;
    const j = 4 * ((r.y + Math.floor(i / w)) * out.width + r.x + (i % w));
    if (!out.changed[j / 4]) continue;
    out.result.fill(
      Math.round(target[i] + (tone - target[i]) * amount),
      j,
      j + 3,
    );
  }
}
// The observed component and the lost pocket must agree on both sides of
// every repaired column. Never expand the approved mask or restore dark ink.
export function recoverCaptionHighlight(out: Input) {
  const { em, width, model, composite, limit } = out,
    r = model.bounds;
  if (r.w * r.h > 115000 || em < 16 || em > 72) return;
  const gray = neutralCrop({ bitmap: out.source, width }, r),
    target = neutralCrop({ bitmap: out.result, width }, r);
  if (!gray || !target) return;
  const s = {
    w: r.w,
    h: r.h,
    gray,
    target,
    active: projectWindowMask(composite, r),
    allowed: projectWindowMask(limit, r),
    core: model.data,
  };
  const visible = gray.map((v, i) =>
    Number(v > 228 && !s.active[i] && v === target[i]),
  );
  const parts = maskComponents(visible, r.w, r.h, 94).filter((p) =>
    eligible(p, s, em),
  );
  if (parts.length > 4) return;
  for (const p of parts) {
    const tone = edgeTone(p, s);
    if (!tone) continue;
    const m = gap(s, p);
    if (m) apply(s, p, m, tone, out);
  }
}

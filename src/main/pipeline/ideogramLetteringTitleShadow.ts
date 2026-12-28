import type { LetteringFinish } from "./ideogramLetteringSurface";
import { measuredTitleCurl } from "./ideogramLetteringTitleColumn";
import { letteringDistances } from "./ideogramLetteringEffects";
import type { PNG } from "pngjs";
import {
  difference,
  toneAt,
  unpack,
  fraction,
  type InkFrame,
  type InkSample,
} from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { percentile, type RGB } from "./ideogramLetteringPixels";

export type TitleShadow = {
  color: RGB;
  dx: number;
  dy: number;
  rim: number;
  curl?: ReturnType<typeof measuredTitleCurl>;
};
type Vote = {
  right: boolean;
  y: number;
  start: number;
  width: number;
  color: number;
};

// Accept a second, distinct color only after a continuous light gap.
// Reject rays reaching the crop boundary or entering the next stroke.
function trace(img: PNG, p: LetteringPalette, s: InkSample, dir: number) {
  const f = p.frame;
  const edge = dir === 1 ? Math.ceil(s.width / 2) : Math.floor(s.width / 2);
  const margin = s.x - f.x;
  const end = Math.min(
    (dir === 1 ? f.w - 1 - margin : margin) - edge,
    Math.round(Math.min(48, f.w * 0.14)),
  );
  if (end < 8) return;
  const base = s.x + s.y * img.width + dir * edge;
  const at = (k: number) => toneAt(img.data, base + k * dir);
  let k = 2;
  while (k < end && difference(at(k), 0xffffff) <= 51) k++;
  if (k < Math.max(5, p.inks[0].width * 0.3) || k >= end - 2) return;
  return accent(p, at, k, end, s.y, dir === 1);
}
function accent(
  p: LetteringPalette,
  at: (distance: number) => number,
  k: number,
  end: number,
  y: number,
  right: boolean,
) {
  const start = k;
  let color = 0,
    peak = 0;
  while (k < end && k - start < 13) {
    const c = at(k),
      rgb = unpack(c);
    const chroma = Math.max(...rgb) - Math.min(...rgb);
    if (chroma < 50 && k > start + 1) break;
    if (chroma > peak) {
      color = c;
      peak = chroma;
    }
    k++;
  }
  if (
    peak < 72 ||
    k < start + 3 ||
    k >= end ||
    k - start >= 13 ||
    p.inks.some((i) => difference(i.color, color) < 66)
  )
    return;
  return { right, y, start, width: k - start, color };
}
// The same accent should also follow sloping portions of the glyph.
// Average the outward normal where the third color reappears at
// the measured distance from either of the two inks.
function direction(
  img: PNG,
  p: LetteringPalette,
  shade: number,
  gap: number,
  width: number,
) {
  const { width: w, height: h, data } = img;
  const {
    frame: f,
    inks: [a, b],
  } = p;
  const body = new Uint8Array(w * h);
  for (let i = 0; i < body.length; i++) {
    const t = toneAt(data, i);
    if (
      Math.min(difference(t, a.color), difference(t, b.color)) < 76 &&
      difference(t, shade) > 56
    )
      body[i] = 255;
  }
  const d = letteringDistances(body, w);
  let x = 0,
    y = 0;
  for (let v = f.y + 1; v < f.y + f.h - 1; v++)
    for (let u = f.x + 1; u < f.x + f.w - 1; u++) {
      const i = u + v * w;
      if (
        d[i] < gap * 9 ||
        d[i] > (gap + width) * 15 ||
        difference(toneAt(data, i), shade) > 36
      )
        continue;
      x += d[i + 1] - d[i - 1];
      y += d[i + w] - d[i - w];
    }
  if (Math.abs(x) < 96 || Math.abs(y) > Math.abs(x)) return;
  return { x, y };
}

function votesBySide(img: PNG, p: LetteringPalette) {
  const votes: Vote[] = [];
  let rays = 0;
  for (const s of p.samples) {
    if (s.step !== 1 || s.width < 6 || s.weight < 0.11) continue;
    rays++;
    for (const dir of [-1, 1]) {
      const vote = trace(img, p, s, dir);
      if (vote) votes.push(vote);
    }
  }
  if (votes.length < 24) return;
  const hist = new Uint32Array(512);
  let high = 0,
    best = 0;
  for (const v of votes) {
    const [r, g, b] = unpack(v.color);
    const bin = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    if (++hist[bin] > high) {
      high = hist[bin];
      best = v.color;
    }
  }
  const consistent = votes.filter((v) => difference(v.color, best) < 42);
  const n = consistent.filter((v) => v.right).length;
  const right = n > consistent.length - n;
  const group = consistent.filter((v) => v.right === right);
  if (
    group.length <
    Math.max(
      24,
      rays * 0.05,
      votes.length * 0.38,
      3 * (consistent.length - group.length),
    )
  )
    return;
  return { group, right };
}
function signature(group: Vote[], f: InkFrame) {
  let upper = 0,
    lower = 0;
  const widths = new Uint32Array(13),
    starts = new Uint32Array(48);
  const color: RGB = [0, 0, 0];
  for (const v of group) {
    if (v.y < f.y + f.h * 0.4) upper++;
    if (v.y > f.y + f.h * 0.6) lower++;
    widths[v.width]++;
    starts[v.start]++;
    const rgb = unpack(v.color);
    for (let j = 0; j < 3; j++) color[j] += rgb[j] / group.length;
  }
  if (Math.min(upper, lower) < Math.max(6, group.length * 0.13)) return;
  const gap = percentile(starts, 0.5);
  if (percentile(starts, 0.75) - percentile(starts, 0.25) > gap * 0.35) return;
  const width = percentile(widths, 0.5);
  return { width, gap, color };
}
export function measureTitleShadow(
  img: PNG,
  p: LetteringPalette,
  scale: number,
): TitleShadow | undefined {
  const votes = votesBySide(img, p);
  if (!votes) return;
  const { right, group } = votes;
  const f = p.frame;
  const measured = signature(group, f);
  if (!measured) return;
  const { width, gap, color } = measured;
  const dx = Math.round(scale * Math.min(gap * 0.33, width * 0.72));
  if (dx < 2) return;
  const rim = Math.min(f.w * 0.035, gap * 0.88) * scale;
  const shade =
    (Math.round(color[0]) << 16) |
    (Math.round(color[1]) << 8) |
    Math.round(color[2]);
  const angle = direction(img, p, shade, gap, width);
  if (!angle || angle.x > 0 !== right) return;
  return {
    color,
    dx: right ? dx : -dx,
    dy: Math.round((dx * angle.y) / Math.abs(angle.x)),
    rim,
    curl: right && angle.y > 0 ? measuredTitleCurl(img, p) : undefined,
  };
}

// Translate the newly typeset silhouette. Do not copy source glyph pixels.
export function printTitleShadow(
  layer: PNG,
  w: number,
  f: InkFrame,
  shadow: TitleShadow,
  distances: Uint16Array,
) {
  const { dx, dy, rim, color } = shadow;
  const { data } = layer;
  for (let y = Math.max(2, dy); y < f.h + Math.min(-2, dy); y++)
    for (let x = 2; x < f.w - 2; x++) {
      const src = x - dx;
      if (src < 0 || src >= f.w) continue;
      const j = 4 * (x + y * f.w);
      const seen = data[j + 3] / 255;
      if (seen === 1) continue;
      const d = distances[f.x + src + (f.y + y - dy) * w] / 12;
      const alpha = fraction((rim + 1.5 - d) / 1.6) * (1 - seen);
      if (!alpha) continue;
      for (let c = 0; c < 3; c++)
        data[j + c] = Math.round(
          (seen * data[j + c] + alpha * color[c]) / (seen + alpha),
        );
      data[j + 3] = Math.round(255 * (seen + alpha));
    }
}

// Reuse the same shifted silhouette for both stages. The model's own
// alpha supplies its shadow, including any change in the stroke edges.
export function printSlantedShadow(
  layer: PNG,
  mask: Uint8Array,
  w: number,
  f: InkFrame,
  wire: NonNullable<LetteringFinish["wire"]>,
) {
  const distance = Math.min(2.53, wire.radius * 1.65);
  const dx = distance * wire.dx,
    dy = distance * wire.dy;
  const u = Math.floor(dx),
    v = Math.floor(dy),
    a = dx - u,
    b = dy - v;
  const { data } = layer;
  for (let y = 4; y < f.h - 4; y++)
    for (let x = 4; x < f.w - 4; x++) {
      const i = x + f.x + (y + f.y) * w,
        k = 4 * (x + y * f.w);
      if (mask[i] === 255 || data[k + 3] !== 255) continue;
      const j = i - u - v * w;
      const value =
        ((mask[j] * (1 - a) + mask[j - 1] * a) * (1 - b) +
          (mask[j - w] * (1 - a) + mask[j - w - 1] * a) * b) /
        255;
      const shade = fraction((value - 0.5) * 1.52 + 0.5);
      if (!shade) continue;
      for (let c = 0; c < 3; c++)
        data[k + c] = Math.max(
          0,
          Math.round(
            data[k + c] -
              shade * (1 - mask[i] / 255) * (255 - wire.shadow[c] * 0.28),
          ),
        );
    }
}

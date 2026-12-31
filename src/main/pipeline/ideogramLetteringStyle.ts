import { tryLetterStyle } from "../runtimeSupport/nativeLettering";
import type { PNG } from "pngjs";
import {
  border,
  bounds,
  grow,
  percentile,
  spread,
  type RGB,
} from "./ideogramLetteringPixels";
function baseline(a: Uint8Array, w: number, h: number) {
  // Only foreground envelope pixels can set extrema for an arbitrary rotation.
  const x0 = new Int32Array(h).fill(w),
    x1 = new Int32Array(h).fill(-1);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!a[y * w + x]) continue;
      x0[y] = Math.min(x0[y], x);
      x1[y] = Math.max(x1[y], x);
    }
  let theta = 0,
    best = Infinity,
    bw = w,
    bh = h;
  for (let deg = -40; deg <= 40; deg++) {
    const c = Math.cos((deg * Math.PI) / 180),
      s = Math.sin((deg * Math.PI) / 180);
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (let row = 0; row < h; row++) {
      if (x1[row] < 0) continue;
      minX = Math.min(minX, c * x0[row] - s * row);
      maxX = Math.max(maxX, c * x1[row] - s * row);
      minY = Math.min(minY, c * row + s * (s >= 0 ? x0[row] : x1[row]));
      maxY = Math.max(maxY, c * row + s * (s >= 0 ? x1[row] : x0[row]));
    }
    const rx = maxX - minX + 1,
      ry = maxY - minY + 1;
    const score = rx * ry * (1 + 0.0015 * Math.abs(deg));
    if (score < best) {
      best = score;
      theta = deg;
      bw = rx;
      bh = ry;
    }
  }
  return { theta, bw, bh };
}
function tone(code: number) {
  return [
    (code >> 8) * 16 + 8,
    ((code >> 4) & 15) * 16 + 8,
    (code & 15) * 16 + 8,
  ] as RGB;
}
function dominantInk(colors: Map<number, number>) {
  let best = 0,
    top = 0;
  for (const [code, count] of colors) {
    if (count <= best) continue;
    top = code;
    best = count;
  }
  return tone(top);
}
function sourceStats(img: PNG) {
  const { width: w, height: h, data: a } = img;
  const { paper, noise } = border(img);
  const strength = new Uint8Array(w * h);
  const diff = new Uint32Array(256);
  for (let i = 0; i < strength.length; i++) {
    const value = spread(a, i * 4, paper);
    strength[i] = value;
    diff[value]++;
  }
  const cutoff = Math.max(24, noise + 7, 0.32 * percentile(diff, 0.99));
  const colors = new Map<number, number>();
  let count = 0,
    bright = 0;
  for (let i = 0; i < strength.length; i++) {
    if (strength[i] <= cutoff) {
      strength[i] = 0;
      continue;
    }
    strength[i] = 255;
    count++;
    const k = 4 * i;
    const code = ((a[k] >> 4) << 8) + ((a[k + 1] >> 4) << 4) + (a[k + 2] >> 4);
    colors.set(code, (colors.get(code) ?? 0) + 1);
    if (Math.min(a[k], a[k + 1], a[k + 2]) > 230) bright++;
  }
  const clear = count > Math.max(20, w * h * 0.003) && count < w * h * 0.68;
  const area = clear ? bounds(strength, w, h) : { x: 0, y: 0, w, h };
  const axes = clear ? baseline(strength, w, h) : { theta: 0, bw: w, bh: h };
  const ink = [dominantInk(colors)];

  const invert = Math.max(...paper) < 114 && Math.min(...ink[0]) > 132;
  const chroma = !invert && bright > count * 0.04;
  return {
    clear,
    area,
    ...axes,
    paper,
    noise,
    ink,
    coverage: count / (w * h),
    invert,
    chroma,
  };
}
function maskColor(buf: Uint8Array, mask: Uint8Array) {
  const r = new Uint32Array(256),
    g = new Uint32Array(256),
    b = new Uint32Array(256);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] < 127) continue;
    r[buf[i * 4]]++;
    g[buf[i * 4 + 1]]++;
    b[buf[i * 4 + 2]]++;
  }
  return [percentile(r, 0.5), percentile(g, 0.5), percentile(b, 0.5)] as RGB;
}
function colorPeak(img: PNG) {
  const bins = new Uint32Array(4096);
  const { data: a, width: w, height: h } = img;
  let selected = -1,
    best = 0;
  for (let y = Math.ceil(h * 0.05); y < h * 0.95; y++)
    for (let x = Math.ceil(w * 0.05); x < w * 0.95; x++) {
      const k = (y * w + x) * 4;
      const r = a[k],
        g = a[k + 1],
        b = a[k + 2];
      if (Math.max(r, g, b) - Math.min(r, g, b) < 85) continue;
      const key = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4);
      if (++bins[key] > best) {
        best = bins[key];
        selected = key;
      }
    }
  if (best < w * h * 0.0011) return;
  return [
    (selected >> 8) * 16 + 8,
    ((selected >> 4) & 15) * 16 + 8,
    (selected & 15) * 16 + 8,
  ] as RGB;
}
function depth(mask: Uint8Array, w: number, h: number) {
  const dist = new Uint16Array(mask.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i] && x > 0 && y > 0 && x < w - 1 && y < h - 1) {
        dist[i] = Math.min(
          dist[i - w] + 3,
          dist[i - 1] + 3,
          dist[i - w - 1] + 4,
          dist[i - w + 1] + 4,
        );
      }
    }
  for (let y = h - 2; y > 0; y--)
    for (let x = w - 2; x > 0; x--) {
      const i = y * w + x;
      if (dist[i])
        dist[i] = Math.min(
          dist[i],
          dist[i + w] + 3,
          dist[i + 1] + 3,
          dist[i + w + 1] + 4,
          dist[i + w - 1] + 4,
        );
    }
  return dist;
}
/** Recover a thick stroke core first, so panel lines do not set the text angle. */
function strokeCore(mask: Uint8Array, w: number, h: number) {
  const dt = depth(mask, w, h);
  const core = new Uint8Array(mask.length);
  let n = 0;
  const heights = new Uint32Array(256);
  for (let i = 0; i < dt.length; i++)
    if (dt[i]) heights[Math.min(dt[i], 255)]++;
  let radius = Math.max(
    1,
    Math.min(9, Math.round((0.55 * percentile(heights, 0.95)) / 3)),
  );
  for (; radius > 0; radius--) {
    n = 0;
    for (let i = 0; i < dt.length; i++) {
      core[i] = dt[i] > 3 * radius ? 255 : 0;
      if (core[i]) n++;
    }
    if (n > w * h * 0.01) break;
  }
  return { core, n, radius };
}
function exteriorTone(
  img: PNG,
  core: Uint8Array,
  mask: Uint8Array,
  radius: number,
) {
  const { width: w, height: h, data: a } = img;
  const ring = grow(
    core,
    w,
    h,
    radius + Math.max(3, Math.round(0.01 * Math.min(w, h))),
  );
  let light = 0,
    black = 0,
    exterior = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!ring[i] || mask[i]) continue;
    exterior++;
    const k = 4 * i;
    if (Math.min(a[k], a[k + 1], a[k + 2]) > 234) light++;
    if (Math.max(a[k], a[k + 1], a[k + 2]) < 98) black++;
  }
  return { light, black, exterior };
}
function detectOutline(
  sample: ReturnType<typeof exteriorTone>,
  stats: ReturnType<typeof sourceStats>,
  dark: boolean,
  accent: RGB | undefined,
) {
  const { light, black, exterior } = sample;
  const whiteRim =
    !dark &&
    !accent &&
    light > 0.33 * exterior &&
    (stats.noise > 18 || Math.min(...stats.paper) < 224);
  const outline = whiteRim
    ? ([255, 255, 255] as RGB)
    : accent && black > 0.21 * exterior
      ? ([28, 22, 42] as RGB)
      : null;
  return { outline, whiteRim };
}
function flood(
  a: Uint8Array,
  w: number,
  labels: Uint32Array,
  todo: Uint32Array,
  i: number,
  id: number,
) {
  let index = 0,
    n = 1;
  todo[0] = i;
  labels[i] = id;
  const offsets = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];
  while (index < n) {
    const pos = todo[index++];
    for (const offset of offsets) {
      const p = pos + offset;
      if (!a[p] || labels[p]) continue;
      labels[p] = id;
      todo[n++] = p;
    }
  }
  return n;
}

export function estimateLetteringStyle(img: PNG) {
  const native = tryLetterStyle(img);
  if (native) return native;
  const { data: a, width: w, height: h } = img;
  const stats = sourceStats(img);
  const accent = colorPeak(img);
  const dark = Math.max(...stats.paper) <= 118;
  const value = accent ?? ((dark ? [252, 252, 252] : [5, 5, 5]) as RGB);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++)
    mask[i] = spread(a, 4 * i, value) < (accent ? 38 : 78) ? 255 : 0;
  const { core, n, radius } = strokeCore(mask, w, h);
  if (!radius || n > w * h * 0.55)
    return { stats, body: stats.ink[0], rim: null, stroke: 0 };
  clean(core, w);
  const body = maskColor(a, core);
  const full = grow(core, w, h, radius);
  const area = bounds(full, w, h);
  const axes = baseline(core, w, h);
  const { outline, whiteRim } = detectOutline(
    exteriorTone(img, core, mask, radius),
    stats,
    dark,
    accent,
  );
  const ink = [body, ...(outline ? [outline] : [])];
  const invert = !accent && dark;
  return {
    stats: {
      ...stats,
      ...axes,
      area,
      ink,
      chroma: whiteRim,
      invert,
      clear: true,
    },
    body,
    rim: outline,
    stroke: outline ? Math.max(2, Math.round(0.01 * Math.min(w, h))) : 0,
  };
}
function clean(a: Uint8Array, w: number) {
  const labels = new Uint32Array(a.length);
  const todo = new Uint32Array(a.length);
  const sizes = [0];
  let largest = 0;
  for (let i = 0; i < a.length; i++) {
    if (!a[i] || labels[i]) continue;
    const id = sizes.length;
    const n = flood(a, w, labels, todo, i, id);
    sizes.push(n);
    largest = Math.max(largest, n);
  }
  const threshold = Math.max(8, largest * 0.025);
  for (let i = 0; i < a.length; i++) if (sizes[labels[i]] < threshold) a[i] = 0;
}

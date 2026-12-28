import type { PNG } from "pngjs";
import { toneAt, unpack } from "./ideogramLetteringEdges";
import { letteringColorField } from "./ideogramLetteringColors";
import { percentile, type RGB } from "./ideogramLetteringPixels";
import { inkLuminance } from "./ideogramLetteringSurface";
// A neutral title on a similarly lit cover can fail hue separation. Keep
// only small blocks with repeatable fine relief on both axes. Flat gradients,
// near-white paper and black outlines are excluded from the color field.
function inspect(img: PNG, x: number, y: number) {
  const { data, width: w } = img;
  let grey = 0,
    nu = 0,
    nv = 0,
    rich = 0,
    r = 0,
    g = 0,
    b = 0,
    sum = 0,
    sum2 = 0,
    rough = 0,
    hx = 0,
    hy = 0;
  for (let j = -4; j < 4; j++)
    for (let i = -4; i < 4; i++) {
      const k = (y + j) * w + x + i;
      const a = data[k * 4],
        d = data[k * 4 + 1],
        e = data[k * 4 + 2];
      const v = inkLuminance(toneAt(data, k));
      if (Math.max(a, d, e) - Math.min(a, d, e) < 35 && v > 43 && v < 244)
        grey++;
      r += a;
      g += d;
      b += e;
      sum += v;
      sum2 += v * v;
      const left = inkLuminance(toneAt(data, k - 1)),
        right = inkLuminance(toneAt(data, k + 1)),
        top = inkLuminance(toneAt(data, k - w)),
        bot = inkLuminance(toneAt(data, k + w));
      const noise = Math.abs(v - (left + right + top + bot) * 0.25);
      rich += Number(noise >= 3);
      rough += Math.min(24, noise);
      hx += Math.min(48, Math.abs(v - right));
      hy += Math.min(48, Math.abs(v - bot));
      nu += Number((v - left) * (v - right) > 9);
      nv += Number((v - top) * (v - bot) > 9);
    }
  const val = sum / 64,
    std = Math.sqrt(sum2 / 64 - val * val);
  if (grey < 56 || std > 34 || rich < 32 || Math.min(hx, hy) < 146) return;
  if (Math.max(nu, nv) < 22 || Math.min(nu, nv) < 10) return;
  return {
    x,
    y,
    weight: 1,
    val,
    hx: hx / 64,
    hy: hy / 64,
    rough: rough / 64,
    color:
      (Math.round(r / 64) << 16) |
      (Math.round(g / 64) << 8) |
      Math.round(b / 64),
  };
}
type Patch = NonNullable<ReturnType<typeof inspect>>;
function edge(img: PNG, p: Patch, d: number) {
  const { width: w, height: h, data } = img;
  const i = p.x + p.y * w;
  const lum = (t: number) => inkLuminance(toneAt(data, i + d * t));
  const room =
    d === 1 ? w - p.x - 3 : d === -1 ? p.x - 2 : d > 0 ? h - p.y - 3 : p.y - 2;
  const limit = Math.min(28, room);
  for (let t = 4; t <= limit; t++) {
    const v = lum(t);
    if (v > p.val - 40 || v > Math.min(lum(t - 1), lum(t + 1))) continue;
    if (lum(t + 2) - v < 62 || lum(t - 2) - v < 38) continue;
    const across = Math.abs(d) === 1 ? w : 1;
    const at = i + d * (t + 1);
    const slope =
      (inkLuminance(toneAt(data, at + across)) -
        inkLuminance(toneAt(data, at - across))) /
      (lum(t + 2) - v);
    return {
      slope,
      distance: t,
      low: toneAt(data, i + d * t),
      high: toneAt(data, i + d * (t + 2)),
    };
  }
}
function cast(img: PNG, patches: Patch[]) {
  const { width: w } = img;
  const directions = [-1, 1, -w, w];
  const votes = [0, 0, 0, 0],
    sums = [0, 0, 0],
    gleam = [0, 0, 0];
  const widths = new Uint32Array(32);
  let mass = 0,
    rising = 0,
    falling = 0;
  for (const p of patches)
    for (let j = 0; j < 4; j++) {
      const pair = edge(img, p, directions[j]);
      if (!pair) continue;
      widths[pair.distance]++;
      votes[j]++;
      rising += Number(pair.slope > 0.3);
      falling += Number(pair.slope < -0.3);
      mass++;
      for (let k = 0; k < 3; k++) {
        sums[k] += (pair.low >>> (16 - k * 8)) & 255;
        gleam[k] += (pair.high >>> (16 - k * 8)) & 255;
      }
    }
  const a = votes[1] - votes[0],
    b = votes[3] - votes[2],
    contrast = Math.hypot(a, b);
  const dx = a / Math.max(24, votes[1] + votes[0]),
    dy = b / Math.max(24, votes[3] + votes[2]),
    length = Math.hypot(dx, dy);
  if (contrast < patches.length * 0.22 || mass < patches.length * 0.45) return;
  const shadow = sums.map((v) => v / mass),
    light = gleam.map((v) => v / mass);
  return {
    // Require both slopes as well as a range of orientations. A straight
    // embossed sans face does not imply calligraphic stroke ends.
    curved:
      Math.min(rising, falling) > mass * 0.05 && rising + falling > mass * 0.28,
    width: 2 * percentile(widths, 0.5),
    shadow,
    light,
    directional: true,
    radius: 1.5,
    dx: dx / length,
    dy: dy / length,
    accent: 0,
  };
}
export function measureLetteringFoil(img: PNG, base: RGB) {
  const { width: w, height: h } = img;
  if (Math.min(w, h) < 152) return;
  const stride = Math.max(8, Math.ceil(Math.sqrt((w * h) / 4800)));
  const patches: Patch[] = [];
  const luma = new Uint32Array(256);
  let dx = 0,
    dy = 0,
    grain = 0;
  for (let y = 5; y < h - 4; y += stride)
    for (let x = 5; x < w - 4; x += stride) {
      const p = inspect(img, x, y);
      if (!p) continue;
      luma[Math.round(p.val)]++;
      dx += p.hx;
      dy += p.hy;
      grain += p.rough;
      patches.push(p);
    }
  const n = patches.length,
    share = (n * stride * stride) / (w * h);
  if (n < 96 || share < 0.045 || share > 0.36) return;
  if (percentile(luma, 0.9) - percentile(luma, 0.1) < 52) return;
  const wire = cast(img, patches);
  if (!wire) return;
  const frame = { x: 0, y: 0, w, h };
  const glow = wire.light.reduce(
    (a, v) => a * 256 + Math.round(v + (255 - v) * 0.52),
    0,
  );
  const samples = patches.map(({ x, y, weight, color }) => ({
    x,
    y,
    weight,
    color,
    flank: glow,
    opposite: glow,
  }));
  const colors = {
    ...letteringColorField(samples, frame),
    split: undefined,
    rows: undefined,
  };
  const body = unpack(patches[Math.floor(n * 0.5)].color);
  const finish = {
    wire,
    geometry: wire.curved,
    line: Math.min(1, (Math.abs(dx - dy) / Math.max(dx, dy)) * 2.38),
    grainAngle: dx > dy,
    width: wire.width,
    scale: 1,
    fill: Math.min(22, (grain / n) * 1.49),
    rim: 0,
    body,
    outer: unpack(glow),
    base,
    mean: percentile(luma, 0.5),
    luma,
  };
  const effects = {
    rim: 1.5,
    blur: Math.min(22, wire.width * 0.84),
    soft: true,
    white: false,
  };
  return { frame, colors, effects, finish };
}

import type { PNG } from "pngjs";
import { spread, type RGB } from "./ideogramLetteringPixels";

// Only fully opaque pixels surrounded by the same ink are eligible.
// The edge, outline, background and every alpha value stay untouched.
function interior({ data, width: w, height: h }: PNG, tone: RGB) {
  const inside = new Uint8Array(w * h);
  for (let i = 0; i < inside.length; i++)
    if (data[4 * i + 3] === 255 && spread(data, 4 * i, tone) <= 68)
      inside[i] = 1;
  const core = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (
        inside[i] &&
        inside[i + 1] &&
        inside[i - 1] &&
        inside[i + w] &&
        inside[i - w]
      )
        core[i] = 1;
    }
  return core;
}

// Sample 2x2 patches to keep short-range variation without transferring
// letter shapes. Large uniform regions may belong to the background.
function texture(
  image: PNG,
  tone: RGB,
  channel: number,
  origins?: Uint32Array,
) {
  const core = interior(image, tone);
  const bins = new Uint32Array(256);
  const { data, width: w } = image;
  let n = 0,
    sum = 0,
    energy = 0,
    x2 = 0,
    y2 = 0;
  for (let i = w; i < core.length - w; i++) {
    if (!core[i] || !core[i + 1] || !core[i + w] || !core[i + w + 1]) continue;
    if (n >= Math.floor(core.length / 3)) return;
    const k = i * 4 + channel,
      val = data[k];
    if (origins) origins[n] = i;
    n++;
    bins[val]++;
    sum += val;
    energy += val * val;
    x2 += (data[k + 4] - val) ** 2;
    y2 += (data[k + 4 * w] - val) ** 2;
  }
  if (n < 1024) return;
  const mean = sum / n;
  const deviation = Math.sqrt(Math.max(0, energy / n - mean * mean));
  return {
    core,
    n,
    mean,
    deviation,
    x: Math.sqrt(x2 / n),
    y: Math.sqrt(y2 / n),
    bins,
  };
}

type Texture = NonNullable<ReturnType<typeof texture>>;

// Reject stripes, dots, smooth gradients and nearly solid fills.
// Grain should vary in both directions and cover a range of levels.
function randomTexture(t: Texture) {
  const { x, y, deviation, n, bins } = t;
  let support = 0;
  for (const count of bins) if (count > 0.004 * n) support++;
  return (
    deviation >= 13 &&
    deviation <= 34 &&
    support >= 24 &&
    Math.min(x, y) > deviation &&
    Math.max(x, y) < 1.6 * deviation &&
    Math.max(x, y) < 1.16 * Math.min(x, y)
  );
}

function missingGrain(model: Texture, reference: Texture) {
  return (
    Math.abs(model.mean - reference.mean) <= 18 &&
    model.deviation <= 0.46 * reference.deviation &&
    Math.max(model.x, model.y) <= 0.5 * Math.min(reference.x, reference.y)
  );
}

export function restoreLetteringGrain(source: PNG, layer: PNG, tone: RGB) {
  if (source.width !== layer.width || source.height !== layer.height) return;
  if (Math.max(...tone) - Math.min(...tone) < 100) return;
  // The middle channel is less prone to clipping on saturated ink.
  const channel = [0, 1, 2].sort((j, k) => tone[j] - tone[k])[1];
  const origins = new Uint32Array(
    Math.floor((source.width * source.height) / 3),
  );
  const reference = texture(source, tone, channel, origins);
  if (
    !reference ||
    !randomTexture(reference) ||
    Math.abs(reference.mean - tone[channel]) > 16
  )
    return;
  const model = texture(layer, tone, channel);
  if (!model || !missingGrain(model, reference)) return;
  const { data, width: w } = layer;
  // Multiplicative hashing selects the same patch for the same destination
  // cell on every run. Add only the local brightness difference to model ink.
  for (let i = 0; i < model.core.length; i++) {
    if (!model.core[i]) continue;
    const x = i % w,
      y = Math.floor(i / w);
    const cell = (x >> 1) + (y >> 1) * w;
    const j = Math.floor(
      ((Math.imul(cell, 0x9e3779b1) >>> 0) * reference.n) / 2 ** 32,
    );
    const pos = origins[j] + (x & 1) + w * (y & 1);
    const value = source.data[4 * pos + channel];
    const delta = Math.round((value - reference.mean) * 0.88);
    for (let k = 4 * i; k < 4 * i + 3; k++)
      data[k] = Math.max(0, Math.min(255, data[k] + delta));
  }
}

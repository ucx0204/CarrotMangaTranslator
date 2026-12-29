import type { PNG } from "pngjs";
import { alpha, percentile } from "./ideogramLetteringPixels";
import { letteringDistances } from "./ideogramLetteringEffects";
import { byte } from "./ideogramLetteringColors";

function pigment(strips: Uint8Array[], group: number, depth: number) {
  const strip = strips[(group * 137 + 29) % strips.length];
  const k = Math.floor(depth) % strip.length;
  return (
    strip[k] * (1 - (depth % 1)) + strip[(k + 1) % strip.length] * (depth % 1)
  );
}

function coreTone({ width: w, data }: PNG, mask: Uint8Array) {
  const hist = new Uint32Array(256);

  let n = 0;
  for (let i = w + 1; i < mask.length - w - 1; i++) {
    if (!(mask[i] && mask[i - 1] && mask[i + 1] && mask[i - w] && mask[i + w]))
      continue;
    const value = data[i * 4 + 1];
    if (value > 170) continue;
    hist[value]++;
    n++;
  }
  if (n < 130 || percentile(hist, 0.87) < 22) return;
  const dark = percentile(hist, 0.2),
    light = percentile(hist, 0.94);
  if (light < dark + 24 || dark > 65) return;

  return dark;
}
// Read short cross-sections from inside the erased ink. A single row has
// no source letter shape, but retains the brush's actual split bristles.
export function brushFibres(source: PNG, mask: Uint8Array) {
  const { width: w, height: h, data } = source;
  const dark = coreTone(source, mask);
  if (dark === undefined) return;
  const strips: Uint8Array[] = [];
  function pigmentAt(i: number, cutoff: number) {
    return mask[i] && data[i * 4 + 1] < cutoff;
  }
  function scan(start: number, step: number, length: number, dark: number) {
    for (let a = 0; a < length && strips.length < 384;) {
      if (!pigmentAt(start + a * step, 133)) {
        a++;
        continue;
      }
      const from = a++;
      while (a < length && pigmentAt(start + a * step, 184)) a++;
      const size = a - from;
      if (size < 6 || size > Math.min(w, h) * 0.3) continue;
      const strip = new Uint8Array(size - 2);
      let raised = 0,
        black = 0;
      for (let k = 0; k < strip.length; k++) {
        const v = data[(start + (from + k + 1) * step) * 4 + 1];
        raised += Number(v > dark + 27);
        black += Number(v < dark + 14);
        strip[k] = v;
      }
      if (raised > 0 && black >= 0.43 * strip.length) strips.push(strip);
    }
  }
  for (let i = 0; i < Math.max(w, h); i++) {
    if (i < h) scan(i * w, 1, w, dark);
    if (i < w) scan(i, w, h, dark);
  }
  if (strips.length < 6) return;
  // Weight the lighter pigment by measured highlights. The depth field
  // follows curves and sloping crossbars alike, even in Hangul counters.
  return (layer: PNG, scale = 1) => {
    const { data, width } = layer;
    const mask = alpha(layer);
    // A pale keyline is outside the pen. Measure the depth of just the
    // black pigment, keeping even the mixed antialias samples on the rim.
    for (let i = 0; i < mask.length; i++)
      mask[i] = Math.round(mask[i] * (1 - data[4 * i + 1] / 255));
    const d = letteringDistances(mask, width, undefined, true);
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] < 12) continue;
      const x = (i % width) / scale,
        y = Math.floor(i / width) / scale,
        depth = d[i] / (12 * scale);
      const along = (x * 0.37 + y * 0.43) / 14;
      const group = Math.floor(along);
      const sample = Math.max(0, depth + 0.41 * Math.sin(along * 1.71));
      const mix = along - group;
      const shade =
        pigment(strips, group, sample) * (1 - mix) +
        pigment(strips, group + 1, sample) * mix;
      const tone = byte(
        dark * 0.32 + shade * 0.84 + Math.sin(x * 14.261 + y * 4.631) * 4,
      );
      const offset = i * 4;
      const white = data[offset + 1];
      data[offset] =
        data[offset + 1] =
        data[offset + 2] =
          byte(white + (1 - white / 255) * tone);
    }
    return layer;
  };
}

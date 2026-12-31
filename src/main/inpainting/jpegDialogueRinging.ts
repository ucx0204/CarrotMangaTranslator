import { tryJpegGrid, tryJpegTrial } from "../runtimeSupport/nativePrintNoise";
import { tryJpegCast } from "../runtimeSupport/nativePaperRepair";
import type { Reading } from "./qwenAutomaticDialogue";

// Recover a consistent luminance JPEG lattice from repeated samples on the
// original image grid. A cell must reproduce every decoded byte, including
// clipped white, or it is ineligible. This rejects edits after compression.
const luminance = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16,
  24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109,
  103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];
const basis = Float64Array.from(luminance, (_, i) =>
  i < 8
    ? Math.SQRT1_2 * 0.5
    : 0.5 * Math.cos(((i >> 3) * Math.PI * ((i % 8) * 2 + 1)) / 16),
);
const transpose = Float64Array.from(
  basis,
  (_, i) => basis[(i & 7) * 8 + (i >> 3)],
);
// First half of each symmetric row of the 13-bit integer IDCT.
// Two intermediate bits are retained between the column and row passes.
const half = [
  8192, 8192, 8192, 8192, 11363, 9633, 6437, 2260, 10703, 4433, -4433, -10703,
  9633, -2259, -11362, -6436, 8192, -8192, -8192, 8192, 6437, -11362, 2261,
  9633, 4433, -10704, 10704, -4433, 2260, -6436, 9633, -11363,
];
const integer = Float64Array.from(basis, (_, i) => {
  const k = i >> 3,
    u = i & 7;
  return half[4 * u + Math.min(k, 7 - k)] * (k > 3 && u % 2 ? -1 : 1);
});
const tables = new Float64Array(128);
tables.set(basis);
tables.set(integer, 64);
const jpegLuma = Uint8Array.from(luminance);
// This inner product runs on both axes for each candidate lattice.
function pass(
  src: Float64Array,
  out: Float64Array,
  m: Float64Array,
  divisor = 1,
) {
  for (let r = 0; r < 8; r++)
    for (let k = 0; k < 64; k += 8) {
      const a =
        src[r] * m[k] +
        src[r + 8] * m[k + 1] +
        src[r + 16] * m[k + 2] +
        src[r + 24] * m[k + 3] +
        src[r + 32] * m[k + 4] +
        src[r + 40] * m[k + 5] +
        src[r + 48] * m[k + 6] +
        src[r + 56] * m[k + 7];
      out[8 * r + (k >> 3)] =
        divisor === 2048 ? Math.round(a / divisor) : a / divisor;
    }
}
const vector = () => new Float64Array(64);
function restore(measured: Float64Array, quant: Uint8Array) {
  const d = vector(),
    temp = vector();
  const coefficients = vector();
  function constrain() {
    for (let i = 0; i < 64; i++)
      d[i] =
        measured[i] === 127
          ? Math.max(127, d[i])
          : measured[i] === -128
            ? Math.min(-128, d[i])
            : measured[i];
  }
  function fit(level: number, refine = false) {
    for (let i = 0; i < 64; i++)
      d[i] =
        measured[i] +
        (measured[i] === 127 ? level : measured[i] === -128 ? -level : 0);
    for (let n = 0; n < 2; n++) {
      pass(d, temp, basis);
      pass(temp, d, basis);
      for (let i = 0; i < 64; i++)
        d[i] = Math.round(d[i] / quant[i]) * quant[i];
      if (refine && n) coefficients.set(d);
      pass(d, temp, integer, 2048);
      pass(temp, d, integer, 262144);
      if (!n) constrain();
    }
    return exact(refine);
  }

  // Clipping on thick black strokes biases the first quantized estimate.
  // Correct the strongest remaining frequency one step at a time. Stop
  // early on a poor fit, and still require exact equality at all 64 points.
  function exact(refine: boolean) {
    for (let n = 0; ; n++) {
      let error = 0;
      for (let i = 0; i < 64; i++) {
        const diff =
          measured[i] - Math.max(-128, Math.min(127, Math.round(d[i])));
        error += diff * diff;
        temp[i] = diff;
      }
      if (!error) return true;
      if (!refine || n >= 8 || error > 512) return false;
      pass(temp, d, basis);
      pass(d, temp, basis);
      let best = 0;
      for (let i = 1; i < 64; i++)
        if (Math.abs(temp[i]) / quant[i] > Math.abs(temp[best]) / quant[best])
          best = i;
      if (Math.abs(temp[best]) < 0.2 * quant[best]) return false;
      coefficients[best] += Math.sign(temp[best]) * quant[best];
      pass(coefficients, temp, integer, 2048);
      pass(temp, d, integer, 262144);
    }
  }
  return { fit, d, temp };
}

// Quantization disproportionately affects high frequencies. Downweight them
// before testing for a darker local mean. Signed over/undershoot must balance.
function residual(d: Float64Array, temp: Float64Array, quant: Uint8Array) {
  const mass = vector(),
    weight = vector(),
    level = vector();
  function weigh(a: Float64Array) {
    pass(a, temp, basis);
    pass(temp, a, basis);
    for (let i = 0; i < 64; i++) a[i] *= weight[i];
    pass(a, temp, transpose);
    pass(temp, a, transpose);
  }
  return {
    weight,
    level,
    tune(fine: boolean) {
      const min = Math.min(...quant);
      for (let i = 0; i < 64; i++)
        weight[i] = Math.pow(min / quant[i], fine ? 2 : 4);
    },
    estimate(fine: boolean) {
      for (let i = 0; i < 64; i++) {
        mass[i] = Number(d[i] >= (fine ? 92 : 72));
        level[i] = mass[i] * (127 - d[i]);
      }
      weigh(level);
      weigh(mass);
      for (let i = 0; i < 64; i++) level[i] /= Math.max(mass[i], 0.09);
      return level;
    },
  };
}
function balanced(d: Float64Array, n: number, step: number) {
  let sum = 0;
  const x = n & 7,
    y = n >> 3;
  for (let dy = -2; dy <= 2; dy++) {
    if (y + dy < 0 || y + dy >= 8) continue;
    for (let dx = Math.abs(dy) - 2; dx <= 2 - Math.abs(dy); dx++) {
      if (x + dx < 0 || x + dx >= 8) continue;
      const z = 127 - d[n + 8 * dy + dx];
      if (z < 25.5) sum += z;
    }
  }
  return sum <= 2 * step;
}
function findGrid(
  cells: Uint32Array,
  refine: boolean,
  quant: Uint8Array,
  read: (at: number) => void,
  fit: ReturnType<typeof restore>["fit"],
) {
  for (let q = refine ? 61 : 20; q <= 96; q++) {
    const scale = q < 50 ? Math.trunc(5000 / q) : 200 - 2 * q;
    for (let j = 0; j < 64; j++)
      quant[j] = Math.min(255, Math.round((luminance[j] * scale) / 100));
    let score = 0;
    for (let z = 0; z < 6 && z - score <= 2; z++) {
      read(cells[Math.trunc(((z + 0.5) * cells.length) / 6)]);
      if (fit(Math.min(5, quant[0] / 2), refine)) score++;
    }
    if (score >= 4) return q;
  }
  return 0;
}

export function jpegRingingProbe(
  bitmap: Buffer,
  width: number,
  channel?: ((p: number, plain?: boolean) => number) | "luminance",
) {
  const sample =
    channel === "luminance" ? (p: number) => luma(bitmap, p) : channel;
  const measured = vector(),
    quant = new Uint8Array(64);
  const { d, fit, temp } = restore(measured, quant);
  const { tune, estimate, weight, level } = residual(d, temp, quant);
  const probe = { tables, measured, quant, weight, d, level };
  let fine = false;
  function read(at: number, plain = false) {
    for (let j = 0; j < 64; j++) {
      const p = 4 * (at + width * (j >> 3) + (j & 7));
      measured[j] = (sample ? sample(p, plain) : bitmap[p + 1]) - 128;
    }
  }
  // The second pass requires a long stretch of type and a fine luminance
  // table. Both paths must exactly reproduce four of six spaced samples.
  function select(cells: Uint32Array, refine = false) {
    if (cells.length < (refine ? 64 : 8)) return false;
    const quality =
      tryJpegGrid(probe, jpegLuma, cells, read, refine) ??
      findGrid(cells, refine, quant, read, fit);
    if (!quality) return false;
    fine = quality > 60;
    tune(fine);
    return true;
  }
  function recovered(refine: boolean) {
    const step = quant[0];
    if (refine) return fit(step / 2, true) || fit(0, true) || fit(step, true);
    return fit(Math.min(5, step / 2)) || fit(Math.min(10, step)) || fit(2);
  }
  function edge(at: number) {
    read(at);
    // For grained paper require a byte-exact match across the whole cell,
    // including dark strokes and the original clipped background.
    if (channel === "luminance")
      return tryJpegTrial(probe, "luminance", fine) ?? recovered(true);
    if (tryJpegTrial(probe, "edge", fine) ?? (fit(0) || fit(2))) return true;
    if (!sample) return false;
    read(at, true);
    return (
      measured.every((t) => t === 127) &&
      (tryJpegTrial(probe, "plain", fine) ?? fit(0))
    );
  }
  function test(at: number, inside: (n: number) => boolean, refine = false) {
    read(at);
    const native = tryJpegTrial(probe, refine ? "refined" : "normal", fine);
    if (native === false) return;
    if (native === undefined) {
      if (!recovered(refine)) return;
      estimate(fine);
    }
    const limit = fine ? 10 : 32;
    if (level.some((v, i) => v > limit && !inside(i))) return;
    // On a busy edge the fluctuation must dominate a darker local mean.
    if (sample) {
      // Require at least double the background mean even for the faintest
      // fluctuations. A stronger local shade needs triple that evidence.
      return (n: number) =>
        level[n] <= 6 &&
        (level[n] <= 3 ? 2 : 3) * level[n] <= 127 - measured[n];
    }
    if (refine)
      return (n: number) =>
        level[n] <= 6 && (level[n] <= 4 || 2 * level[n] <= 127 - measured[n]);
    return (n: number) =>
      fine
        ? measured[n] >= 92 && (level[n] <= 6 || balanced(d, n, quant[0]))
        : level[n] <= 0.2 * quant[0] && balanced(d, n, quant[0]);
  }
  return { test, select, edge };
}

// With a small colour cast, recover the closest neutral YCbCr triplet
// decoding to the exact observed RGB. Index by R-G and B-G. Only the
// second half allows black clipping. Negating the differences also
// handles white clipping for the same signed range of Cb/Cr offsets.
const colourSpan = 33;
const colourIndex = (r: number, g: number, b: number) =>
  colourSpan * (r - g + 16) + b - g + 16;
const pure = new Uint8Array(colourSpan * colourSpan);
function levels() {
  const size = colourSpan * colourSpan;
  const out = new Int8Array(size * 2).fill(-127),
    cost = new Uint8Array(size * 2).fill(255);
  for (let n = 0; n < 17 * 17; n++) {
    const cb = Math.floor(n / 17) - 8,
      cr = (n % 17) - 8;
    const dr = (91881 * cr + 32768) >> 16;
    const dg = (-22554 * cb - 46802 * cr + 32768) >> 16;
    const db = (116130 * cb + 32768) >> 16;
    const distance = cb * cb + cr * cr;
    for (let y = 0; y <= 16; y++) {
      const r = Math.max(0, y + dr),
        g = Math.max(0, y + dg),
        b = Math.max(0, y + db);
      const min = Math.min(r, g, b);
      if (Math.max(r, g, b) - min > 16) continue;
      const k = colourIndex(r, g, b) + (min === 0 ? size : 0);
      if (y === 0) pure[k - size] = 1;
      if (cost[k] <= distance) continue;
      cost[k] = distance;
      out[k] = y - g;
    }
  }
  return out;
}
const lookup = levels();
const offsets = new Uint8Array(lookup.buffer);
// The Y=255 ambiguity is allowed only to verify a whole unedited bank.
function luma(bitmap: Buffer, p: number, plain = false) {
  const r = bitmap[p + 2],
    g = bitmap[p + 1],
    b = bitmap[p];
  const lo = Math.min(r, g, b),
    hi = Math.max(r, g, b);
  if (bitmap[p + 3] !== 255 || hi - lo > 16) return -1;

  const white = hi === 255;
  const k = white ? colourIndex(-r, -g, -b) : colourIndex(r, g, b);
  if (plain && white && pure[k]) return 255;
  const delta = lookup[k + (white || lo === 0 ? colourSpan * colourSpan : 0)];
  if (delta === -127) return -1;
  return white ? g - delta : g + delta;
}
function whitePaper(pixels: Reading["sample"]["pixels"], i: number) {
  return Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) >= 252;
}
function printCast({
  bitmap,
  width,
  word: r,
  sample: { bounds: b, ink, pixels, data },
}: Reading) {
  let dark = 0,
    distinct = 0,
    warm = 0,
    cold = 0,
    halo = 0;
  for (let y = r.y; y < r.y + r.h; y++) {
    let i = (y - b.y) * b.w + r.x - b.x,
      p = 4 * (y * width + r.x);
    for (let x = r.x; x < r.x + r.w; x++, i++, p += 4) {
      const g = bitmap[p + 1],
        blue = bitmap[p],
        red = bitmap[p + 2];
      if (luma(bitmap, p) < 0) return;
      if (data[i] && !whitePaper(pixels, 3 * i)) return;
      if (g < 150 && ink[i] === 1) {
        dark++;
        warm += Number(red > blue);
        cold += Number(blue > red);
        distinct += Number(Math.abs(red - blue) >= 3);
      }
      halo += Number(!data[i] && g < 247);
    }
  }
  if (dark >= 100 && halo >= 30)
    return dominantCast(dark, distinct, warm, cold);
}
function dominantCast(
  dark: number,
  distinct: number,
  warm: number,
  cold: number,
) {
  if (Math.max(warm, cold) < 0.85 * dark || distinct < 0.75 * dark) return;
  return warm > cold ? 1 : -1;
}
export function chromaticReading(raw: Reading) {
  if (Math.min(raw.word.w, raw.word.h) < 64) return;
  const sign = tryJpegCast(raw, offsets) ?? printCast(raw);
  if (!sign) return;
  const { bitmap } = raw;
  return {
    read: (p: number, plain = false) => luma(bitmap, p, plain),
    candidate(p: number) {
      const g = bitmap[p + 1],
        b = bitmap[p],
        r = bitmap[p + 2];
      const high = Math.max(r, g, b);
      return (
        high <= 253 && high - Math.min(r, g, b) <= 6 && sign * (r - b) >= 0
      );
    },
  };
}

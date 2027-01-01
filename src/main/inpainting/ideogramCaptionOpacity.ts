import { tryBalloonOpacity } from "../runtimeSupport/nativeEdgeTone";
import type { Ink } from "./ideogramInk";
import { expandRect, type PixelRect } from "./maskGeometry";
import { dilateBinaryMaskDisk as grow } from "./patternMaskMorphology";

type Crop = Ink & { inkBounds?: PixelRect | null };
type Sample = { crop: Crop; frame: PixelRect; decoded: Buffer };

function neutral(b: Buffer, i: number) {
  return (
    b[i + 3] === 255 &&
    Math.abs(b[i] - b[i + 1]) <= 5 &&
    Math.abs(b[i + 2] - b[i + 1]) <= 5
  );
}

function visit(
  { crop, frame: f, decoded }: Sample,
  sample: (i: number, source: number, prediction: number) => void,
) {
  const { original, width } = crop;
  for (let y = f.y; y < f.y + f.h; y++) {
    let i = y * width + f.x;
    for (let x = 0; x < f.w; x++, i++) {
      const j = 4 * i;
      if (!neutral(original, j)) return false;
      sample(i, original[j + 1], decoded[j + 1]);
    }
  }
  return true;
}

// Artwork viewed through a white translucent panel has C = a + (1-a/255) P.
// Fit a from visible dark strokes, where that equation is well conditioned.
function transmissionSamples(s: Sample, pixels: Buffer) {
  const hist = new Uint32Array(256);
  let marks = 0,
    cleared = 0,
    selected = 0,
    lost = 0,
    evidence = 0;
  const valid = visit(s, (i, a, b) => {
    if (s.crop.stencil[i]) {
      selected++;
      if (a < 65) marks++;
      if (a > 150 && b < 90) {
        cleared++;
        if (pixels[i * 4 + 1] < 116) lost++;
      }
      return;
    }
    if (b > 62) return;
    evidence++;
    hist[Math.max(0, Math.round((255 * (a - b)) / (255 - b)))]++;
  });
  if (valid) return { hist, marks, cleared, selected, lost, evidence };
}
type Banks = NonNullable<ReturnType<typeof transmissionSamples>>;
function measuredOpacity({ hist, marks, cleared, selected, evidence }: Banks) {
  if (
    selected < 1800 ||
    marks < 0.025 * selected ||
    cleared < 0.08 * selected ||
    evidence < 260
  )
    return;
  let remaining = evidence / 2;
  for (let a = 0; a < hist.length; a++) {
    remaining -= hist[a];
    if (remaining > 0) continue;
    if (a >= 48 && a <= 210) return a;
    return;
  }
}

function lighten(g: number, a: number) {
  return Math.round(g + ((255 - g) * a) / 255);
}

// Independently test bright paper, screen midtones and both sides of the
// crop. A flat grey mark or a single boundary line is insufficient evidence.
function agrees(s: Sample, opacity: number) {
  const f = s.frame;
  let total = 0,
    matches = 0,
    light = 0,
    mid = 0,
    left = 0,
    right = 0;
  visit(s, (i, a, b) => {
    if (s.crop.stencil[i]) return;
    total++;
    if (Math.abs(a - lighten(b, opacity)) > 20) return;
    matches++;
    if (b > 215) light++;
    else if (b > 72) mid++;
    else if (i % s.crop.width < f.x + f.w * 0.5) left++;
    else right++;
  });
  return (
    matches >= 0.9 * total &&
    Math.min(light, mid) >= 0.055 * total &&
    Math.min(left, right) >= Math.max(40, 0.04 * total)
  );
}

// In a small screened balloon the contour can be closer to the type than
// the composite padding. Keep a new, duplicate contour out of the pale
// margin. Protect the actual core and dark detached punctuation as well.
function duplicateContourGuard(c: Crop, pixels: Buffer, core: Uint8Array) {
  const { original, stencil, width, height } = c;
  if (core.length !== stencil.length) return;
  const guard = grow(core, width, height, 5);
  let area = 0,
    paper = 0,
    dark = 0,
    added = 0;
  for (let i = 0; i < stencil.length; i++) {
    if (!stencil[i] || guard[i]) continue;
    const k = 4 * i;
    if (!neutral(original, k)) return;
    const v = original[k + 1];
    area++;
    paper += Number(v >= 225);
    added += Number(v >= 190 && pixels[k + 1] < 130);
    if (v < 110) {
      dark++;
      guard[i] = 1;
    }
  }
  if (
    area < 128 ||
    paper < 0.7 * area ||
    dark > 0.015 * area ||
    added < Math.max(10, 0.02 * area)
  )
    return;
  return guard;
}

function restoreSmallMargin(c: Crop, pixels: Buffer, core?: Uint8Array) {
  if (!core) return;
  const guard = duplicateContourGuard(c, pixels, core);
  if (!guard) return;
  const { original, stencil, width, height } = c;
  const keep = grow(guard, width, height, 2);
  for (let i = 0; i < keep.length; i++) {
    if (!stencil[i] || guard[i]) continue;
    const k = 4 * i;
    if (keep[i]) {
      for (let p = k; p < k + 3; p++)
        pixels[p] = Math.round((original[p] + pixels[p]) / 2);
    } else pixels.writeUInt32LE(original.readUInt32LE(k), k);
  }
}

/** Ideogram sometimes removes an entire translucent caption box along with
 * the type. Restore its measured opacity over the generated art. Keep the
 * original compositor, acceptance check and all unselected pixels intact. */
export function restoreCaptionOpacity(
  crop: Crop,
  decoded: Buffer,
  pixels: Buffer,
  core?: Uint8Array,
) {
  const { width, height, inkBounds: b } = crop;
  if (!b) return;
  if (b.w * b.h <= 8192) restoreSmallMargin(crop, pixels, core);
  if (!canMeasureOpacity(b)) return;
  if (tryBalloonOpacity(crop, b, decoded, pixels, core)) return;
  const frame = expandRect(b, width, height, 12);
  const s = { crop, frame, decoded };
  const banks = transmissionSamples(s, pixels);
  if (!banks) return;
  const aligned = measuredOpacity(banks);
  const opacity =
    aligned && agrees(s, aligned) ? aligned : screenOpacity(s, banks);
  if (!opacity) return;
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let i = y * width + b.x, end = i + b.w; i < end; i++) {
      if (!crop.stencil[i]) continue;
      const j = 4 * i;
      pixels.fill(lighten(decoded[j + 1], opacity), j, j + 3);
    }
  }
}

function canMeasureOpacity(b: PixelRect) {
  return Math.min(b.w, b.h) >= 46 && b.w * b.h <= 360000;
}

// The dots behind a translucent balloon can move by a few pixels when the
// model redraws them. Their mean darkness and contrast still scale by the
// same transmission. Measure both on the exposed side of each ink edge,
// independently of the screen phase.
const tile = 12;
function screenEdge({ crop, decoded }: Sample, x: number, y: number) {
  const { stencil, original, width } = crop;
  let n = 0,
    s = 0,
    d = 0,
    ss = 0,
    dd = 0,
    pen = 0;
  for (let j = 0; j < tile; j++) {
    let k = (y + j) * width + x;
    for (let i = 0; i < tile; i++, k++) {
      if (stencil[k]) continue;
      const a = 255 - original[k * 4 + 1],
        b = 255 - decoded[k * 4 + 1];
      n++;
      s += a;
      d += b;
      ss += a * a;
      dd += b * b;
      if (a > 125) pen++;
    }
  }
  if (n < 0.36 * tile * tile || n === tile * tile || d / n < 24 || s / n < 8)
    return;
  const variance = dd - (d * d) / n;
  if (variance < 24 * 24 * n) return;
  const mean = s / d,
    spread = Math.sqrt(Math.max(ss - (s * s) / n, 0) / variance);
  return { mean, spread, pen: pen / n, density: d / n };
}
type ScreenEdge = NonNullable<ReturnType<typeof screenEdge>>;
function exposedTone({ mean, spread, pen }: ScreenEdge) {
  return (
    pen <= 0.05 &&
    mean >= 0.13 &&
    mean <= 0.64 &&
    spread >= 0.13 &&
    spread <= 0.67 &&
    Math.abs(mean - spread) < 0.16
  );
}
function screenMeasurements(s: Sample) {
  const { frame: f } = s;
  const votes: { gain: number; quarter: number; density: number }[] = [];
  let possible = 0;
  for (let y = f.y; y <= f.y + f.h - tile; y += tile)
    for (let x = f.x; x <= f.x + f.w - tile; x += tile) {
      const detail = screenEdge(s, x, y);
      if (!detail) continue;
      possible++;
      if (!exposedTone(detail)) continue;
      const quarter =
        Number(2 * (x - f.x) + tile > f.w) +
        2 * Number(2 * (y - f.y) + tile > f.h);
      votes.push({
        gain: 0.65 * detail.spread + 0.35 * detail.mean,
        quarter,
        density: detail.density,
      });
    }
  if (votes.length >= 22 && votes.length >= 0.82 * possible) return votes;
}
function lostScreen({ frame }: Sample, { selected, marks, lost }: Banks) {
  return (
    Math.min(frame.w, frame.h) >= 142 &&
    selected >= 8200 &&
    marks >= 0.065 * selected &&
    lost >= 0.032 * selected
  );
}
function screenOpacity(s: Sample, banks: Banks) {
  if (!lostScreen(s, banks)) return;
  const votes = screenMeasurements(s);
  if (!votes) return;
  const signal = votes.sort((a, b) => a.gain - b.gain)[votes.length >> 1].gain;
  const tally = [0, 0, 0, 0];
  let shades = 0,
    high = 0,
    n = 0;
  for (const v of votes) {
    if (Math.abs(v.gain - signal) > 0.11) continue;
    n++;
    tally[v.quarter]++;
    if (v.density < 64) shades++;
    if (v.density > 80) high++;
  }
  if (
    n >= 0.55 * votes.length &&
    Math.min(...tally) >= 2 &&
    Math.min(shades, high) >= 5
  )
    return Math.round(255 * (1 - signal));
}

import type { MeasuredPaperPatch } from "./inpaintingEngine";
import { trySoundBackdrop } from "../runtimeSupport/nativeSoundPaper";
import { backgroundSoundInk } from "./backgroundSoundInk";
import type { BackgroundSound } from "../application/backgroundSoundEvidence";
import { continueSpeedLines } from "./ideogramSpeedLines";
import type { PixelRect } from "./maskGeometry";
import type { PaperSelection } from "./qwenAutomaticDialogue";

type Field = Pick<BackgroundSound, "ink" | "open"> & {
  w: number;
  h: number;
  tone: Float32Array;
};

function samplePaper(f: Field, o: PaperSelection, b: PixelRect) {
  const { ink, open, tone, w } = f;
  const queue = new Int32Array(tone.length);
  let known = 0,
    hidden = 0;
  for (let i = 0; i < ink.length; i++) {
    if (ink[i]) {
      hidden++;
      continue;
    }
    if (!open[i]) continue;
    const k = ((b.y + Math.floor(i / w)) * o.width + b.x + (i % w)) * 4;
    const blue = o.bitmap[k],
      green = o.bitmap[k + 1],
      red = o.bitmap[k + 2];
    const low = Math.min(blue, green, red);
    if (low < 145 || Math.max(blue, green, red) - low > 10) return;
    tone[i] = (blue + green * 2 + red) / 4;
    queue[known++] = i;
  }
  if (hidden && known >= 0.5 * hidden) return { queue, known, hidden };
}

// The nearest paper can be on the other side of a solid white balloon.
// Propagate only through the connected, visible backdrop, never from the
// balloon or a protected figure. Smooth the underpainting in both axes.
function continuePaper(f: Field, queue: Int32Array, known: number) {
  const { w, ink, tone } = f;
  let end = known;
  const steps = [-w, -1, 1, w];
  const adjacent = (i: number, j: number) => Math.abs((i % w) - (j % w)) <= 1;
  for (let k = 0; k < end; k++) {
    const i = queue[k];
    for (const d of steps) {
      const j = i + d;
      if (!ink[j] || tone[j] || !adjacent(i, j)) continue;
      tone[j] = tone[i];
      queue[end++] = j;
    }
  }
  const average = (i: number) => {
    let sum = 0,
      ct = 0;
    for (const d of steps) {
      const j = i + d;
      if (!tone[j] || !adjacent(i, j)) continue;
      sum += tone[j];
      ct++;
    }
    return sum / ct;
  };
  for (let round = 0; round < 18; round++) {
    for (let k = known; k < end; k++) {
      const i = queue[k];
      tone[i] += 1.45 * (average(i) - tone[i]);
    }
  }
  return end;
}

function detachedTone({ tone, w }: Field, i: number) {
  let sum = 0,
    weight = 0;
  for (let y = -24; y <= 24; y += 3)
    for (let x = -24; x <= 24; x += 3) {
      const j = i + x + y * w;
      if (!tone[j] || (i % w) + x !== j % w) continue;
      const scale = 1 / (1 + x * x + y * y);
      sum += tone[j] * scale;
      weight += scale;
    }
  return weight ? sum / weight : 0;
}

function estimateTone(f: Field, o: PaperSelection, b: PixelRect) {
  const paper = samplePaper(f, o, b);
  if (!paper) return false;
  const { queue, known, hidden } = paper;
  const end = continuePaper(f, queue, known);
  if (known + hidden - end > 0.05 * hidden) return false;
  // Small detached tips between foreground objects may have no 4-connected
  // paper. Still require a measured sample of the visible backdrop nearby.
  if (end === known + hidden) return true;
  for (let i = 0; i < f.ink.length; i++) {
    if (!f.ink[i] || f.tone[i]) continue;
    f.tone[i] = detachedTone(f, i);
    if (!f.tone[i]) return false;
  }
  return true;
}

const radius = 5;
// Only complete patches of real, untouched background are eligible. Neither
// a part of a letter nor a stroke of foreground art can be a texture sample.
function samples(f: Field) {
  const { ink, open, w } = f;
  const offsets: number[] = [];
  for (let y = -radius; y <= radius; y++)
    for (let x = -radius; x <= radius; x++) offsets.push(y * w + x);
  const centers = new Int32Array(ink.length);
  let count = 0;
  for (let i = radius * w; i < ink.length - radius * w; i++) {
    if (i % w < radius || i % w >= w - radius || !open[i] || ink[i]) continue;
    if (offsets.every((d) => open[i + d] && !ink[i + d])) centers[count++] = i;
  }
  return { offsets, donors: centers.subarray(0, count) };
}

// Match both the surrounding exposed texture and the lower confidence
// estimate under the strokes. A bounded deterministic sample avoids an
// all-pairs search and keeps previews and final output identical.
function match(
  f: Field,
  x: number,
  y: number,
  donors: Int32Array,
  taps: number[],
) {
  const { ink, tone, w } = f,
    i = x + y * w;
  let error = Infinity,
    best = 0;
  let seed = Math.imul(i + 31, 16807) >>> 0;
  for (let k = 0; k < 160; k++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = donors[seed % donors.length];
    let cost = 0.008 * (((j % w) - x) ** 2 + (Math.floor(j / w) - y) ** 2);
    for (let t = 0; t < taps.length; t += 2) {
      const d = taps[t];
      const delta = tone[i + d] - tone[j + d];
      cost += delta * delta * (ink[i + d] ? 0.15 : 1);
      if (cost > error) break;
    }
    if (cost < error) {
      error = cost;
      best = j;
    }
  }
  return best;
}

function transferTexture(f: Field) {
  const { ink, open, tone, w, h } = f;
  const { offsets, donors } = samples(f);
  if (donors.length < 64) return;
  const sums = new Float32Array(ink.length),
    weights = new Float32Array(ink.length);
  function blendPatch(x: number, y: number) {
    const i = x + y * w;
    if (!ink[i] && !offsets.some((d) => ink[i + d])) return;
    const taps = offsets.filter(
      (d) => open[i + d] && Math.abs(((i + d) % w) - x) <= radius,
    );
    const donor = match(f, x, y, donors, taps);
    for (const d of taps) {
      const j = i + d;
      if (!ink[j]) continue;
      const weight =
        1 / (1 + Math.abs(x - (j % w)) + Math.abs(y - Math.floor(j / w))) ** 3;
      sums[j] += weight * tone[donor + d];
      weights[j] += weight;
    }
  }
  for (let y = 0; y < h; y += 4)
    for (let x = 0; x < w; x += 4) blendPatch(x, y);
  for (let i = 0; i < tone.length; i++)
    if (weights[i]) tone[i] = sums[i] / weights[i];
}

/** A repeated brush effect can be much larger than the detected lettering,
 * with dialogue and character art *inside* its box. A page-sized model fill
 * would draw over them. Own only the visible strokes in a measured light
 * monochrome background. Other selections use the usual SFX planner. */
export function measureSoundBackground(
  o: PaperSelection,
  bounds: PixelRect,
): MeasuredPaperPatch | undefined {
  const { width, height, bitmap } = o;
  const field = backgroundSoundInk({ width, height, data: bitmap }, bounds);
  if (!field) return;
  if (field.speedLines) return continueSpeedLines(o, bounds, field);
  const measured = trySoundBackdrop(o, bounds, field);
  if (measured !== undefined) return measured ?? undefined;
  const { ink, open } = field;
  const f = {
    ink,
    open,
    w: bounds.w,
    h: bounds.h,
    tone: new Float32Array(ink.length),
  };
  if (!estimateTone(f, o, bounds)) return;
  transferTexture(f);
  const pixels = new Uint8Array(ink.length * 3);
  for (let i = 0; i < ink.length; i++)
    if (ink[i]) pixels.fill(Math.round(f.tone[i]), 3 * i, 3 * i + 3);
  return { bounds, data: ink, pixels };
}

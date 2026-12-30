import { fadingScreenTone } from "./fadingScreenTone";
import { distanceToMask } from "./pageMaskComposite";
import { visitMaskComponents } from "./rasterMasks";
import type { recoverBalloonDots } from "./transparentBalloonScreen";

type Field = Parameters<typeof recoverBalloonDots>[0] & { bank: Uint8Array };
type Tone = NonNullable<ReturnType<typeof fadingScreenTone>>;
function printed(t: Field) {
  const { active, gray, core, current } = t;
  let n = 0,
    changed = 0,
    white = 0,
    dark = 0,
    keys = 0;
  for (let i = 0; i < active.length; i++) {
    if (!active[i]) continue;
    n++;
    if (gray[i] !== current[i]) changed++;
    if (gray[i] >= 232) white++;
    if (core[i]) keys++;
    if (core[i] && gray[i] < 65) dark++;
  }
  return (
    n > 5000 &&
    changed > 0.65 * n &&
    keys >= 0.15 * n &&
    white > 0.2 * n &&
    dark > 0.18 * keys
  );
}
// A valid fade is still not a reason to touch a successful reconstruction.
// Require signed exposure drift as well as a material loss of phase.
function shifted(t: Field, fit: Tone) {
  const { active, current } = t;
  let residual = 0,
    total = 0,
    n = 0;
  for (let i = 0; i < active.length; i++) {
    if (!active[i]) continue;
    const d = current[i] - fit.pixels[i];
    residual += Math.abs(d);
    total += d;
    n++;
  }
  return (
    Math.abs(total) > 2.5 * n && residual > n * Math.max(11, fit.error * 1.7)
  );
}
function runsIntoPaper(t: Field, runs: readonly number[]) {
  let edited = 0,
    exterior = 0;
  for (let k = 0; k < runs.length; k += 2)
    for (let i = runs[k]; i < runs[k + 1]; i++) {
      if (t.active[i]) edited++;
      else if (t.bank[i]) exterior++;
    }
  return edited > 1 && exterior >= 4;
}
// Screen tones must not take the place of a pen stroke entering the text
// from the surrounding art, even if its measured width is only one pixel.
function crosses(t: Field, fit: Tone, ink: Uint8Array) {
  const { w, h } = t.frame;
  const dark = ink.map((v, i) => Number(v < 76 && v < fit.pixels[i] - 34));
  let found = false;
  visitMaskComponents(dark, w, h, 9, (runs) => {
    if (runsIntoPaper(t, runs)) found = true;
  });
  return found;
}
function opaque(t: Field, fit: Tone, i: number) {
  const { w } = t.frame;
  if (
    !t.owner[i] ||
    t.gray[i] < 232 ||
    i < w ||
    i >= t.gray.length - w ||
    i % w === 0 ||
    i % w === w - 1
  )
    return false;
  let sum = 0,
    base = 0;
  for (let y = -1; y <= 1; y++)
    for (let x = -1; x <= 1; x++) {
      const j = i + y * w + x;
      sum += t.gray[j];
      base += fit.pixels[j];
    }
  return sum > 9 * 216 && base < 9 * 230 && sum > base + 9 * 18;
}
type Extent = { near: Float32Array; gap: Float32Array };
// A few white pixels of the original ruby outline may be beyond the
// model's composite. They still need the same balloon and hard write mask.
function extension(t: Field, runs: readonly number[], area: number, d: Extent) {
  let touching = 0;
  const extra: number[] = [];
  for (let k = 0; k < runs.length; k += 2)
    for (let i = runs[k]; i < runs[k + 1]; i++) {
      if (t.active[i]) continue;
      if (d.gap[i] > 7.5 || d.near[i] > 15 || !t.bank[i]) return;
      if (d.gap[i] <= 2) touching++;
      extra.push(i);
    }
  if (9 * extra.length <= area && touching >= 0.2 * extra.length) return extra;
}
function includeEdges(t: Field, fit: Tone) {
  const { w, h } = t.frame;
  const white = t.gray.map((_, i) => Number(opaque(t, fit, i)));
  const ext = {
    near: distanceToMask(t.core, w, h),
    gap: distanceToMask(t.active, w, h),
  };
  visitMaskComponents(white, w, h, 30, (runs, area) => {
    const extra = extension(t, runs, area, ext);
    if (extra) for (const i of extra) t.active[i] = 1;
  });
}

export function recoverFadingDots(t: Field) {
  if (!printed(t)) return;
  const fit = fadingScreenTone(t);
  if (!fit || !shifted(t, fit)) return;
  if (crosses(t, fit, t.gray) || crosses(t, fit, t.current)) return;
  includeEdges(t, fit);
  return fit.pixels;
}

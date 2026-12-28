import { sameSoundFrame } from "../ideogramReviewedSound";
import { fluxFeatherDistanceSq } from "./fluxFeather";
import { screenLuma } from "./ideogramScreen";
import type { SoundImage, SoundWindows } from "./ideogramSideCaption";

type Field = SoundImage & { owns: (i: number) => boolean };
type Rule = { y: number; left: number; right: number };
const offsets = [-1, 0, 1];

function ridge(s: Buffer, p: number, stride: number) {
  const v = screenLuma(s, p);
  return (
    v >= 202 &&
    v > screenLuma(s, p - stride) &&
    v > screenLuma(s, p + stride) &&
    v >= screenLuma(s, p - 2 * stride) + 14 &&
    v >= screenLuma(s, p + 2 * stride) + 14
  );
}
// Only an axis-aligned rule with one clear maximum can establish a row.
function row(f: Field, begin: number, end: number) {
  const { box: b, source, width } = f;
  let found: number | undefined;
  for (let y = begin; y < end; y++) {
    let peaks = 0;
    for (let x = b.x; x < b.x + b.w; x += 4)
      if (ridge(source, 4 * (y * width + x), 4 * width)) peaks++;
    if (4 * peaks < 0.86 * b.w) continue;
    if (found !== undefined) return;
    found = y;
  }
  return found;
}

function header(f: Field, y: number) {
  const { box: b, width, source } = f;
  const on = (x: number) => ridge(source, 4 * (y * width + x), 4 * width);
  let left = b.x + Math.floor(b.w / 2),
    right = left;
  while (left > 0 && on(left - 1)) left--;
  while (right < width && on(right)) right++;
  if (
    left < 6 ||
    right > width - 6 ||
    right - left > 1.4 * b.w ||
    left > b.x + 0.09 * b.w ||
    right < b.x + 0.91 * b.w
  )
    return;
  if (doubleRule(f, { y, left, right })) return { left, right };
}

function light(s: Buffer, p: number) {
  return Math.min(s[p], s[p + 1], s[p + 2]);
}

function stripe(f: Field, v: number, left: number, right: number) {
  const { width, source } = f;
  let pale = 0,
    colour = 0;
  for (let x = left; x < right; x++) {
    const p = 4 * (v * width + x);
    if (source[p + 3] !== 255) return;
    const lo = light(source, p);
    if (lo > 220) pale++;
    if (Math.max(source[p], source[p + 1], source[p + 2]) - lo > 36) colour++;
  }
  return { pale, colour };
}
// The thin header and its heavier white companion must terminate together
// on coloured stock. A panel edge, a single underline or a gutter is not enough.
function doubleRule(f: Field, { y, left, right }: Rule) {
  const { width, source } = f;
  let bold = 0,
    tint = 0,
    start: number | undefined;
  for (let v = y - 2; v < f.box.y; v++) {
    const band = stripe(f, v, left, right);
    if (!band) return false;
    const { pale, colour } = band;
    if (v <= y + 1) continue;
    if (colour > 0.85 * (right - left)) tint++;
    if (pale <= 0.92 * (right - left)) continue;
    start ??= v;
    if (v !== start + bold) return false;
    if (
      [left - 4, right + 3].some(
        (x) => light(source, 4 * (v * width + x)) > 210,
      )
    )
      return false;
    bold++;
  }
  return bold >= 3 && bold <= 12 && tint >= 3;
}

function coverage(profile: number[], n: number) {
  const [a, b, c] = profile.map((v) => v / n);
  if (b > 0.65 && b < 0.98 && Math.min(a, c) > 0.1 && Math.max(a, c) < b - 0.08)
    return [a, b, c];
}
function unedited(f: Field, k: number) {
  for (let d = -2; d <= 2; d++) {
    const i = k + d * f.width;
    if (
      f.mask[i] ||
      f.source.readUInt32LE(4 * i) !== f.result.readUInt32LE(4 * i)
    )
      return false;
  }
  return true;
}
// Require both ends of the lower rule in unedited artwork. Interpolate
// the background from the two banks before measuring white ink coverage.
function flank(f: Field, y: number, start: number, step: number) {
  const { source: s, width } = f,
    stride = 4 * width;
  const at = (u: number) => y * width + start + step * u;
  if (ridge(s, at(-4) * 4, stride)) return;
  const profile = [0, 0, 0];
  let seen = 0;
  for (let u = 2; u < 48; u++) {
    const k = at(u),
      p = 4 * k;
    if (!ridge(s, p, stride) || !unedited(f, k)) return;
    const a = screenLuma(s, p - 2 * stride),
      b = screenLuma(s, p + 2 * stride);
    if (Math.abs(a - b) > 25 || Math.max(a, b) > 214) continue;
    for (const d of offsets) {
      const base = ((2 - d) * a + (2 + d) * b) / 4;
      profile[d + 1] += (screenLuma(s, p + d * stride) - base) / (255 - base);
    }
    seen++;
  }
  if (seen >= 24) return coverage(profile, seen);
}

function lettering(f: Field, y: number) {
  const { box: b, source: s, result: r, width, owns } = f;
  const ink = new Uint32Array(4);
  for (let v = b.y; v < y - 4; v += 3)
    for (let x = 0; x < b.w; x += 3) {
      const k = v * width + b.x + x;
      if (
        owns(k) &&
        light(s, k * 4) > 224 &&
        light(s, k * 4) - light(r, k * 4) > 32
      )
        ink[Math.floor((x * 4) / b.w)]++;
    }
  const area = (b.w * (y - b.y)) / 36;
  return ink.every((v) => v > 0.025 * area && v < 0.4 * area);
}

function clearRule(f: Field, p: number) {
  for (let d = -2; d <= 2; d++) {
    const q = p + d * 4 * f.width;
    if (f.source[q + 3] !== 255 || f.result[q + 3] !== 255) return false;
  }
  return screenLuma(f.source, p) >= 210 && light(f.source, p) >= 150;
}

function missing(f: Field, { y, left, right }: Rule) {
  const { width, source: s, result: r, owns } = f;
  let n = 0,
    run = 0,
    longest = 0,
    thin = 0;
  for (let x = left + 2; x < right - 2; x++) {
    const k = y * width + x,
      p = 4 * k;
    if (!clearRule(f, p)) return false;
    if (ridge(s, p, width * 4)) thin++;
    if (
      owns(k) &&
      screenLuma(s, p) - screenLuma(r, p) > 24 &&
      !ridge(r, p, width * 4)
    ) {
      n++;
      longest = Math.max(longest, ++run);
    } else run = 0;
  }
  const length = right - left;
  return thin > 0.9 * length && n > 0.24 * length && longest > 0.075 * length;
}

// Use the compositor's own distance calculation on the original local mask.
// Check the hard limit again for every destination, including feather pixels.
function allowed(c: SoundWindows, y: number) {
  const { bounds: b, data } = c.inpaintCompositeMasks[0],
    hard = c.inpaintWindowMasks[0],
    radius = c.inpaintCompositeFeatherPx[0];
  if (
    c.inpaintWindowMasks.length !== 1 ||
    hard !== c.inpaintWindowConstraints[0] ||
    !sameSoundFrame(b, hard.bounds) ||
    data.length !== b.w * b.h ||
    hard.data.length !== data.length
  )
    return;
  const distance = fluxFeatherDistanceSq(
    data,
    b.w,
    { x: 0, y: y - b.y - 1, w: b.w, h: 3 },
    radius,
    hard.data,
  );
  if (!distance) return;
  return (x: number, row: number) => {
    const u = x - b.x,
      v = row - b.y;
    return (
      u >= 0 &&
      u < b.w &&
      !!hard.data[v * b.w + u] &&
      distance(u, v) < radius * radius
    );
  };
}

// Reconstruct only the measured light over the generated artwork. White
// letters crossing the rule must contribute neither pigment nor shape.
function paint(
  f: Field,
  rule: Rule,
  a: number[],
  b: number[],
  c: SoundWindows,
) {
  const { box, width, source: s, result: r, mask } = f;
  const { y, left, right } = rule;
  const permit = allowed(c, y);
  if (!permit) return;
  for (const d of offsets)
    for (
      let x = Math.max(box.x, left + 2);
      x < Math.min(right - 2, box.x + box.w);
      x++
    ) {
      const k = y * width + x,
        i = k + d * width,
        p = i * 4;
      if (
        !mask[i] ||
        !permit(x, y + d) ||
        s.readUInt32LE(p) === r.readUInt32LE(p)
      )
        continue;
      const before = screenLuma(r, 4 * (k - 2 * width)),
        after = screenLuma(r, 4 * (k + 2 * width));
      const t = (x - left) / (right - left),
        gain = (1 - t) * a[d + 1] + t * b[d + 1];
      const value = screenLuma(r, p);
      const base = Math.min(value, ((2 - d) * before + (2 + d) * after) / 4);
      const delta = Math.max(0, Math.round(base + (255 - base) * gain - value));
      for (let j = p; j < p + 3; j++) r[j] = Math.min(255, r[j] + delta);
    }
}

export function preserveWhiteRule(
  image: SoundImage,
  c: SoundWindows,
  owns: Field["owns"],
) {
  const f = { ...image, owns },
    { box: b } = f;
  const distance = Math.ceil(b.h / 6);
  const top = row(f, Math.max(2, b.y - distance), b.y - 6);
  if (top === undefined) return;
  const bounds = header(f, top);
  if (!bounds) return;
  const end = b.y + b.h;
  const y = row(f, end - distance, end - 2);
  if (y === undefined) return;
  const rule = { ...bounds, y };
  const a = flank(f, y, bounds.left, 1),
    right = flank(f, y, bounds.right - 1, -1);
  if (!a || !right || a.some((v, k) => Math.abs(v - right[k]) > 0.13)) return;
  if (missing(f, rule) && lettering(f, y)) paint(f, rule, a, right, c);
}

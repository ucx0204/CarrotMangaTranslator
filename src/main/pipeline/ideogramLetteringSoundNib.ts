import {
  tryNibDirections,
  tryNibOutline,
} from "../runtimeSupport/nativeSoundLayout";
import { tryWholePen } from "../runtimeSupport/nativeLetterArt";
import type { PNG } from "pngjs";
import { selectClearedStrokes } from "./ideogramLetteringSeparation";
import { printWidths } from "./ideogramLetteringSoundInk";
import type { Brush } from "./ideogramLetteringPen";
import type { Letter } from "./ideogramLetteringHangul";
import { checkedPen } from "./ideogramLetteringSoundPen";
import type { clearedPoints } from "./ideogramLetteringSoundClusters";

type Field = Omit<NonNullable<ReturnType<typeof clearedPoints>>, "points">;
type NibSample = Pick<Field, "pen" | "uniformity">;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const rad = Math.PI / 180;

function direction(hist: Float64Array) {
  let best = 0,
    peak = 0,
    total = 0;
  for (let i = 0; i < hist.length; i++) {
    let smoothed = 0;
    for (let d = -10; d <= 10; d++)
      smoothed += (hist[i + d] ?? 0) * (1 - Math.abs(d) / 11);
    total += hist[i];
    if (smoothed > best) {
      best = smoothed;
      peak = i;
    }
  }
  const strength = best / Math.max(1, total);
  return {
    angle: (peak - 45) * clamp((strength - 0.16) * 4.4, 0, 1),
    strength,
    total,
  };
}

// Read tangent directions directly from the outside edges of the erased
// strokes. White paper and solid black both carry useful handwriting even
// when there is no separate color palette.
function tangent(src: PNG, i: number, r: number, channel = 1) {
  const { data: p, width: w } = src;
  let x = 0,
    y = 0;
  for (let d = -r; d <= r; d++) {
    const row = 4 * (i + d * w) + channel,
      col = 4 * (i + d) + channel;
    x += p[row + 4 * r] - p[row - 4 * r];
    y += p[col + 4 * r * w] - p[col - 4 * r * w];
  }
  const strength = Math.hypot(x, y) / (255 * (2 * r + 1));
  if (strength < 0.54) return;
  const horizontal = Math.abs(y) >= Math.abs(x);
  const slope = horizontal ? -x / y : y / x;
  return { horizontal, angle: Math.round(Math.atan(slope) / rad), strength };
}

type Edge = NonNullable<ReturnType<typeof tangent>>;
function record(hist: Float64Array, edge: Edge) {
  const i = (Math.round(edge.angle / 5) + (edge.horizontal ? 36 : 54)) % 36;
  hist[i] += edge.strength;
}
// Circular smoothing lets a near-horizontal edge cross a bin boundary.
// Fold the two writing axes as well so a taller Korean vowel does not
// outweigh an otherwise correct slant.
function spectrum(hist: Float64Array) {
  const a = new Float64Array(54);
  const total = Math.max(
    1,
    hist.reduce((s, v) => s + v, 0),
  );
  for (let i = 0; i < 36; i++) {
    const n =
      (hist[i] * 2 + hist[(i + 35) % 36] + hist[(i + 1) % 36]) / (total * 4);
    a[i] = n;
    a[36 + (i % 18)] += n;
  }
  return a;
}
export function directionError(
  src: PNG,
  profile: Float64Array | undefined,
  pen: number,
) {
  if (!profile) return 0;
  const r = clamp(Math.round(pen * 0.23), 3, 9);
  const hist = tryNibOutline(src, r) ?? outlineHistogram(src, r);
  return spectrumError(hist, profile);
}
export function spectrumError(hist: Float64Array, profile: Float64Array) {
  const a = spectrum(hist);
  let error = 0;
  for (let i = 0; i < a.length; i++)
    error += Math.abs(a[i] - profile[i]) * (i < 36 ? 0.19 : 0.31);
  return error;
}
function outlineHistogram(src: PNG, r: number) {
  const { width: w, height: h, data } = src;
  const hist = new Float64Array(36);
  for (let y = r; y < h - r; y++)
    for (let x = r; x < w - r; x++) {
      const i = y * w + x,
        k = i * 4 + 3;
      if (
        data[k] < 125 ||
        Math.min(data[k - 4], data[k + 4], data[k - w * 4], data[k + w * 4]) >
          104
      )
        continue;
      const edge = tangent(src, i, r, 3);
      if (edge) record(hist, edge);
    }
  return hist;
}
const bins = 7;
function trackEdge(tiles: Float64Array, x: number, y: number, e: Edge) {
  const k = (Math.floor(x * bins) + Math.floor(y * bins) * bins) * 3;
  // At a diagonal, horizontal and vertical slants become ambiguous.
  const weight = e.strength * (1 - (e.angle / 45) ** 2);
  tiles[k] += e.angle * weight;
  tiles[k + 1] += weight;
  tiles[k + 2] += e.strength;
}
// Follow the original sweep at this position. Edges of a sparse voicing
// mark or a row of dots should not set the angle of a whole syllable.
function localSlant(tiles: Float64Array, x: number, y: number, base: number) {
  let angle = 0,
    weight = 0,
    total = 0;
  for (let i = 0; i < bins * bins; i++) {
    const u = ((i % bins) + 0.5) / bins - x,
      v = (Math.floor(i / bins) + 0.5) / bins - y;
    const f = Math.exp(-26 * (u * u + v * v));
    angle += f * tiles[3 * i];
    weight += f * tiles[i * 3 + 1];
    total += f * tiles[i * 3 + 2];
  }
  const confidence = weight / Math.max(total, 35);
  const local = (angle * rad) / Math.max(weight, 1);
  return clamp(base + (local - base) * 0.68 * confidence, -0.31, 0.31);
}

// Two readings of a stroke: a local turn, or the swing of the whole
// hand. Only compare them after laying out the Hangul at the target size.
export function strokeSlant(
  nib: SoundNib,
  x: number,
  y: number,
  i: number,
  whole: boolean,
) {
  const heavy = clamp((nib.pen - 0.065) * 19, 0, 1);
  const base = clamp(
    nib.across * (0.006 - 0.0039 * heavy) + nib.stem * heavy * 0.004,
    -0.21,
    0.21,
  );
  if (!whole) return localSlant(nib.tiles, x, y, base);
  return (
    base +
    Math.sin((i + 0.6) * 2.87 + nib.stem * 0.21) *
      (0.039 + nib.swing * 0.13) *
      (1 - 0.55 * heavy)
  );
}
function scanDirections(src: PNG, clean: PNG, r: number, soft: boolean) {
  const { data, width: w, height: h } = src;
  const step = soft ? 4 * r : 4;
  const tiles = new Float64Array(bins * bins * 3),
    hist = new Float64Array(36);
  const cross = new Float64Array(91),
    stem = new Float64Array(91);
  let steep = 0;
  for (let y = r; y < h - r; y++)
    for (let x = r; x < w - r; x++) {
      const i = y * w + x,
        k = i * 4 + 1,
        v = data[k];
      if (v > 132 || clean.data[k] - v < 52) continue;
      if (
        Math.max(
          data[k - step],
          data[k + step],
          data[k - step * w],
          data[k + step * w],
        ) < 151
      )
        continue;
      const edge = tangent(src, i, r);
      if (!edge) continue;
      record(hist, edge);
      trackEdge(tiles, x / w, y / h, edge);
      (edge.horizontal ? cross : stem)[edge.angle + 45] += edge.strength;
      if (Math.abs(edge.angle) > 20) steep += edge.strength;
    }

  return { cross, stem, hist, tiles, steep };
}
function directions(src: PNG, clean: PNG, field: NibSample, soft = false) {
  const { width: w, height: h } = src;
  const r = soft
    ? Math.min(14, Math.ceil(Math.min(w, h) * 0.031))
    : clamp(Math.round(field.pen * Math.sqrt(w * h) * 0.23), 3, 9);
  const { cross, stem, hist, tiles, steep } =
    tryNibDirections(src, clean, r, soft) ??
    scanDirections(src, clean, r, soft);
  const a = direction(cross),
    b = direction(stem);
  return {
    a,
    b,
    tiles,
    profile: spectrum(hist),
    steep: steep / Math.max(1, a.total + b.total),
  };
}

// On a shaded background some of a thick stroke had the same tone as the
// underlying art. Recover those parts from the connected source component.
function wholePen(src: PNG, clean: PNG, field: Field) {
  const native = tryWholePen(src, clean, field.pen, field.density);
  if (native !== undefined) return native;
  const mask = new Uint8Array(src.width * src.height);
  for (let i = 0; i < mask.length; i++)
    if (src.data[i * 4 + 1] < 120) mask[i] = 255;
  const { votes, covered } = selectClearedStrokes(src, clean, mask);
  if (votes < covered * 0.58 || covered > field.density * mask.length * 1.4)
    return field.pen;
  return Math.max(
    field.pen,
    printWidths(mask, src.width)(0.93) / Math.sqrt(mask.length),
  );
}
// Echo placement needs tangent and pressure measurements only. Recovering
// the whole source component is reserved for pens that draw those strokes.
export function nibAngles(src: PNG, clean: PNG, field: NibSample) {
  const edges = directions(src, clean, field);
  const { a, b, steep, tiles, profile } =
    edges.a.total + edges.b.total < 35
      ? directions(src, clean, field, true)
      : edges;
  const across = a.total > Math.max(30, b.total * 0.14) ? a.angle : 0;
  const stem = b.total > Math.max(30, a.total * 0.14) ? b.angle : 0;
  const energy = clamp((steep - 0.095) * 2.3, 0, 1);
  const swing = clamp(1.34 - Math.max(a.strength, b.strength) * 1.47, 0, 1);
  const narrow = clamp((0.395 - field.uniformity) * 5, 0, 1);
  return { across, stem, energy, swing, narrow, tiles, profile };
}
export function soundNib(src: PNG, clean: PNG, field: Field) {
  const { tiles, profile, ...angles } = nibAngles(src, clean, field);
  return {
    ...angles,
    pen: wholePen(src, clean, field),
    tiles,
    profile,
  };
}
export type SoundNib = ReturnType<typeof soundNib>;
function nibBrush(
  nib: SoundNib,
  weight: number,
  angle: number,
  hollow: boolean,
): Brush {
  const { across, stem, energy, swing, narrow } = nib;
  const motion = energy * 0.54 + swing * 0.46;
  const sharp = (energy * 0.55 + narrow * 0.7) * (hollow ? 0.66 : 1);
  return {
    thickness: weight,
    lean: clamp(
      -Math.tan(stem * rad - angle) * 0.8 - 0.065 * motion,
      -0.33,
      0.32,
    ),
    tilt: clamp(
      Math.tan(across * rad - angle) * 0.8 - 0.105 * motion,
      -0.36,
      0.32,
    ),
    round: clamp(1.14 - sharp, 0.13, 1),
    sharp: clamp(sharp, 0.02, 1),
    bend: 0.34 + swing * 1.45,
    taper: clamp(0.16 + 0.67 * sharp + 0.18 * swing, 0.11, hollow ? 0.3 : 0.96),
    rough: 0.06 + 0.31 * narrow,
    dry: narrow * 0.26,
  };
}

// In a narrow double onset the two matching paths can be four or five
// times as tall as they are wide. Keep the vowel at full height while
// giving the short bars and the split legs room to read separately.
function balanceTwins(strokes: Letter["strokes"]) {
  const half = [1, 2, 3].find((n) => {
    if (strokes.length <= 2 * n) return false;
    const gap = strokes[n].xy[0] - strokes[0].xy[0];
    return (
      gap > 15 &&
      strokes.slice(0, n).every(({ xy }, i) => {
        const other = strokes[n + i].xy;
        return (
          xy.length === other.length &&
          xy.every((v, j) => Math.abs(other[j] - v - (j % 2 ? 0 : gap)) < 0.01)
        );
      })
    );
  });
  if (!half) return;
  const left = strokes.slice(0, half).flatMap((s) => s.xy);
  const x = left.filter((_, i) => i % 2 === 0),
    y = left.filter((_, i) => i % 2 === 1);
  const width = Math.max(...x) - Math.min(...x),
    height = Math.max(...y) - Math.min(...y);
  const lift = clamp((height - 2.1 * width) / height, 0, 0.65);
  const mid = Math.min(...y) + height * 0.41;
  const gap = strokes[half].xy[0] - strokes[0].xy[0];
  const grow = Math.min(
    lift * 0.38,
    Math.max(0, ((gap - width) * 0.52) / width),
  );
  for (let i = 0; i < half * 2; i++) {
    const { xy } = strokes[i];
    const cx = Math.min(...x) + width / 2 + (i >= half ? gap : 0);
    for (let j = 0; j < xy.length; j += 2) {
      xy[j] += (xy[j] - cx) * grow;
      xy[j + 1] += (mid - xy[j + 1]) * lift * 0.58;
    }
  }
}
// For a split initial, follow the upper bar into the descending leg.
// The join to the other leg moves with it rather than being stretched
// vertically to fill the traced box of the Japanese character.
function sweepOnset(glyph: Letter, amount: number) {
  const strokes = glyph.strokes.map((s) => ({ ...s, xy: s.xy.slice() }));
  balanceTwins(strokes);
  if (!glyph.split) return strokes;
  for (let i = 2; i < strokes.length; i++) {
    const bar = strokes[i - 2].xy,
      left = strokes[i - 1].xy,
      right = strokes[i].xy;
    if (
      bar.length !== 4 ||
      bar[1] !== bar[3] ||
      left.length !== 6 ||
      right.length !== 6
    )
      continue;
    if (left[4] >= left[0] || right[4] <= right[0]) continue;
    const w = bar[2] - bar[0];
    const h = left[5] - bar[1];
    left[0] += (bar[2] - w * 0.05 - left[0]) * amount;
    left[1] = bar[1];
    left[2] += (bar[0] + w * 0.45 - left[2]) * amount;
    left[3] = bar[1] + h * 0.5;
    right[0] = left[0] * 0.14 + left[2] * 0.86;
    right[1] = bar[1] + h * 0.43;
    right[3] -= h * 0.079 * amount;
  }
  return strokes;
}

function seatJoints(before: Letter["strokes"], after: Letter["strokes"]) {
  for (let i = 0; i < before.length; i++) {
    const branch = before[i].xy;
    if (branch.length !== 4) continue;
    const axis = branch[0] === branch[2] ? 1 : 0;
    for (const end of [0, 2]) {
      const x = branch[end + axis],
        y = branch[end + 1 - axis];
      const j = before.findIndex(
        ({ xy: z }) =>
          z.length === 4 &&
          z[axis] === x &&
          z[2 + axis] === x &&
          y > z[1 - axis] &&
          y < z[3 - axis],
      );
      if (j < 0) continue;
      const z = before[j].xy,
        u = after[j].xy;
      const a = (y - z[1 - axis]) / (z[3 - axis] - z[1 - axis]);
      after[i].xy[end + axis] = u[axis] * (1 - a) + u[2 + axis] * a;
    }
  }
}

// A continuous change of coordinates keeps joined strokes joined. Each
// gesture has its own waist and lift, with less pull in crowded syllables.
export function swingSoundLetter(
  glyph: Letter,
  nib: Pick<SoundNib, "across" | "stem" | "swing" | "energy" | "narrow">,
  index: number,
) {
  const phase = index * 2.87 + nib.across * 0.12 + nib.stem * 0.09;
  const sweep = 0.24 + nib.swing * 0.56 + nib.energy * 0.2;
  const intensity = sweep * (glyph.components > 3 ? 0.72 : 1);
  let line = 0;
  const source = sweepOnset(glyph, 0.41 + intensity * 0.56);
  const strokes = source.map((s) => {
    const xy = s.xy.slice();
    const bias = Math.sin(phase + line * 2.48);
    for (let j = 0; j < xy.length; j += 2) {
      const a = xy[j] / 100,
        b = xy[j + 1] / 100;
      const dx =
        12 * (b * b - b) * Math.sin(phase + 2.14) + 6 * (a - 0.5) * (b - 0.4);
      const dy =
        20 * (a * a - a) * Math.sin(phase - 1.55) + 9 * (a - 0.5) * (b - 0.6);
      xy[j] += dx * intensity * 1.9;
      xy[j + 1] += dy * intensity * 1.62;
    }
    line++;
    const width =
      s.thickness * (1 + bias * intensity * (0.084 + nib.narrow * 0.12));
    return { ...s, xy, thickness: width };
  });
  seatJoints(source, strokes);
  return { ...glyph, strokes };
}

export function movingPen(
  text: string,
  nib: SoundNib,
  weight: number,
  angle: number,
  hollow: boolean,
) {
  const brush = nibBrush(nib, weight, angle, hollow);
  const lift = (g: Letter, i: number) => swingSoundLetter(g, nib, i);
  return checkedPen(text, brush, weight, lift, hollow);
}

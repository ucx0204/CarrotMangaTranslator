import type { ColumnCell } from "./ideogramLetteringColumnInk";
import type { PNG } from "pngjs";
import type { RGB } from "./ideogramLetteringPixels";
import { columnSamples } from "./ideogramLetteringTitlePanels";
import { tryTitleSurvey } from "../runtimeSupport/nativeInkColumns";
import {
  delta,
  findStrokes,
  printedRows,
  type InkLine,
} from "./ideogramLetteringTitleEvidence";

type Samples = ReturnType<typeof columnSamples>;
type Sample = Samples[number];
type Track = InkLine & { reverse?: boolean };
type Reading = { lines: Track[]; changed: Samples };

function tone(data: Buffer, i: number): RGB {
  const k = i * 4;
  return [data[k], data[k + 1], data[k + 2]];
}
function light([r, g, b]: RGB) {
  return 0.3 * r + 0.5 * g + 0.2 * b;
}
function contrast(s: Sample) {
  if (s.flank === undefined || s.opposite === undefined) return 0;
  return light(s.rgb) - (light(s.flank) + light(s.opposite)) / 2;
}
function mass(samples: Samples) {
  return samples.reduce((n, p) => n + p.weight, 0);
}

function visibleLines(points: Samples, vertical: boolean, src: PNG, n: number) {
  const lines = findStrokes(points, vertical, src, vertical ? 21 : 31);
  if (lines.length < 2 || lines.length > Math.min(8, n / 2)) return;
  if (lines.some((l) => (vertical ? l.h < l.w * 1.45 : l.w < l.h * 1.45)))
    return;
  return lines;
}

// On dark paper a generated color behind a stroke is weak evidence by
// itself. Demand bright centers with two darker flanks in the original,
// then check that the light actually went away. A white outline around
// dark counters and a white panel margin must not become a line of type.
function surroundsInk(points: Samples, bright: Samples) {
  const dark = points.filter((s) => {
    const center = light(s.rgb);
    return (
      (center < 132 || (s.hue >= 0 && center < 185)) &&
      center - contrast(s) > 197
    );
  });
  const weight = mass(dark);
  if (weight < mass(bright) * 0.66) return false;
  const thickness = (p: Samples) =>
    p.reduce((s, r) => s + r.width * r.weight, 0) / mass(p);
  return thickness(dark) < thickness(bright) * 0.84;
}
// Light type can sit directly on a multicolour illustration whose average
// brightness is too high for a dark reverse panel. Trust the removed white
// cores only when they dominate the change and the original paired edges.
function whiteOnColour(
  src: PNG,
  clean: PNG,
  points: Samples,
  bright: Samples,
  total: number,
  n: number,
): Reading | undefined {
  const white = bright.filter((p) => {
    if (Math.min(...p.rgb) < 228) return false;
    const ground = tone(clean.data, p.y * src.width + p.x);
    return (
      light(p.rgb) - light(ground) >= 46 &&
      Math.max(...ground) - Math.min(...ground) >= 32
    );
  });
  if (mass(white) < Math.max(42, total * 0.32, mass(points) * 0.76)) return;
  return whiteLines(src, white, n);
}

function whiteLines(src: PNG, white: Samples, n: number): Reading | undefined {
  const lines = visibleLines(white, false, src, n);
  if (!lines) return;
  return {
    changed: white,
    lines: lines.map((l) => ({ ...l, light: true, ink: [255, 255, 255] })),
  };
}

// A prior cleanup can repaint a large portion of the illustration. Do not
// let edges of the new artwork split a proven white title into extra rows.
// Anchor to both flanks of the original ink and use the edit only as proof.
function whitePrintAnchors(
  src: PNG,
  clean: PNG,
  samples: Samples,
  total: number,
) {
  const coloured = (rgb: RGB) => Math.max(...rgb) - Math.min(...rgb) >= 32;
  const cores = samples.filter(
    (s) =>
      Math.min(...s.rgb) >= 228 &&
      s.flank &&
      s.opposite &&
      coloured(s.flank) &&
      coloured(s.opposite) &&
      contrast(s) > 54,
  );
  const weight = mass(cores);
  if (weight < Math.max(42, total * 0.5)) return;
  let ground = 0,
    changed = 0,
    colour = 0;
  for (const s of cores) {
    ground += (light(s.rgb) - contrast(s)) * s.weight;
    const after = tone(clean.data, s.y * src.width + s.x);
    if (light(s.rgb) - light(after) < 46) continue;
    changed += s.weight;
    if (coloured(after)) colour += s.weight;
  }
  if (
    ground >= 134 * weight &&
    changed >= 0.95 * weight &&
    colour >= 0.76 * weight
  )
    return cores;
}

function reversePrint(
  src: PNG,
  clean: PNG,
  points: Samples,
  vertical: boolean,
  n: number,
  samples: Samples,
): Reading | undefined {
  const total = mass(samples);
  const bright = points.filter((s) => light(s.rgb) > 180 && contrast(s) > 54);
  const weight = mass(bright);
  if (weight < Math.max(18, total * 0.22)) return;
  const ground = bright.reduce(
    (a, s) => a + light(tone(clean.data, s.y * src.width + s.x)) * s.weight,
    0,
  );
  if (surroundsInk(points, bright)) return;
  if (!vertical && weight >= 0.48 * total) {
    const cores = whitePrintAnchors(src, clean, samples, total);
    if (cores) return whiteLines(src, cores, n);
  }
  if (ground >= weight * 134)
    return vertical
      ? undefined
      : whiteOnColour(src, clean, points, bright, total, n);
  return reverseLines(src, bright, vertical, n);
}

function reverseLines(
  src: PNG,
  bright: Samples,
  vertical: boolean,
  n: number,
): Reading | undefined {
  const lines = visibleLines(bright, vertical, src, n);
  if (lines)
    return {
      lines: lines.map((l) => ({ ...l, reverse: true })),
      changed: bright,
    };
}

// A thin tint can have no flat plateau wide enough to register as a
// paired edge. Look for its center against the two light rims. Restrict
// this pass to the changed area on stock with legible gray type.
function smallPrint(src: PNG, clean: PNG, points: Samples) {
  const hits = points.filter((s) => light(s.rgb) < 136 && contrast(s) < -54);
  if (mass(hits) < 50 || !hits.some((s) => s.hue === -3)) return;
  return thinPrint(src, clean, hits);
}
function thinPrint(src: PNG, clean: PNG, hits: Samples) {
  const { width: w, height: h, data } = src;
  const small: Samples = [];
  const reach = Math.max(3, Math.round(Math.min(w, h) * 0.018));
  for (let y = reach; y < h - reach; y += 2)
    for (let x = reach; x < w - reach; x += 2) {
      const i = y * w + x;
      if (delta(i * 4, src, clean) < 36) continue;
      const rgb = tone(data, i);
      if (light(rgb) > 164 || Math.max(...rgb) - Math.min(...rgb) < 24)
        continue;
      if (!edged(data, i, reach) && !edged(data, i, reach * w)) continue;
      small.push({ x, y, width: reach, weight: 0.7, rgb, hue: 0 });
    }
  return small.length >= 30 ? hits.concat(small) : undefined;
}
function edged(data: Buffer, i: number, d: number) {
  return light(tone(data, i - d)) > 212 && light(tone(data, i + d)) > 212;
}

function remainingColor(samples: Samples, points: Samples) {
  const vibrant = (s: Sample) =>
    Math.max(...s.rgb) - Math.min(...s.rgb) > 52 && contrast(s) < -47;
  const all = samples.filter(vibrant),
    erased = points.filter(vibrant);
  const w = mass(all);
  if (mass(erased) < Math.max(42, w * 0.34) || mass(erased) > w * 0.84) return;
  return all;
}

export function titleTracks(
  src: PNG,
  clean: PNG | undefined,
  samples: Samples,
  vertical: boolean,
  n: number,
): Reading | undefined {
  if (
    !clean ||
    clean.width !== src.width ||
    clean.height !== src.height ||
    !samples.length
  )
    return;
  const points = samples.filter((s) => {
    const i = s.x + s.y * src.width;
    return delta(4 * i, src, clean) > 35;
  });
  const reverse = reversePrint(src, clean, points, vertical, n, samples);
  if (reverse) return reverse;
  const measured = printedRows(src, clean, samples, vertical, n);
  return finishTracks(
    src,
    vertical,
    n,
    measured,
    () => remainingColor(samples, points) ?? smallPrint(src, clean, points),
  );
}

function finishTracks(
  src: PNG,
  vertical: boolean,
  n: number,
  measured: ReturnType<typeof printedRows>,
  fallback: () => Samples | undefined,
): Reading | undefined {
  if (measured) {
    // A partly erased border at the foot of a page is not a third row.
    const rows = measured.lines;
    const size = (l: InkLine) => (vertical ? l.w : l.h);
    const heavy = Math.max(...rows.map(size));
    const lines = rows.filter((l) => l.light || size(l) >= heavy * 0.31);
    if (lines.length >= 2) return { lines, changed: measured.changed };
  }
  if (vertical) return;
  const extra = fallback();
  if (!extra) return;
  const lines = visibleLines(extra, false, src, n);
  if (lines) return { lines, changed: extra };
}

/** Within one layout the original points are shared by the anchor,
 * measured-line, and fallback plans. Keep the unfiltered list compact
 * until the winning plan actually needs it. */
export function titleEvidence(
  src: PNG,
  clean: PNG | undefined,
  vertical: boolean,
) {
  const raw = tryTitleSurvey(src, clean, vertical);
  let all: Samples | undefined;
  const samples = () =>
    (all ??= raw?.all() ?? columnSamples(src, vertical, !!clean));
  const tracks = (n: number) => {
    if (!clean) return;
    const chosen = raw?.select();
    if (!chosen) return titleTracks(src, clean, samples(), vertical, n);
    const bright = chosen.reverse();
    if (bright) {
      const reversed = chosen.white
        ? whiteLines(src, bright, n)
        : reverseLines(src, bright, vertical, n);
      if (reversed) return reversed;
    }
    const rows = chosen.regular();
    const measured = rows && printedRows(src, clean, rows, vertical, n, true);
    return finishTracks(src, vertical, n, measured, () => {
      const marks = chosen.extra();
      return marks && chosen.thin ? thinPrint(src, clean, marks) : marks;
    });
  };
  return { samples, tracks, band: raw?.band, tones: raw?.tones };
}

// Small type crossing inked artwork needs the same unbroken light edge
// as the original. A plain white margin alone is not evidence of a rim.
export function preservePaperEdge(
  cells: ColumnCell[],
  samples: Samples,
  clean: PNG,
) {
  const edged = samples.filter(
    (s) => Math.max(...s.rgb) < 105 && contrast(s) < -145,
  );
  if (edged.length < Math.max(35, samples.length * 0.65)) return;
  const crossed = edged.filter(
    (s) =>
      light(tone(clean.data, Math.round(s.y) * clean.width + Math.round(s.x))) <
      180,
  );
  if (crossed.length < edged.length * 0.07) return;
  for (const cell of cells)
    if (Math.max(...cell.ink) < 105 && !cell.halo) cell.paperEdge = true;
}

function average(samples: Samples, flank = false): RGB {
  const rgb: RGB = [0, 0, 0];
  const sum = mass(samples);
  for (const s of samples) {
    const tone = flank && s.flank ? s.flank : s.rgb;
    for (let i = 0; i < 3; i++) rgb[i] += (tone[i] * s.weight) / sum;
  }
  return rgb.map((x) => Math.round(x)) as RGB;
}
export function printReverseLine(
  cells: ColumnCell[],
  line: { slope?: number },
  samples: Samples,
  vertical: boolean,
) {
  const slope = line.slope ?? 0;
  for (const c of cells) {
    const hits = samples.filter(
      (s) =>
        Math.abs(s.x - c.x - c.w / 2) < c.w * 0.68 &&
        Math.abs(s.y - c.y - c.h / 2) < c.h * 0.68,
    );
    if (!vertical && Math.abs(slope) > 0.04 && !c.angle)
      c.angle = Math.atan(slope);
    c.ink = hits.length ? average(hits) : [255, 255, 255];
    c.halo = hits.length ? average(hits, true) : [22, 22, 22];
    c.glow = 0.09;
  }
}

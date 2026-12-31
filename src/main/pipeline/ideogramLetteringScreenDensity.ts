import {
  tryPrintProjections,
  tryPrintPose,
  tryScreenMoments,
  tryPrintLattice,
  tryPrintBands,
} from "../runtimeSupport/nativePrintWave";
import { PNG } from "pngjs";
import { letteringDistances } from "./ideogramLetteringEffects";
import { titleIslands } from "./ideogramLetteringNumeralShape";
import { screenFrequency } from "./ideogramLetteringScreen";
import { printWidths } from "./ideogramLetteringSoundInk";
import { visitLetteringCounters } from "./ideogramLetteringStroke";
import { letteringReferenceFrame } from "./ideogramLetteringTitleEvidence";
import type { SoundComposition } from "./ideogramLetteringSoundLayout";
import { fraction } from "./ideogramLetteringEdges";
import { byte } from "./ideogramLetteringColors";

type Size = Pick<PNG, "width" | "height">;
type Wave = NonNullable<ReturnType<typeof screenFrequency>>;

// Large dots meet the outline and can form a single island with several
// glyphs. Keep enclosed paper when finding the pitch of the entire run.
function printedInk({ width: w, height: h, data }: PNG, clean: PNG) {
  if (w !== clean.width || h !== clean.height) return;
  const size = w * h;
  const mask = new Uint8Array(size);
  let erased = 0;
  for (let i = 0; i < size; i++) {
    const k = i * 4 + 1,
      v = data[k];
    if (Math.abs(data[k - 1] - v) + Math.abs(data[k + 1] - v) > 40) return;
    if (v < 132) mask[i] = 255;
    if (v < 120 && clean.data[k] - v > 45) erased++;
  }
  if (erased < size * 0.048) return;
  return mask;
}

function printedBody(src: PNG, clean: PNG) {
  const mask = printedInk(src, clean);
  if (!mask) return;
  const { width: w, height: h } = src;
  const size = mask.length;
  const parts = titleIslands(mask, w, Math.max(100, size * 0.004));
  mask.fill(0);
  let x0 = w,
    y0 = h,
    x1 = 0,
    y1 = 0;
  for (const p of parts) {
    if (p.w < w * 0.08 || p.h < h * 0.08 || p.w > w * 0.93 || p.h > h * 0.93)
      continue;
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x + p.w);
    y1 = Math.max(y1, p.y + p.h);
    for (const i of p.indices) mask[i] = 255;
  }
  if ((x1 - x0) * (y1 - y0) < size * 0.125 || x1 <= x0) return;
  const shell = mask.slice();
  visitLetteringCounters(mask, w, (q, n) => {
    for (let j = 0; j < n; j++) shell[q[j]] = 255;
  });
  return { mask, shell, x0, y0, x1, y1 };
}
type Body = NonNullable<ReturnType<typeof printedBody>>;

// Measure both diagonal axes at the scale of the crop. A periodic
// background survives erasure, while the ink of a printed effect is gone.
function pitch({ width: w, height: h, data }: PNG, clean: PNG, body: Body) {
  const { x0, y0, x1, y1, shell } = body;
  const r = Math.max(2, Math.floor(Math.min(w, h) / 80)),
    stride = w * r * 4;
  const a = new Float64Array(w + h),
    b = new Float64Array(w + h);
  let total = 0,
    inside = 0,
    count = 0,
    dark = 0,
    changed = 0;
  for (let y = Math.max(y0, r); y < Math.min(y1, h - r); y++)
    for (let x = Math.max(x0, r); x < Math.min(x1, w - r); x++) {
      const i = y * w + x,
        k = 4 * i + 1,
        shade = data[k];
      const detail =
        shade -
        0.25 *
          (data[k - r * 4] +
            data[k + r * 4] +
            data[k - stride] +
            data[k + stride]);
      total += Math.abs(detail);
      if (!shell[i]) continue;
      count++;
      inside += Math.abs(detail);
      a[x + y] += detail;
      b[x + h - y] += detail;
      if (shade < 120) {
        dark++;
        changed += Number(clean.data[k] - shade > 45);
      }
    }
  if (
    count < w * h * 0.125 ||
    inside < total * 0.59 ||
    inside < count * 5 ||
    changed < dark * 0.65
  )
    return;
  return { body, a, b, light: inside * 1.5 };
}

function printedPattern(src: PNG, clean: PNG) {
  let sample = tryPrintProjections(src, clean);
  if (sample === undefined) {
    const body = printedBody(src, clean);
    if (body) sample = pitch(src, clean, body);
  }
  if (!sample) return;
  const { a, b, body, light } = sample;
  return { body, wave: screenFrequency(a, b, light, 353, 31) };
}

const bands = 8;
// Confirm the same lattice well inside the outlines. Estimate dot area
// further in, away from the black border and the thin white inset.
function readLevels(
  src: PNG,
  clean: PNG,
  body: Body,
  depth: Uint16Array,
  wave: Wave,
  width: number,
) {
  const { x0, y0, x1, y1 } = body;
  const found = tryPrintBands(src, clean, body, depth, wave, width);
  if (found !== undefined) return found ? fillLevels(found) : undefined;
  const { width: w, height: h, data } = src;
  const step = Math.min(15, Math.max(3, Math.round(0.59 / wave.rate))) * 12;
  const inner = Math.max(0.74 / wave.rate, width * 1.56) * 12;
  const k = 2 * Math.PI * wave.rate;
  const levels = new Float64Array(bands);
  let support = 0,
    retained = 0,
    valid = 0;
  function sampleBand(j: number) {
    const start = y0 + Math.ceil((j * (y1 - y0)) / bands),
      end = y0 + Math.ceil(((j + 1) * (y1 - y0)) / bands);
    let n = 0,
      a = 0,
      b = 0,
      area = 0,
      change = 0,
      sum = 0;
    for (let y = start; y < end; y++)
      for (let x = x0; x < x1; x++) {
        const i = y * w + x;
        if (depth[i] < Math.min(step, inner)) continue;
        const ink = data[i * 4 + 1] / 255;
        if (depth[i] >= inner) {
          area++;
          sum += ink;
        }
        if (depth[i] < step) continue;
        // Measure the *removed* pattern. A hollow letter over unchanged
        // screentone contains dots too, but those still belong to the page.
        const delta = ink - clean.data[4 * i + 1] / 255;
        change += Math.abs(delta);
        a += delta * Math.cos((x + y) * k - wave.ph1);
        b += delta * Math.cos((x + h - y) * k - wave.ph2);
        n++;
      }
    if (n >= 80 && Math.min(a, b) > 0.025 * n) support++;
    if (n >= 80 && change < n * 0.02 && sum < 0.94 * area) retained++;
    if (enoughPaper(area, sum, depth.length)) {
      levels[j] = sum / area;
      valid++;
    } else levels[j] = -1;
  }
  for (let j = 0; j < bands; j++) sampleBand(j);
  if (support < 2 || valid < 3 || retained >= 2) return;
  return fillLevels(levels);
}

function enoughPaper(area: number, sum: number, size: number) {
  return (
    area > Math.max(0.00055 * size, 60) &&
    (sum < 0.96 * area || area >= 0.002 * size)
  );
}

function fillLevels(levels: Float64Array) {
  const good = levels.filter((v) => v >= 0);
  if (Math.max(...good) - Math.min(...good) < 0.145) {
    return levels.fill(good.reduce((a, b) => a + b) / good.length);
  }
  for (let j = 0; j < bands; j++) {
    if (levels[j] >= 0) continue;
    let r = j + 1;
    while (r < bands && levels[r] < 0) r++;
    const left = levels[j - 1] ?? good[0];
    levels[j] = r < bands ? left + (levels[r] - left) / (r - j + 1) : left;
  }
  return levels.map(
    (v, i) => 0.78 * v + 0.11 * ((levels[i - 1] ?? v) + (levels[i + 1] ?? v)),
  );
}

type Pattern = {
  wave: Wave;
  levels: Float64Array;
  width: number;
  reference: number;
};

// A single progression covers every translated glyph. The dots keep their
// page-space pitch when the final sheet is larger than the model guide.
function applyScreen(layer: PNG, pattern: Pattern, model?: PNG) {
  const { wave, levels, width, reference } = pattern;
  const { width: w, height: h, data } = layer;
  // Keep the guide alpha intact. The final print can reuse this same sheet.
  const result = new PNG({ width: w, height: h });
  if (tryPrintLattice(layer, pattern, model, result)) return result;
  const alpha = new Uint8Array(w * h);
  let top = h,
    end = 0;
  for (let i = 0; i < alpha.length; i++) {
    alpha[i] = data[i * 4 + 3];
    if (alpha[i]) {
      top = Math.min(top, Math.floor(i / w));
      end = Math.floor(i / w) + 1;
    }
  }
  const inside = letteringDistances(alpha, w, undefined, true),
    outside = letteringDistances(alpha, w);
  const scale = w / reference,
    rate = Math.min(0.36, wave.rate / scale),
    k = 2 * Math.PI * rate;
  const rim = Math.max(
    2,
    Math.min(Math.min(w, h) * 0.022, 0.86 * width * scale),
  );
  const inset =
    levels[0] > 0.68 && levels.every((n) => n === levels[0]) ? 1.4 : 0.72;
  for (let y = 0; y < h; y++) {
    const p = Math.max(
        0,
        Math.min(bands - 1, (bands * (y - top)) / Math.max(1, end - top) - 0.5),
      ),
      b = Math.floor(p);
    const level =
      levels[b] + ((levels[b + 1] ?? levels[b]) - levels[b]) * (p - b) - 0.5;
    // Approximate the inverse area curve of the sum of the two cosine waves.
    const threshold = level * (2.09 + 7 * level * level);
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        t = 4 * i,
        d = (inside[i] - outside[i]) / 12;
      if (d < -1.25 * rim - 0.5) continue;
      // Keep the model's local changes in pen pressure close to the
      // Korean contour. A hollow generation cannot erase the interior.
      const pressure = model
        ? 0.65 -
          model.data[
            4 *
              (Math.floor((y * model.height) / h) * model.width +
                Math.floor((x * model.width) / w)) +
              1
          ] /
            255
        : 0;
      const shift = pressure * 0.41 * rim;
      const opacity = fraction(d + 0.74 * rim + 0.5 + shift);
      if (!opacity) continue;
      const dots =
        Math.cos((x + y) * k - wave.ph1) + Math.cos((x + h - y) * k - wave.ph2);
      const ink = fraction(
        0.5 - (dots + threshold) / Math.max(0.125, rate * 6.2),
      );
      const edge = fraction(d + 0.25 * rim + 0.5 + shift);
      const fill =
        fraction(d - 0.72 * rim + 0.5 - shift) *
        (1 - ink * fraction(d - inset * rim + 0.5));
      const value = byte(255 * (1 - edge + fill));
      result.data[t] = result.data[t + 1] = result.data[t + 2] = value;
      result.data[t + 3] = byte(opacity * 255);
    }
  }
  return result;
}
// Weight the direction of thick strokes, leaving the smaller voicing
// marks and adjacent panel borders with little influence over the pose.
function screenCells(depth: Uint16Array, src: PNG, count: number, top: number) {
  const { width: w, height: h } = src;
  const vertical = h > w * 1.16,
    step = (vertical ? h : w) / count,
    minor = vertical ? w : h;
  const measured = tryScreenMoments(depth, w, count);
  const empty = () => ({ area: 0, x: 0, y: 0, xy: 0, yy: 0 });
  const moments = measured ?? Array.from({ length: count }, empty);
  if (!measured)
    for (let i = 0; i < depth.length; i++) {
      if (!depth[i]) continue;
      const u = i % w,
        v = (i - u) / w;
      const a = vertical ? u : v,
        b = vertical ? v : u,
        k = Math.min(1, depth[i] / 144);
      const m = moments[Math.floor(b / step)];
      m.area += k;
      m.x += a * k;
      m.y += b * k;
      m.yy += b * b * k;
      m.xy += a * b * k;
    }
  const cells = moments.map(({ area, x, y, xy, yy }, j) => {
    const middle = (j + 0.5) * step;
    const slope = (area * xy - x * y) / Math.max(1, area * yy - y * y);
    const angle = Math.max(
      -0.18,
      Math.min(0.18, Math.atan(slope) * (vertical ? -0.76 : 0.55)),
    );
    const a = step * (count === 1 ? 0.86 : 0.742),
      b = Math.min(minor * 0.75, a * 1.4);
    const width = vertical ? b : a,
      height = vertical ? Math.min(a, b * 1.52) : b;
    const c = Math.abs(Math.cos(angle)),
      s = Math.abs(Math.sin(angle));
    const dx = width * c + height * s,
      dy = width * s + height * c;
    const scale = Math.min(
      1,
      (w * 0.914) / dx,
      (h * 0.94 - top) / dy,
      (step * 0.905) / (vertical ? dy : dx),
    );
    const rx = (dx * scale) / 2 + w * 0.042,
      ry = (dy * scale) / 2;
    const across = minor * 0.5 + (area ? x / area - minor * 0.5 : 0) * 0.76;
    const along = middle + (area ? y / area - middle : 0) * 0.084;
    const cx = Math.max(rx, Math.min(w - rx, vertical ? across : along));
    const cy = Math.max(
      ry + top,
      Math.min(h * 0.945 - ry, vertical ? along : across),
    );
    return {
      x: cx - (width * scale) / 2,
      y: cy - (height * scale) / 2,
      w: width * scale,
      h: height * scale,
      angle,
    };
  });
  return {
    cells,
    arrangement: vertical
      ? "one column, top to bottom"
      : "one row, left to right",
  };
}

// A panel rule can be longer than any of the letters below it. Keep the
// top of the translated sheet below a wide, untouched dark band.
function panelTop(src: PNG, background: PNG | undefined, target: Size) {
  const f = letteringReferenceFrame(src, target);
  let top = 0.044;
  if (!background) return top * src.height;
  for (let y = f.y; y < f.y + f.h * 0.2; y++) {
    let count = 0;
    for (let x = f.x; x < f.x + f.w; x++) {
      const k = 4 * (y * src.width + x) + 1;
      if (src.data[k] < 90 && background.data[k] < 90) count++;
    }
    if (count > f.w * 0.53) top = Math.max(top, (y - f.y) / f.h + 0.046);
  }
  return top * src.height;
}

export function printedScreenRun(
  src: PNG,
  text: string,
  target: Size,
  clean?: PNG,
  local = src,
  background?: PNG,
): SoundComposition | undefined {
  if (!clean || !/^[가-힣]{1,5}$/u.test(text)) return;
  const sample = printedPattern(src, clean);
  if (!sample?.wave) return;
  const { body, wave } = sample;
  const width = printWidths(body.mask, src.width)(0.8);
  const depth = letteringDistances(body.shell, src.width, undefined, true);
  const levels = readLevels(src, clean, body, depth, wave, width);
  if (!levels) return;
  const reference = letteringReferenceFrame(src, target).w;
  // A style sample supplies the ink. Its baseline and frame belong to
  // the sample page, so fit the pose to the current selection instead.
  const pose = src === local ? depth : localStrokes(local, background);
  return {
    ...screenCells(
      pose,
      local,
      text.length,
      panelTop(local, background, target),
    ),
    fontFamily: "black-han-sans",
    keepText: true,
    display: (layer, model) =>
      applyScreen(layer, { wave, width, levels, reference }, model),
  };
}
function localStrokes(local: PNG, background?: PNG) {
  if (!background) return new Uint16Array(local.width * local.height);
  const pose = tryPrintPose(local, background);
  if (pose) return pose;
  const ink = new Uint8Array(local.width * local.height);
  for (let i = 0; i < ink.length; i++) {
    const k = i * 4 + 1;
    if (local.data[k] < 120 && background.data[k] - local.data[k] > 45)
      ink[i] = 255;
  }
  return letteringDistances(ink, local.width, undefined, true);
}

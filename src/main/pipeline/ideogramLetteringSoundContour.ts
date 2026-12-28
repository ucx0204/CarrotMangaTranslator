import { PNG } from "pngjs";
import {
  followLetteringInk,
  sampleLetteringPlane,
} from "./ideogramLetteringAlignment";
import { composeHangul } from "./ideogramLetteringHangul";
import { byte } from "./ideogramLetteringColors";
import { letteringDistances } from "./ideogramLetteringEffects";
import { printWidths } from "./ideogramLetteringSoundInk";
import { labelSoundInk } from "./ideogramLetteringSoundCoverage";

type Widths = { broad: number; variation: number; area: number };
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

function widths(mask: Uint8Array, w: number): Widths {
  let area = 0;
  const binary = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] < 128) continue;
    binary[i] = 255;
    area++;
  }
  const measure = printWidths(binary, w);
  const broad = measure(0.93);
  return { broad, area, variation: 1 - measure(0.42) / Math.max(1, broad) };
}

function readStroke({ width, height, data }: PNG) {
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    const k = i * 4;
    mask[i] = byte(((249 - data[k + 1]) * data[k + 3]) / 234);
  }
  return mask;
}

type Labels = ReturnType<typeof labelSoundInk>;
function paired(a: Labels, b: Labels) {
  if (a.areas.length !== b.areas.length) return false;
  const size = a.areas.length;
  const hits = new Uint32Array(size),
    other = hits.slice(),
    used = hits.slice();
  for (let i = 0; i < a.ids.length; i++) {
    const j = a.ids[i],
      k = b.ids[i];
    if (!j || !k) continue;
    if (other[j] && other[j] !== k) return false;
    if (used[k] && used[k] !== j) return false;
    other[j] = k;
    used[k] = j;
    hits[j]++;
  }
  for (let j = 1; j < size; j++) {
    const k = other[j];
    if (!k || hits[j] < Math.max(a.areas[j], b.areas[k]) * 0.28) return false;
  }
  return true;
}

function topology(mask: Uint8Array, w: number, pen: number) {
  const queue = new Uint32Array(mask.length);
  const min = clamp(Math.round(pen * pen * 0.041), 4, 58);
  const groups = labelSoundInk(mask, w, true, min, queue);
  const holes = labelSoundInk(mask, w, false, min, queue);
  return (other: Uint8Array) =>
    paired(groups, labelSoundInk(other, w, true, min, queue)) &&
    paired(holes, labelSoundInk(other, w, false, min, queue));
}

// Transfer complete strokes. Averaging two outlines locally leaves a
// second spike at a pen lift and can break a sharply turning corner.
function joins(a: Labels, b: Labels) {
  const links = new Int32Array(a.areas.length);
  const hits = new Uint32Array(links.length);
  for (let i = 0; i < a.ids.length; i++) {
    const j = a.ids[i],
      k = b.ids[i];
    if (!j || !k) continue;
    if (links[j] && links[j] !== k) links[j] = -1;
    else links[j] = k;
    hits[j]++;
  }
  for (let j = 1; j < links.length; j++) {
    if (hits[j] < a.areas[j] * 0.56 || links[j] < 0) links[j] = 0;
  }
  return links;
}
function nearby(ids: Uint32Array, i: number) {
  return ids[i - 1] || ids[i + 1];
}
function part(ids: Uint32Array, i: number, w: number) {
  return (
    ids[i] ||
    nearby(ids, i) ||
    ids[i - w] ||
    ids[i + w] ||
    nearby(ids, i - w) ||
    nearby(ids, i + w)
  );
}
function completeStrokes(
  guide: Uint8Array,
  model: Uint8Array,
  w: number,
  pen: number,
) {
  const queue = new Uint32Array(guide.length);
  const min = clamp(Math.round(pen * pen * 0.04), 4, 56);
  const a = labelSoundInk(guide, w, true, min, queue),
    b = labelSoundInk(model, w, true, min, queue);
  const g = joins(a, b),
    m = joins(b, a);
  let kept = 0,
    total = 0;
  for (let j = 1; j < g.length; j++) {
    total += a.areas[j];
    if (!g[j] || m[g[j]] !== j) g[j] = 0;
    else kept += a.areas[j];
  }
  if (!kept) return;
  const mask = new Uint8Array(guide.length);
  for (let i = 0; i < mask.length; i++) {
    const shape = guide[i] && part(a.ids, i, w);
    if (shape && !g[shape]) mask[i] = guide[i];
    if (!model[i]) continue;
    const id = part(b.ids, i, w);
    if (id && g[m[id]] === id) mask[i] = Math.max(mask[i], model[i]);
  }
  return { mask, strength: kept / total };
}

function correspondence(
  mask: Uint8Array,
  model: Uint8Array,
  w: number,
  pen: number,
) {
  const near = letteringDistances(model, w),
    there = letteringDistances(mask, w);
  let added = 0,
    missing = 0,
    known = 0,
    actual = 0,
    common = 0;
  const limit = Math.max(22, pen * 5.1);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] >= 128) {
      known++;
      if (near[i] > limit) missing++;
      if (model[i] >= 128) common++;
    }
    if (model[i] < 128) continue;
    actual++;
    if (there[i] > limit) added++;
  }
  const change = 1 - (2 * common) / (actual + known);
  const risk = Math.max(missing / known, added / actual);
  return { change, risk };
}
function moments(mask: Uint8Array, w: number) {
  let x = 0,
    y = 0,
    xx = 0,
    yy = 0,
    xy = 0,
    area = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] < 128) continue;
    const u = i % w,
      v = (i - u) / w;
    area++;
    x += u;
    y += v;
    xx += u * u;
    yy += v * v;
    xy += u * v;
  }
  const n = Math.max(1, area);
  x /= n;
  y /= n;
  const sx = Math.sqrt(Math.max(1, xx / n - x * x)),
    sy = Math.sqrt(Math.max(1, yy / n - y * y));
  return { x, y, sx, sy, tilt: (xy / n - x * y) / (sx * sy) };
}

// A pen lift or a different baseline can shift an otherwise faithful
// drawing. Compare in the same frame before attempting a local warp.
// Do not register individual radicals separately: that would hide a swap.
function recenter(guide: Uint8Array, model: Uint8Array, w: number) {
  const a = moments(guide, w),
    b = moments(model, w);
  const sx = clamp(b.sx / a.sx, 0.76, 1.32),
    sy = clamp(b.sy / a.sy, 0.76, 1.32);
  const size = { w, h: model.length / w };
  const vertical = a.sy > a.sx;
  const shear = clamp(b.tilt - a.tilt, -0.42, 0.42);
  const lean = vertical ? (shear * b.sx) / a.sy : 0;
  const tilt = vertical ? 0 : (shear * b.sy) / a.sx;
  const fit = new Uint8Array(model.length);
  for (let y = 2; y < size.h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      const dx = x - a.x,
        dy = y - a.y;
      fit[y * w + x] = Math.round(
        sampleLetteringPlane(
          model,
          size,
          b.x + sx * dx + lean * dy,
          b.y + sy * dy + tilt * dx,
        ),
      );
    }
  return fit;
}

function margin(mask: Uint8Array, w: number) {
  let pad = Math.min(mask.length / w, w);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] < 64) continue;
    const x = i % w,
      y = (i - x) / w;
    pad = Math.min(pad, x, w - 1 - x, y, mask.length / w - 1 - y);
  }
  return pad;
}
function transfer(
  guide: Uint8Array,
  model: Uint8Array,
  w: number,
  pen: number,
) {
  const required = Math.min(
    margin(guide, w),
    Math.max(4, Math.round(pen * 0.48)),
  );
  const intact = topology(guide, w, pen);
  const matches = (a: Uint8Array) => margin(a, w) >= required && intact(a);
  const flow = followLetteringInk(guide, model, w, pen);
  const mapped = matches(flow) ? flow : guide;
  const { change, risk } = correspondence(mapped, model, w, pen);
  if (risk > 0.38 || change > 0.57) return;
  const strokes = completeStrokes(mapped, model, w, pen);
  if (strokes && matches(strokes.mask)) return { ...strokes, risk, change };
  return { mask: mapped, risk, change, strength: 0 };
}

function observed(mask: Uint8Array, w: number, pen: number) {
  const min = clamp(pen * pen * 0.089, 5, 54);
  const queue = new Uint32Array(mask.length);
  return {
    parts: labelSoundInk(mask, w, true, min, queue).areas.length - 1,
    gaps: labelSoundInk(mask, w, false, min, queue).areas.length - 1,
  };
}

// A heavy pen can close the space between a vowel and the final consonant
// when the drawing is shrunk to the actual page. Count that loss at print
// size as well as at model resolution. Some joins are deliberate ligatures.
function reduced(mask: Uint8Array, w: number, scale: number) {
  const width = Math.ceil(w * scale),
    height = Math.ceil((mask.length / w) * scale);
  const small = new Uint8Array(width * height);
  const area = new Float32Array(small.length);
  for (let i = 0; i < mask.length; i++) {
    const x = Math.min(width - 1, Math.floor(((i % w) + 0.5) * scale)),
      y = Math.floor((Math.floor(i / w) + 0.5) * scale);
    area[y * width + x] += mask[i] * scale * scale;
  }
  for (let i = 0; i < area.length; i++) small[i] = byte(area[i]);
  return { small, width };
}

function legibility(
  mask: Uint8Array,
  w: number,
  pen: number,
  text: string,
  scale: number,
) {
  const body = text.replace(/[^가-힣]/gu, "");
  const glyphs = composeHangul(body, 10);
  // Spaces don't mark the page. A length mark, an exclamation and an ellipsis
  // leave one, two and three separate marks respectively.
  const marks = text
    .replace(/[가-힣 ]/gu, "")
    .replace(/[!?]/gu, "..")
    .replace(/[⋯…]/gu, "...");
  const count = glyphs.reduce((n, g) => n + g.components, marks.length);
  const holes = glyphs.reduce((n, g) => n + g.holes, 0);
  const score = ({ gaps, parts }: ReturnType<typeof observed>) =>
    (Math.abs(parts - count) * 0.38 + Math.abs(gaps - holes) * 0.68) /
    Math.sqrt(Math.max(1, glyphs.length));
  const cost = score(observed(mask, w, pen));
  if (scale > 0.82) return cost;
  const k = Math.max(0.22, scale);
  const { small, width } = reduced(mask, w, k);
  return cost * 0.55 + score(observed(small, width, pen * k)) * 0.45;
}

function pageSpace(
  guide: Uint8Array,
  next: Uint8Array,
  w: number,
  pen: number,
  scale: number,
) {
  if (scale >= 0.82) return true;
  const k = clamp(scale, 0.2, 0.82);
  const before = reduced(guide, w, k),
    after = reduced(next, w, k);
  const a = observed(before.small, before.width, pen * k);
  const b = observed(after.small, after.width, pen * k);
  return b.gaps === a.gaps && b.parts === a.parts;
}

function register(
  guide: Uint8Array,
  model: Uint8Array,
  w: number,
  pen: number,
) {
  const direct = transfer(guide, model, w, pen);
  if (direct && direct.risk < 0.09 && direct.change < 0.28) return direct;
  const fit = transfer(guide, recenter(guide, model, w), w, pen);
  if (!fit) return direct;
  if (!direct && fit.risk < 0.31 && fit.change < 0.54) return fit;
  if (fit.risk > 0.23 || fit.change > 0.42) return direct;
  if (direct && direct.risk + direct.change <= fit.change + fit.risk + 0.055)
    return direct;
  return fit;
}

// Estimate available paper in the direction perpendicular to each edge.
// Pressure can open up on the outside of a letter while two nearby strokes
// keep their separation. Reject the entire change if a counter closes.
export function strengthenEdges(
  mask: Uint8Array,
  w: number,
  d: Uint16Array,
  r: number,
  guard: number,
) {
  // Measure across the contour. With an unsigned field, both samples can
  // be flat inside the ink and leave pinholes along a straight edge.
  const inside = letteringDistances(mask, w, undefined, true);
  const signed = (i: number) => d[i] - inside[i];
  const reach = Math.ceil(1.28 * r + guard);
  const half = Math.max(1, Math.round(reach * 0.36));
  for (let i = 0; i < d.length; i++) {
    if (d[i] > (r + 1) * 12 || mask[i] === 255) continue;
    const x = i % w,
      y = (i - x) / w;
    if (Math.min(x, y, w - 1 - x, d.length / w - 1 - y) < half) continue;
    const gx = signed(i + half) - signed(i - half),
      gy = signed(i + w * half) - signed(i - w * half);
    const mag = Math.hypot(gx, gy);
    if (mag < half * 5) continue;
    const u = x + Math.round((gx * reach) / mag),
      v = y + Math.round((gy * reach) / mag);
    if (u < 0 || u >= w || v < 0 || v >= d.length / w) continue;
    const room = Math.max(
      0,
      Math.min(1, ((d[v * w + u] - d[i]) / (reach * 12) - 0.27) * 1.55),
    );
    const pressure = Math.min(1, mag / (half * 16)) * room;
    mask[i] = Math.max(mask[i], byte(255 * (0.73 + r * pressure - d[i] / 12)));
  }
}
export function strokeDrawing(ink: PNG) {
  const { width: w, height: h } = ink;
  const guide = new Uint8Array(w * h);
  for (let i = 0; i < guide.length; i++) guide[i] = ink.data[i * 4 + 3];
  const base = widths(guide, w);
  const fit = (raw: PNG) => {
    const model = readStroke(raw);
    const measured = widths(model, w);
    if (measured.area < base.area * 0.32 || measured.area > base.area * 2.25)
      return;
    const result = register(guide, model, w, base.broad);
    if (!result) return;
    const layer = new PNG({ width: w, height: h });
    let difference = 0,
      weight = 0;
    for (let i = 0; i < guide.length; i++) {
      const v = result.mask[i];
      difference += Math.abs(v - guide[i]);
      weight += v + guide[i];
      layer.data[i * 4 + 3] = v;
    }
    return {
      ...result,
      layer,
      measured: widths(result.mask, w),
      gesture: difference / Math.max(1, weight),
    };
  };
  const loss = (text: string, scale: number) =>
    legibility(guide, w, base.broad, text, scale);
  const press = (radius: number, scale: number, hollow: boolean) => {
    if (radius < 0.68) return;
    const intact = topology(guide, w, base.broad);
    const next = guide.slice();
    const depth = letteringDistances(guide, w);
    for (
      let r = Math.min(radius, margin(guide, w) * 0.52);
      r >= 0.68;
      r *= 0.63
    ) {
      next.set(guide);
      strengthenEdges(
        next,
        w,
        depth,
        r,
        (hollow ? 2.2 : 1.05) / clamp(scale, 0.2, 1),
      );
      if (!intact(next) || !pageSpace(guide, next, w, base.broad, scale))
        continue;
      for (let i = 0; i < next.length; i++) ink.data[4 * i + 3] = next[i];
      return;
    }
  };
  return { base, fit, loss, press };
}

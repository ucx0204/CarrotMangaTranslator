import { neutralInk, type Crop } from "./ideogramPatchPaper";
import { sampleContour, type Endpoint } from "./dialogueContourTrace";
export function extendRules(
  c: Crop,
  draft: Buffer,
  mask: Uint8Array,
  owner: Uint8Array,
) {
  const { width: w, height: h } = c;
  for (let y = 8; y < h - 8; y++) {
    for (let x = 8; x < w - 8; x++) {
      const i = y * w + x;
      if (!mask[i] || mask[i - 1]) continue;
      let j = i;
      while (mask[j]) j++;
      if (j - i < 3 || j - i > 120) continue;
      const sign = [-1, 1].find((s) => ruleEvidence(c, i, j, s));
      if (sign) {
        restoreRule(c, draft, owner, i, j, sign);
        continue;
      }
      fillStraight(c, draft, i, j);
    }
  }
}
function fillStraight(c: Crop, draft: Buffer, i: number, j: number) {
  const { original, width: w } = c;
  let dark = 0,
    top = 0,
    bottom = 0;
  for (let q = 1; q <= 7; q++)
    for (const p of [i - q, j + q - 1]) {
      dark += Number(original[4 * p + 1] < 95);
      top += Number(original[4 * (p - w * 4) + 1] > 130);
      bottom += Number(original[4 * (p + w * 4) + 1] > 130);
    }
  if (dark < 13 || top < 10 || bottom < 10) return;
  for (let s = i; s < j; s++) {
    const src = Math.round(
      (original[4 * (i - 2) + 1] + original[4 * (j + 1) + 1]) / 2,
    );
    draft.fill(src, 4 * s, 4 * s + 3);
  }
}
export function paperBank(
  c: Crop,
  mask: Uint8Array,
  draft: Buffer,
  a: Endpoint,
) {
  let upper = 0,
    lower = 0,
    shaded = 0,
    pale = 0,
    net = 0,
    samples = 0,
    known = 0;
  for (let d = 0; d < Math.min(12, a.length); d++)
    for (let k = 3; k <= 7; k++) {
      const x = Math.round(a.x - a.dx * d),
        y = Math.round(a.y - a.dy * d),
        i = y * c.width + x;
      if (x < 0 || y < 8 || x >= c.width || y >= c.height - 8) continue;
      const u = draft[4 * (i - k * c.width) + 1],
        v = draft[4 * (i + k * c.width) + 1];
      samples++;
      known += Number(!mask[i]);
      upper += Number(u > 226);
      lower += Number(v > 226);
      shaded += Number(v < 220 && v >= 74);
      pale += Number(u < 220 && u >= 74);
      net += u - v;
    }
  const n = Math.max(1, samples);
  return [upper / n, lower / n, shaded / n, pale / n, net / n, known / n];
}

export function alignedBarrier(
  c: Crop,
  mask: Uint8Array,
  draft: Buffer,
  p: Endpoint,
  sign: number,
  t: Endpoint,
) {
  const d = Math.abs(t.x - p.x);
  if (
    d < 9 ||
    d > 42 ||
    Math.sign(t.x - p.x) !== Math.sign(p.dx) ||
    Math.abs(t.y - p.y) > 0.39 * d
  )
    return;
  if (t.dy * sign > -0.89 || t.length < 13 || p.length < 9 || t.shade > 70)
    return;

  const s = Math.sign(p.dx);
  const offset = (t.y - p.y) / d;
  const pos = shoulder(c, mask, sign, t, s);
  if (pos < 0) return;
  const y = t.y + pos * sign,
    x = t.x + (t.dx * pos * sign) / t.dy;
  const q = { ...t, x, y, dy: -offset, dx: -s, width: p.width };
  const arc = sampleContour(p, q, Math.hypot(x - p.x, y - p.y), d / 3);
  return coveredByPrint(c, mask, draft, sign, arc, d);
}
function shoulder(
  c: Crop,
  mask: Uint8Array,
  sign: number,
  t: Endpoint,
  s: number,
) {
  let pos = -1;
  for (let j = 1; j <= 6; j++) {
    const y = t.y + j * sign,
      x = t.x + (t.dx * j * sign) / t.dy;
    const k = Math.round(x) + Math.round(y) * c.width;
    if (mask[k] || c.original[4 * k + 1] > 96) continue;
    let dark = 0;
    for (let step = 1; step <= 5; step++) {
      const i = k - step * s;
      if (!c.stencil[i] && c.original[4 * i + 1] < 125) dark++;
    }
    if (dark >= 3) {
      pos = j;
      break;
    }
  }

  return pos;
}
function coveredByPrint(
  c: Crop,
  mask: Uint8Array,
  draft: Buffer,
  sign: number,
  arc: ReturnType<typeof sampleContour>,
  d: number,
) {
  let ink = 0,
    dots = 0,
    light = 0,
    samples = 0;
  for (const { x, y } of arc.points) {
    const k = Math.round(x) + Math.round(y) * c.width;
    if (!mask[k]) continue;
    samples++;
    ink += Number(c.original[k * 4 + 1] < 119);
    for (let k2 = 3; k2 <= 6; k2++) {
      const v = draft[4 * (k + k2 * sign * c.width) + 1];
      dots += Number(v < 220 && v >= 70);
      light += Number(draft[4 * (k - k2 * sign * c.width) + 1] > 216);
    }
  }
  if (
    samples < d * 0.82 ||
    ink < 0.31 * samples ||
    dots < 1.1 * samples ||
    light < 2.35 * samples
  )
    return;
  return arc;
}

function ruleEvidence(c: Crop, i: number, j: number, sign: number) {
  const { width: w, original } = c;
  if (i % w < 21 || j % w > w - 21) return false;
  let solid = 0,
    air = 0;
  for (let k = i - 18; k < j + 18; k++) {
    solid += Number(original[4 * k + 1] < 118);
    air += Number(original[4 * (k + w * sign * 4) + 1] > 240);
  }
  return solid > (j - i + 36) * 0.88 && air > (j - i + 36) * 0.97;
}
function restoreRule(
  c: Crop,
  draft: Buffer,
  owner: Uint8Array,
  i: number,
  j: number,
  sign: number,
) {
  const { width: w, original } = c;
  for (let k = i - 7; k < j + 7; k++) {
    if (!owner[k] || !neutralInk(original, 4 * k)) continue;
    let value = original[4 * k + 1];
    if (value > 120) {
      if (
        original[4 * (k + w * sign) + 1] > 110 &&
        original[4 * (k - w * sign) + 1] > 110
      )
        continue;
      value = Math.round(
        (original[4 * (k - 6) + 1] + original[4 * (k + 6) + 1]) / 2,
      );
    }
    if (value <= 120) draft.fill(value, k * 4, k * 4 + 3);
  }
}

function rayStop(
  c: Crop,
  draft: Buffer,
  mask: Uint8Array,
  tip: Endpoint,
  d: number,
  sign: number,
) {
  let near = 0,
    white = 0;
  const dir = Math.sign(tip.dx);
  for (let k = 0; k < 8; k++) {
    const x = tip.x + (d + k) * dir,
      y = tip.y + ((d + k) * tip.dy) / Math.abs(tip.dx);
    if (!clearOfBorder(c, x, y)) return;
    const i = Math.round(x) + Math.round(y) * c.width;
    const light = draft[(i - sign * c.width * 4) * 4 + 1];
    if (light > 225) white++;
    let best = 255;
    for (let j = -1; j <= 1; j++) {
      const s = i + j * c.width;
      if (!mask[s]) best = Math.min(best, c.original[s * 4 + 1]);
    }
    if (best < 118) near++;
  }
  if (near < 7 || white < 6) return;
  const x = tip.x + d * dir,
    y = tip.y + (d * tip.dy) / Math.abs(tip.dx);
  return { ...tip, x, y, dx: -tip.dx, dy: -tip.dy };
}

function raySign(c: Crop, mask: Uint8Array, draft: Buffer, t: Endpoint) {
  const [upper, lower, dots, pale, net] = paperBank(c, mask, draft, t);
  const sign =
    upper > 0.72 && dots > 0.5 && net > 30
      ? 1
      : lower > 0.72 && pale > 0.5 && net < -30
        ? -1
        : 0;

  return sign;
}
function clearOfBorder(c: Crop, x: number, y: number) {
  return x >= 1 && y >= 7 && x < c.width - 1 && y < c.height - 7;
}

export function rayArc(c: Crop, draft: Buffer, mask: Uint8Array, t: Endpoint) {
  if (!eligibleRay(t)) return;
  const sign = raySign(c, mask, draft, t);
  if (!sign) return;
  let n = 0,
    ink = 0,
    missing = 0;
  const dir = Math.sign(t.dx);
  for (let d = 1; d <= 36; d++) {
    const x = t.x + d * dir,
      y = t.y + (d * t.dy) / Math.abs(t.dx);
    if (!clearOfBorder(c, x, y)) return;
    const i = Math.round(x) + Math.round(y) * c.width;
    if (mask[i]) {
      n++;
      ink += Number(c.original[i * 4 + 1] < 124);
      missing += Number(draft[i * 4 + 1] > 154);
    }
    if (
      d < 8 ||
      n < 0.83 * d ||
      ink < 0.39 * d ||
      missing < 0.55 * d ||
      mask[i]
    )
      continue;
    const stop = rayStop(c, draft, mask, t, d, sign);
    if (stop)
      return sampleContour(
        t,
        stop,
        Math.hypot(t.x - stop.x, t.y - stop.y),
        d / 3,
      );
  }
}

function eligibleRay(t: Endpoint) {
  return (
    Math.abs(t.dx) >= 0.92 &&
    t.noise <= 0.13 &&
    t.shade <= 68 &&
    t.width <= 3 &&
    t.length >= 12
  );
}

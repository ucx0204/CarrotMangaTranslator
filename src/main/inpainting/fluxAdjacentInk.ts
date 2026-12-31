import { tryFluxProtection } from "../runtimeSupport/nativeArtwork";
import type { PixelRect } from "./maskGeometry";

type Edit = {
  bitmap: Buffer;
  generated: Buffer;
  width: number;
  height: number;
  crop: PixelRect;
  write: PixelRect;
  selection: PixelRect;
  feather: number;
  constraint?: Uint8Array;
};
type Side = {
  x: number;
  y: number;
  length: number;
  vertical: boolean;
  sign: number;
};
// Positions and steps are in pixels. Each row of the band runs from
// outside the selection towards the centre, perpendicular to one side.
type Band = {
  source: number;
  result: number;
  along: number;
  across: number;
  next: number;
  step: number;

  stride: number;
  outside: number;
  count: number;
  weight: Float32Array;
  alpha: Float32Array;
};
type Evidence = {
  marks: number;
  occupied: number;
  samples: number;
  dark: number;
  innerColour: number;
};

type Work = { weight: Float32Array; alpha: Float32Array };
function bandFor(edit: Edit, side: Side, work: Work): Band | undefined {
  const { crop: c, width, selection: b } = edit;
  const { x, y, length, vertical, sign } = side;
  const room = vertical
    ? sign === 1
      ? x - c.x
      : c.x + c.w - x - 1
    : sign === 1
      ? y - c.y
      : c.y + c.h - y - 1;
  const outside = Math.min(30, edit.feather, room - 1);
  if (outside < 8) return;
  const inside = Math.min(Math.floor(0.23 * (vertical ? b.w : b.h)), outside);
  const stride = outside + inside + 1;
  const along = vertical ? width : 1;
  const across = sign * (vertical ? 1 : width);
  const next = vertical ? c.w : 1;
  const step = sign * (vertical ? 1 : c.w);
  const size = length * stride;
  return {
    source: y * width + x - outside * across,
    result: (y - c.y) * c.w + x - c.x - outside * step,
    along,
    across,
    next,
    step,
    count: length,
    stride,
    outside,
    weight: work.weight.subarray(0, size),
    alpha: work.alpha.subarray(0, size),
  };
}

// A solid stroke running deep into the selection may be the requested
// lettering itself. In that case keep this entire edge as generated.
function crossingInk(edit: Edit, b: Band) {
  const { bitmap: a } = edit;
  const { source, along, across, outside, weight, stride } = b;
  let crossing = 0;
  for (let t = 0; t < b.count; t++) {
    const start = outside - 3;
    const p = 4 * (source + along * t + across * start);
    const end = Math.min(stride - 1, outside + 20);
    for (let i = start; i <= end; i++) {
      const q = p + 4 * across * (i - start);
      if (
        weight[t * stride + i] < 82 ||
        Math.max(
          Math.abs(a[p] - a[q]),
          Math.abs(a[p + 1] - a[q + 1]),
          Math.abs(a[p + 2] - a[q + 2]),
        ) > 22
      )
        break;
      if (i === end && ++crossing >= 2) return true;
    }
  }
  return false;
}

function contrast(a: Buffer, p: number, width: number) {
  return Math.max(
    Math.abs(a[p] - a[p + 4]),
    Math.abs(a[p] - a[p - 4]),
    Math.abs(a[p] - a[p + 4 * width]),
    Math.abs(a[p] - a[p - 4 * width]),
  );
}

function detail(
  edit: Edit,
  p: number,
  q: number,
  depth: number,
  change: number,
  e: Evidence,
) {
  const { bitmap: a, generated: b } = edit;
  const light = Math.min(a[p], a[p + 1], a[p + 2]);
  const dark = Math.max(b[q], b[q + 1], b[q + 2]) < 144;
  if (depth >= 16 && change >= 80) {
    e.innerColour += Number(Math.max(a[p], a[p + 1], a[p + 2]) - light > 140);
  }
  if (depth > -2) return;
  if (edit.constraint && !edit.constraint[p / 4]) return;
  e.samples++;
  e.dark += Number(dark);
  if (change < 70) return;
  const gradient = contrast(a, p + 1, edit.width);
  if (gradient >= 26 && gradient > contrast(b, q + 1, edit.crop.w) + 10)
    e.marks++;
}

// Require many disappearing high-contrast edges across multiple rows.
// Flat lighting changes cannot activate protection. The initial ramp moves
// fastest where original and prediction agree around the selection edge.
function sample(edit: Edit, band: Band) {
  const { bitmap: a, generated: b } = edit;
  const { weight, alpha, count, stride, outside } = band;
  const e = { marks: 0, occupied: 0, samples: 0, dark: 0, innerColour: 0 };
  for (let t = 0; t < count; t++) {
    const before = e.marks;
    let total = 0;
    const k = t * stride;
    for (let i = 0; i < stride; i++) {
      const p = 4 * (band.source + t * band.along + i * band.across);
      const q = 4 * (band.result + t * band.next + i * band.step);

      const d = Math.max(
        Math.abs(a[p] - b[q]),
        Math.abs(a[p + 1] - b[q + 1]),
        Math.abs(a[p + 2] - b[q + 2]),
      );
      if (t > 0 && t < count - 1) detail(edit, p, q, i - outside, d, e);
      weight[k + i] = 1 + (d * d) / 100;
      alpha[k + i] = total;
      total += 1 / (weight[k + i] * (1 + ((i - outside) / 3) ** 2));
    }
    e.occupied += Number(e.marks > before);
    for (let i = 0; i < stride; i++) alpha[k + i] /= alpha[k + stride - 1];
  }
  if (e.marks >= 100 && e.occupied >= 20 && !crossingInk(edit, band)) return e;
}

// 0 is neutral, 1 is paper white, 2..7 are the six hue sectors.
function hue(a: Buffer, p: number) {
  const r = a[p + 2],
    g = a[p + 1],
    b = a[p];
  const top = Math.max(r, g, b),
    range = top - Math.min(r, g, b);
  if (top - range >= 220) return 1;
  if (range < 60) return 0;
  const h =
    top === r
      ? (g - b) / range
      : top === g
        ? 2 + (b - r) / range
        : 4 + (r - g) / range;
  return 2 + ((Math.round(h) + 6) % 6);
}
type Palette = {
  indices: Uint8Array;
  outside: Uint32Array;
  inside: Uint32Array;
};

function missingColours(edit: Edit, band: Band): Palette {
  const { bitmap: a, generated: b } = edit;
  const { count: n, stride: s, outside: o, weight } = band;
  const indices = new Uint8Array(weight.length);
  const outside = new Uint32Array(8),
    inside = new Uint32Array(8);
  for (let t = 0; t < n; t++)
    for (let i = 0; i < s; i++) {
      const j = t * s + i;
      if (weight[j] < 37) continue;
      const p = 4 * (band.source + t * band.along + i * band.across),
        q = 4 * (band.result + t * band.next + i * band.step);
      const h = hue(a, p);
      if (!h || h === hue(b, q)) continue;
      indices[j] = h;
      if (i - o <= -2) outside[h]++;
      if (i - o >= 16) inside[h]++;
    }
  return { indices, outside, inside };
}

// Keep the generated colour for selected ink and its rim over white paper.
// A negative weight fixes that pixel during the smoothing passes.
function keepSelected(generated: Buffer, band: Band, palette: Palette) {
  const { count: n, stride: s, outside: o, weight, alpha } = band;
  const { indices, outside, inside } = palette;
  const selected = new Uint8Array(8);
  for (let h = 2; h < 8; h++)
    if (inside[h] >= Math.max(48, 3 * outside[h])) selected[h] = 1;
  for (let t = 0; t < n; t++)
    for (let i = o - 10; i < s; i++) {
      const j = t * s + i;
      const ink = selected[indices[j]];
      const q = 4 * (band.result + t * band.next + i * band.step);
      const paper =
        Math.min(generated[q], generated[q + 1], generated[q + 2]) >= 225;
      if (
        (ink && i >= o) ||
        (paper && (ink || (i >= o + 16 && weight[j] >= 14)))
      ) {
        alpha[j] = 1;
        weight[j] = -weight[j];
      }
    }
}

function keepNeighbour(b: Band, t: number, i: number) {
  const { stride: s, weight, alpha } = b;
  for (let u = Math.max(0, t - 2); u <= Math.min(b.count - 1, t + 2); u++) {
    const start = u * s + Math.max(0, i - 2),
      end = u * s + Math.min(s, i + 3);
    for (let j = start; j < end; j++) {
      if (weight[j] < 0) continue;
      alpha[j] = 0;
      weight[j] = -weight[j];
    }
  }
}

// A neighbouring caption can extend into the selection. Require its
// distinctive ink both outside the edge and locally along the same band.
function keepCaption(b: Band, indices: Uint8Array, h: number) {
  const { count: n, stride: s, outside: o } = b;
  const sum = new Uint32Array(n + 1);
  for (let t = 0; t < n; t++) {
    sum[t + 1] = sum[t];
    for (let i = 0; i < o - 1; i++) if (indices[t * s + i] === h) sum[t + 1]++;
  }
  for (let t = 0; t < n; t++) {
    if (sum[Math.min(n, t + 24)] - sum[Math.max(0, t - 23)] < 6) continue;
    for (let i = o - 16; i <= o + 16; i++) {
      if (indices[t * s + i] === h) keepNeighbour(b, t, i);
    }
  }
}

function anchor(edit: Edit, band: Band, e: Evidence) {
  if (edit.constraint || band.stride - band.outside < 20) return;
  const palette = missingColours(edit, band);
  const { outside, inside, indices } = palette;
  keepSelected(edit.generated, band, palette);
  if (e.dark < e.samples * 0.6 || e.innerColour < band.count * 0.5)
    outside[1] = 0;
  for (let h = 1; h < 8; h++) {
    if (
      outside[h] >= Math.max(48, band.count / 2) &&
      inside[h] <= outside[h] * 0.2
    )
      keepCaption(band, indices, h);
  }
}

function conductance(a: number, b: number) {
  const magnitude = Math.abs(b);
  return (2 * a * magnitude) / (a + magnitude);
}

// Alternate sweep directions. A weighted average links high-change pixels
// along a stroke and lets the transition fall in the surrounding background.
function spread(b: Band) {
  const { weight: w, alpha: a, stride: s } = b;
  for (let pass = 0; pass < 24; pass++) {
    for (let t = 0; t < a.length; t++) {
      const j = pass % 2 ? t : a.length - 1 - t;
      if (j % s === 0 || j % s === s - 1 || w[j] <= 0) continue;
      const k = w[j],
        u = conductance(k, w[j - 1]),
        v = conductance(k, w[j + 1]);
      let total = u + v,
        value = u * a[j - 1] + v * a[j + 1];
      if (j >= s) {
        const q = conductance(k, w[j - s]);
        total += q;
        value += q * a[j - s];
      }
      if (j < a.length - s) {
        const q = conductance(k, w[j + s]);
        total += q;
        value += q * a[j + s];
      }
      a[j] = value / total;
    }
  }
}

function protect(edit: Edit, side: Side, work: Work) {
  const b = bandFor(edit, side, work);
  if (!b) return;
  const evidence = sample(edit, b);
  if (!evidence) return;
  anchor(edit, b, evidence);
  spread(b);
  blend(edit, side, b);
}

function blend(edit: Edit, side: Side, b: Band) {
  const { bitmap, generated, crop: c, write } = edit;
  const { stride: s, outside, alpha } = b;
  for (let y = write.y; y < write.y + write.h; y++) {
    for (let x = write.x; x < write.x + write.w; x++) {
      const t = side.vertical ? y - side.y : x - side.x;
      const i = outside + side.sign * (side.vertical ? x - side.x : y - side.y);
      if (i >= s) continue;
      const j = Math.min(b.count - 1, Math.max(0, t)) * s + i;
      const a = i < 0 ? 0 : Math.min(1, Math.max(0, (alpha[j] - 0.13) / 0.74));
      if (a === 1) continue;
      const p = 4 * (y * edit.width + x),
        q = 4 * ((y - c.y) * c.w + x - c.x);
      if (edit.constraint && !edit.constraint[p / 4]) continue;
      for (let k = 0; k < 3; k++)
        generated[q + k] = Math.round(
          a * generated[q + k] + (1 - a) * bitmap[p + k],
        );
    }
  }
}

function contained(b: PixelRect, c: PixelRect) {
  return (
    [b.x, b.y, b.w, b.h].every(Number.isSafeInteger) &&
    b.w > 0 &&
    b.h > 0 &&
    b.x >= c.x &&
    b.y >= c.y &&
    b.x + b.w <= c.x + c.w &&
    b.y + b.h <= c.y + c.h
  );
}

function opaque(edit: Edit) {
  const { bitmap, generated, width, crop: c } = edit;
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      if (
        bitmap[((y + c.y) * width + x + c.x) * 4 + 3] !== 255 ||
        generated[(y * c.w + x) * 4 + 3] !== 255
      )
        return false;
    }
  }
  return true;
}

function validCrop({ crop, selection, write, width, height }: Edit) {
  return (
    contained(crop, { x: 0, y: 0, w: width, h: height }) &&
    contained(selection, crop) &&
    contained(write, crop)
  );
}

// An in-place correction to the prediction for this final crop only. Read
// from the current page so earlier edits remain in place. Reuse the same
// strip buffers on every edge, independent of page or mask area.
export function protectFluxAdjacentInk(edit: Edit) {
  const { selection: b, width, height } = edit;
  if (
    Math.min(b.w, b.h) < 48 ||
    Math.max(b.w, b.h) < 0.18 * Math.min(width, height) ||
    b.w * b.h > 850000 ||
    Math.max(b.w, b.h) > 1536 ||
    !Number.isSafeInteger(edit.feather) ||
    edit.feather < 16 ||
    edit.feather > 48
  )
    return;
  if (!validCrop(edit)) return;
  if (tryFluxProtection(edit)) return;
  if (!opaque(edit)) return;
  const { x, y, w, h } = b;
  const size = (Math.min(30, edit.feather) * 2 + 1) * Math.max(w, h);
  const work = {
    weight: new Float32Array(size),
    alpha: new Float32Array(size),
  };
  protect(edit, { x, y, length: w, vertical: false, sign: 1 }, work);
  protect(
    edit,
    { x, y: y + h - 1, length: w, vertical: false, sign: -1 },
    work,
  );
  protect(edit, { x, y, length: h, vertical: true, sign: 1 }, work);
  protect(edit, { x: x + w - 1, y, length: h, vertical: true, sign: -1 }, work);
}

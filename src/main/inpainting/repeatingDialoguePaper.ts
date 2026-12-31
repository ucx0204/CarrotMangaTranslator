import { tryRepeatingPaper } from "../runtimeSupport/nativePaperRepair";
import {
  detached,
  hasLetterBody,
  repeatedPaperMarks,
} from "./flatDialoguePaper";
import type { PixelRect } from "./maskGeometry";
import { printMaskGrid } from "./qwenPrintedPigment";

type Scan = {
  original: Buffer;
  word: PixelRect;
  axis: "rows" | "columns";
  length: number;
  count: number;
  start: number;
  step: number;
  jump: number;
  room: number;
  centered?: boolean;
  surface?: Buffer;
};

// Take a complete repeat from outside the reading. Reserve the nearest
// line on that side, and the whole opposite side, for verification.
function donor(scan: Scan, period: number, row: number) {
  if (scan.surface) return row * scan.length * 4;
  if (scan.centered) {
    const margin = Math.floor(period / 2);
    return scan.start + (((row + margin) % period) - margin) * scan.jump;
  }
  return scan.start + (((row + 1) % period) - 1 - period) * scan.jump;
}

function matchingLine(scan: Scan, period: number, row: number) {
  const { original, start, step, jump, length } = scan;
  let a = donor(scan, period, row);
  let b = start + row * jump;
  for (let i = 0; i < length; i++, a += step, b += step)
    if (
      original[a + 3] !== 255 ||
      original.readUInt32LE(a) !== original.readUInt32LE(b)
    )
      return false;
  return true;
}

function matchingBanks(scan: Scan, period: number) {
  // A nearby frame can leave less than a whole repeat outside the OCR box.
  // In that case use the exposed margin on both sides of its edge, reserving
  // two more lines at each end and verifying every phase on the far side.
  const shift = scan.centered ? Math.ceil(period / 2) + 1 : 0;
  if (
    !matchingLine(scan, period, shift - 1) ||
    !matchingLine(scan, period, shift)
  )
    return false;
  for (let i = -1; i <= period; i++)
    if (!matchingLine(scan, period, scan.count + i - shift)) return false;
  // A blank row of a sparse screen may look like a solid field. Also check
  // the exposed sides across all phases before choosing the shortest repeat.
  const { original, start, jump, step, length } = scan;
  for (let row = 1; row < scan.count - 1; row++) {
    const p = start + row * jump,
      q = donor(scan, period, row);
    for (let x = 0; x < 4; x++) {
      const l = x * step,
        r = (length - 1 - x) * step;
      if (
        original.readUInt32LE(p + l) !== original.readUInt32LE(q + l) ||
        original.readUInt32LE(p + r) !== original.readUInt32LE(q + r)
      )
        return false;
    }
  }
  return true;
}

/** Ink must have a single polarity throughout the reading. Tinted strokes,
 * transparency, unrelated marks and mixed light/dark artwork veto the fit. */
function stroke(original: Buffer, p: number, guide: Buffer, paper: number) {
  if (original[p + 3] !== 255) return 0;
  const b = original[p],
    g = original[p + 1],
    r = original[p + 2];
  const lo = Math.min(b, g, r),
    hi = Math.max(b, g, r);
  if (hi - lo > 4) return 0;
  const db = b - guide[paper],
    dg = g - guide[paper + 1],
    dr = r - guide[paper + 2];
  if (hi <= 40 && Math.max(db, dg, dr) <= -16) return -1;
  if (lo >= 215 && Math.min(db, dg, dr) >= 16) return 1;
  return 0;
}

function coverage(scan: Scan, period: number) {
  const { original, start, jump, step, count, length, axis } = scan;
  const guide = scan.surface ?? original;
  const data = new Uint8Array(count * length);
  let polarity = 0,
    marked = 0,
    solid = 0,
    separation = 255;
  for (let row = 0; row < count; row++) {
    let p = start + row * jump,
      q = donor(scan, period, row);
    let gaps = 0;
    for (let i = 0; i < length; i++, p += step, q += step) {
      if (original.readUInt32LE(p) === guide.readUInt32LE(q)) {
        gaps++;
        continue;
      }
      const sign = stroke(original, p, guide, q);
      if (sign * polarity < 0) return;
      polarity ||= sign;
      if (sign) {
        separation = Math.min(separation, sign * original[p + 1]);
        solid++;
      }
      data[axis === "rows" ? row * length + i : i * count + row] = sign ? 1 : 2;
      marked++;
    }
    // Require visible original print between the strokes on every line.
    if (gaps < length * 0.15) return;
  }
  return { data, polarity, separation, marked, solid };
}

function blended(scan: Scan, p: number, q: number, ink: number) {
  const source = scan.original,
    guide = scan.surface ?? source;
  if (source[p + 3] !== 255) return false;
  // Estimate coverage in RGB. Rounding can make an edge disappear in a
  // single channel, especially on a highly saturated sheet.
  let dot = 0,
    energy = 0;
  for (let c = 0; c < 3; c++) {
    const contrast = source[ink + c] - guide[q + c];
    dot += contrast * (source[p + c] - guide[q + c]);
    energy += contrast * contrast;
  }
  if (energy < 3 * 16 * 16) return false;
  const opacity = dot / energy;
  if (opacity <= 0 || opacity >= 1) return false;
  for (let c = 0; c < 3; c++) {
    const predicted = guide[q + c] + opacity * (source[ink + c] - guide[q + c]);
    if (Math.abs(source[p + c] - predicted) > 2) return false;
  }
  return true;
}

/** Require the actual colour of each antialiased edge to be a mixture of
 * the predicted background and a nearby solid stroke, in all channels. */
function edgePixelsMatch(scan: Scan, period: number, data: Uint8Array) {
  const {
    word: { w, h },
    axis,
    start,
    step,
    jump,
  } = scan;
  const stride = axis === "rows" ? jump : step;
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== 2) continue;
    const x = i % w,
      y = Math.floor(i / w);
    if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) return false;
    const p = start + y * stride + x * 4;
    const q =
      axis === "rows"
        ? donor(scan, period, y) + x * 4
        : donor(scan, period, x) + y * stride;
    if (!touchesInk(scan, data, i, w, p, q, stride)) return false;
  }
  for (let i = 0; i < data.length; i++) if (data[i] === 2) data[i] = 1;
  return true;
}

function touchesInk(
  scan: Scan,
  data: Uint8Array,
  i: number,
  w: number,
  p: number,
  q: number,
  stride: number,
) {
  for (let dy = -2; dy <= 2; dy++)
    for (let dx = -2; dx <= 2; dx++)
      if (
        data[i + dy * w + dx] === 1 &&
        blended(scan, p, q, p + dy * stride + dx * 4)
      )
        return true;
  return false;
}

function letterMask(scan: Scan, period: number) {
  const { word } = scan;
  const covered = coverage(scan, period);
  if (!covered) return;
  const { data, marked, solid } = covered;
  if (marked < data.length * 0.02 || marked > data.length * 0.48) return;
  if (solid * 3 < marked) return;
  if (solid < marked && !edgePixelsMatch(scan, period, data)) return;
  const parts = printMaskGrid(word.w, word.h).components(data, 1);
  if (parts.some(({ rect, area }) => area < 3 || !detached(rect, word, word)))
    return;
  if (parts.filter(hasLetterBody).length < 3 || repeatedPaperMarks(parts))
    return;
  return covered;
}

function matchingPeriod(scan: Scan) {
  const { count, room } = scan;
  const limit = Math.min(
    24,
    scan.centered ? 2 * room : room - 1,
    Math.floor(count / 3),
  );
  for (let period = scan.centered ? 4 : 1; period <= limit; period++)
    if (matchingBanks(scan, period)) return period;
}

function measureRepeat(scan: Scan) {
  const { word, step, length, axis } = scan;
  const original = scan.surface ?? scan.original;
  const period = scan.surface ? scan.count : matchingPeriod(scan);
  if (!period) return;
  const ink = letterMask(scan, period);
  if (!ink) return;
  const pixels = new Uint8Array(period * length * 3);
  let j = 0;
  for (let row = 0; row < period; row++) {
    let q = donor(scan, period, row);
    for (let i = 0; i < length; i++, q += step) {
      // A line in the same tonal range as the type may split a character.
      if (ink.separation - ink.polarity * original[q + 1] < 12) return;
      pixels[j++] = original[q];
      pixels[j++] = original[q + 1];
      pixels[j++] = original[q + 2];
    }
  }
  return {
    bounds: word,
    data: ink.data,
    pixels,
    repeat: scan.surface ? undefined : axis,
  };
}

function smoothEdge(source: Buffer, start: number, step: number, n: number) {
  let lo = 255,
    hi = 0;
  for (let i = 0; i <= n; i++, start += step) {
    if (source[start + 3] !== 255) return false;
    for (let c = 0; c < 3; c++)
      if (i && Math.abs(source[start + c] - source[start + c - step]) > 2)
        return false;
    lo = Math.min(lo, source[start + 1]);
    hi = Math.max(hi, source[start + 1]);
  }
  return hi - lo >= 3;
}

// Each corner gives an independent estimate for the same sample from
// horizontal and vertical changes. Only the outside edges enter the fit.
function cornerEstimate(
  source: Buffer,
  corners: number[],
  dx: number,
  dy: number,
) {
  const [a, b, c, d] = corners;
  const top = source[a + dx],
    bottom = source[c + dx],
    left = source[a + dy],
    right = source[b + dy];
  const nw = top + left - source[a],
    ne = top + right - source[b],
    sw = bottom + left - source[c],
    se = bottom + right - source[d];
  if (Math.max(nw, ne, sw, se) - Math.min(nw, ne, sw, se) > 2) return;
  const v = Math.round((nw + ne + sw + se) / 4);
  if (v >= 5 && v <= 250) return v;
}

function smoothSurface(rows: Scan, columns: Scan) {
  const {
    word: { w, h },
    jump,
    original: src,
    start,
  } = rows;
  if (w * h > 65_536 || Math.min(rows.room, columns.room) < 1) return;
  const a = start - jump - 4,
    b = a + 4 * (w + 1),
    c = a + jump * (h + 1),
    d = c + 4 * (w + 1);
  if (
    !smoothEdge(src, a, 4, w + 1) ||
    !smoothEdge(src, c, 4, w + 1) ||
    !smoothEdge(src, a, jump, h + 1) ||
    !smoothEdge(src, b, jump, h + 1)
  )
    return;
  const corners = [0, 1, 2].map((channel) => [
    a + channel,
    b + channel,
    c + channel,
    d + channel,
  ]);
  const surface = Buffer.alloc(4 * w * h, 255);
  // Keep even the smallest existing variation on unprinted paper. Larger
  // differences still have to pass the normal ink and antialiasing tests.
  for (let i = 0; i < w * h; i++) {
    const dx = 4 * ((i % w) + 1),
      dy = jump * (Math.floor(i / w) + 1),
      p = a + dx + dy,
      q = 4 * i;
    if (src[p + 3] !== 255) return;
    let error = 0;
    for (let k = 0; k < 3; k++) {
      const v = cornerEstimate(src, corners[k], dx, dy);
      if (v === undefined) return;
      error = Math.max(error, Math.abs(src[p + k] - v));
      surface[q + k] = v;
    }
    if (error <= 1) surface.writeUInt32LE(src.readUInt32LE(p), q);
  }
  return measureRepeat({ ...rows, surface });
}

/** An exact scan-line continuation also covers a solid field and a gradient
 * along the other axis. Leave the gaps and all pixels outside the text alone. */
export function measureRepeatingDialoguePaper(
  original: Buffer,
  stride: number,
  height: number,
  word: PixelRect,
) {
  if (word.w * word.h > 260_000 || Math.min(word.w, word.h) < 18) return;
  const native = tryRepeatingPaper(original, stride, height, word);
  if (native !== undefined) return native ?? undefined;
  const shared = { word, original, start: 4 * (word.y * stride + word.x) };
  const rows: Scan = {
    ...shared,
    axis: "rows",
    length: word.w,
    count: word.h,
    step: 4,
    jump: 4 * stride,
    room: Math.min(word.y, height - word.y - word.h),
  };
  const columns: Scan = {
    ...shared,
    axis: "columns",
    length: word.h,
    count: word.w,
    step: 4 * stride,
    jump: 4,
    room: Math.min(word.x, stride - word.x - word.w),
  };
  return (
    measureRepeat(rows) ??
    measureRepeat(columns) ??
    measureRepeat({ ...rows, centered: true }) ??
    measureRepeat({ ...columns, centered: true }) ??
    smoothSurface(rows, columns)
  );
}

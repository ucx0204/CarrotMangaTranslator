import {
  bboxToPixelRect,
  rectsTouchOrOverlap,
  type PixelRect,
} from "./maskGeometry";
import { dilateBinaryMaskDisk as grow } from "./patternMaskMorphology";
import {
  createPoissonDomain,
  PoissonConvergenceError,
  solvePoissonChannel,
} from "./retouchPoisson";
import type { TranslationBlock } from "../../shared/textTypes";
import type { PaperSelection } from "./qwenAutomaticDialogue";

export function originalPrintShape(b: TranslationBlock) {
  return (
    !b.generatedLettering &&
    !b.inpaintExcluded &&
    !b.rotationDeg &&
    !b.warpTransform &&
    !b.perspectiveTransform &&
    !b.curveLayout
  );
}

export type PrintField = {
  o: PaperSelection;
  word: PixelRect;
  em: number;
  bounds: PixelRect;
  mark: Uint8Array;
  gray: Uint8Array | undefined;
  at: (index: number) => number;
  inWord: (index: number) => boolean;
  allowed: (index: number) => boolean;
};

function closedRails(
  stride: number,
  { x, y, w, h }: PixelRect,
  runs: readonly number[],
) {
  let top = false,
    bottom = false;
  const ends = new Uint8Array(h);
  for (let j = 0; j < runs.length; j += 2) {
    const start = runs[j];
    const row = Math.floor(start / stride) - y;
    const l = (start % stride) - x;
    const length = runs[j + 1] - start;
    if (length >= w * 0.93) {
      top ||= row < 3;
      bottom ||= row >= h - 3;
    }
    if (l < 3) ends[row] |= 1;
    if (l + length >= w - 2) ends[row] |= 2;
  }
  return top && bottom && ends.filter((v) => v === 3).length >= h * 0.85;
}

// A monochrome label can contain a gauge on the same line as the last
// word. Its long top and bottom rails and both ends must belong to the
// same component. A single dash or an open underline is still lettering.
export function isFramedGauge(
  f: PrintField,
  box: PixelRect,
  runs: readonly number[],
  area: number,
) {
  const { w, h } = box;
  if (
    !f.gray ||
    w < Math.max(50, h * 4, f.word.w * 0.28) ||
    h < 8 ||
    area > w * h * 0.89 ||
    h > 0.45 * f.word.h
  )
    return false;
  return closedRails(f.bounds.w, box, runs);
}

export function isolatedPrintColumn(f: PrintField, blockId: string) {
  const { page } = f.o;
  return (
    f.em >= 25 &&
    f.word.h >= 3 * f.em &&
    !page.blocks.some(
      (peer) =>
        peer.id !== blockId &&
        rectsTouchOrOverlap(f.word, bboxToPixelRect(peer.bbox, page)),
    )
  );
}

export function nearbyPeer(f: PrintField, blockId: string, ink: Uint8Array) {
  const { o, bounds } = f;
  for (const peer of o.page.blocks) {
    if (peer.id === blockId) continue;
    const r = bboxToPixelRect(peer.bbox, o.page);
    if (!rectsTouchOrOverlap(bounds, r)) continue;
    const right = Math.min(r.x + r.w, bounds.x + bounds.w),
      bottom = Math.min(r.y + r.h, bounds.y + bounds.h);
    for (let y = Math.max(bounds.y, r.y); y < bottom; y++) {
      const start = (y - bounds.y) * bounds.w - bounds.x;
      const left = start + Math.max(bounds.x, r.x);
      const slice = ink.subarray(left, start + right);
      if (slice.some((v, i) => !!v && !f.mark[left + i] && !f.inWord(left + i)))
        return true;
    }
  }
  return false;
}

// A long straight panel stroke can cross an otherwise reliable text mask.
// Test both diagonals in the component's own coordinate system.
export function isPanelRule(
  f: PrintField,
  box: PixelRect,
  runs: readonly number[],
  area: number,
) {
  const { w, h, x, y } = box;
  if (
    (h === f.bounds.h || w === f.bounds.w) &&
    Math.min(w, h) <= f.em * 0.25 &&
    area >= 0.96 * w * h
  )
    return true;
  if (Math.hypot(w, h) < 1.3 * f.em || Math.min(w, h) < 0.4 * f.em)
    return false;
  let rising = 0,
    falling = 0;
  for (let j = 0; j < runs.length; j += 2) {
    for (let i = runs[j]; i < runs[j + 1]; i++) {
      const u = ((i % f.bounds.w) - x + 0.5) / w,
        v = (Math.floor(i / f.bounds.w) - y + 0.5) / h;
      rising += Math.abs(u + v - 1);
      falling += Math.abs(u - v);
    }
  }
  return Math.min(rising, falling) < area * 0.1;
}

// Reconstruct a small continuous surface from the untouched bank immediately
// around each stroke. No boundary samples may come from outside the crop.
function interiorPositions(f: PrintField, data: Uint8Array) {
  const { w, h } = f.bounds;
  const positions: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    if (i < w || i >= w * (h - 1) || i % w === 0 || i % w === w - 1) return;
    positions.push(i);
  }
  if (!positions.length || positions.length > 12000) return;
  return Int32Array.from(positions);
}

export function interpolatePaper(
  f: PrintField,
  data: Uint8Array,
  gray: boolean,
) {
  const positions = interiorPositions(f, data);
  if (!positions) return;
  const domain = createPoissonDomain(positions, f.bounds.w);
  const pixels = new Uint8ClampedArray(data.length * 3);
  try {
    for (let c = 0; c < (gray ? 1 : 3); c++) {
      const values = solvePoissonChannel(
        domain,
        (i) => f.o.bitmap[f.at(i) + c] / 255,
        () => f.o.signal?.throwIfAborted(),
      );
      for (let j = 0; j < positions.length; j++) {
        const k = positions[j] * 3;
        pixels.fill(255 * values[j], k + c, k + (gray ? 3 : c + 1));
      }
    }
    return new Uint8Array(pixels.buffer);
  } catch (error) {
    if (!(error instanceof PoissonConvergenceError)) throw error;
  }
}

// Black type can be printed on a white glow over a full-colour illustration.
// Require neutral closed strokes and a continuous pale bank, including holes.
export function restoreLitPaper(
  f: PrintField,
  ink: Uint8Array,
  data: Uint8Array,
) {
  const { w, h } = f.bounds;
  const edge = grow(data, w, h, 1);
  const bitmap = f.o.bitmap;
  let seen = 0,
    marked = 0,
    white = 0,
    bank = 0;
  for (let i = 0; i < edge.length; i++) {
    if (!edge[i]) continue;
    const k = f.at(i);
    const min = Math.min(bitmap[k], bitmap[k + 1], bitmap[k + 2]);
    if (ink[i]) {
      if (Math.max(bitmap[k], bitmap[k + 1], bitmap[k + 2]) - min > 32) return;
      seen++;
      marked += f.mark[i];
    }
    if (data[i]) {
      if (!f.allowed(i)) return;
    } else {
      if (min < 170) return;
      white += Number(min > 219);
      bank++;
    }
  }
  if (!supportedGlow(seen, marked, bank, white)) return;
  const pixels = interpolatePaper(f, data, false);
  if (pixels) return { bounds: f.bounds, pixels, data };
}

function supportedGlow(
  seen: number,
  marked: number,
  bank: number,
  white: number,
) {
  return (
    seen >= 80 && marked >= seen * 0.92 && bank >= 36 && white >= bank * 0.8
  );
}

function highContrast(gray: Uint8Array, i: number, w: number) {
  if (gray[i] >= 80) return false;
  const x = i % w;
  return (
    (x >= 4 && gray[i - 4] > 205) ||
    (x + 4 < w && gray[i + 4] > 205) ||
    gray[i - 4 * w] > 205 ||
    gray[i + 4 * w] > 205
  );
}

export function rimInk(
  f: PrintField,
  reserved: (x: number, y: number) => boolean,
  covered: (x: number, y: number) => boolean,
) {
  const { bounds, mark, gray } = f;
  if (!gray) return;
  const ink = new Uint8Array(mark.length);
  let selected = 0,
    dark = 0,
    matched = 0,
    missing = 0,
    missingInk = 0,
    clipped = 0,
    contrast = 0;
  const { w, h } = bounds;
  for (let i = 0; i < ink.length; i++) {
    if (!f.inWord(i)) continue;
    const x = bounds.x + (i % w),
      y = bounds.y + Math.floor(i / w);
    if (!mark[i] && reserved(x, y)) continue;
    selected++;
    if (gray[i] > 128) continue;
    ink[i] = 1;
    dark++;
    matched += mark[i];
    clipped += Number(!f.allowed(i));
    if (!covered(x, y)) {
      missing++;
      missingInk += mark[i];
    }
    contrast += Number(highContrast(gray, i, w));
  }
  let limit: Uint8Array | undefined;
  if (!enoughInk(selected, dark, matched, clipped, missing, contrast)) {
    // The drawing can be as dark as the text. Require independent loss
    // inside detected glyphs and retain only detector-supported strokes.
    if (!clippedPrint(selected, dark, matched, missingInk, clipped, contrast))
      return;
    limit = grow(
      mark,
      w,
      h,
      Math.min(10, Math.max(4, Math.round(f.em * 0.25))),
    );
    const near = grow(mark, w, h, 1);
    for (let i = 0; i < ink.length; i++) if (!near[i]) ink[i] = 0;
  }
  const data = grow(
    ink,
    w,
    h,
    Math.min(6, Math.max(3, Math.round(0.16 * f.em))),
  );
  return { data, limit };
}

function enoughInk(
  area: number,
  dark: number,
  matched: number,
  clipped: number,
  missing: number,
  contrast: number,
) {
  return (
    dark >= Math.max(90, area * 0.07) &&
    dark < area * 0.44 &&
    matched >= dark * 0.6 &&
    clipped > dark * 0.08 &&
    missing > Math.max(16, dark * 0.016) &&
    contrast > dark * 0.4
  );
}

function clippedPrint(
  area: number,
  dark: number,
  matched: number,
  missing: number,
  clipped: number,
  contrast: number,
) {
  return (
    area >= 1200 &&
    dark < area * 0.5 &&
    matched >= dark * 0.48 &&
    matched >= area * 0.12 &&
    missing >= matched * 0.16 &&
    clipped >= dark * 0.3 &&
    contrast >= matched * 0.48
  );
}

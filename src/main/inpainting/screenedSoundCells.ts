import {
  savedEvidence,
  tryScreenedPeer,
} from "../runtimeSupport/nativeSoundPaper";
import { neutralCrop } from "./neutralBitmap";
import { screenRepeatOffsets } from "./qwenDotPrint";
import { printMaskGrid } from "./qwenPrintedPigment";
import type { PixelRect } from "./maskGeometry";
type Grid = ReturnType<typeof printMaskGrid>;
type Piece = ReturnType<Grid["components"]>[number];
type Raster = { bitmap: Buffer; width: number };

function samples(p: Piece, w: number) {
  const r = p.rect,
    points: number[] = [];
  for (let i = 0; i < p.data.length; i++)
    if (p.data[i])
      points.push((r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w));
  return points;
}
function dotField(grid: Grid, gray: Uint8Array, w: number) {
  const dark = gray.map((x) => Number(x < 115)),
    bits = new Uint8Array(dark.length);
  let mass = 0,
    count = 0;
  for (const piece of grid.components(dark, 5)) {
    const { rect: r, area } = piece;
    const minor = Math.min(r.w, r.h),
      major = Math.max(r.w, r.h);
    if (minor < 2 || major > 7 || major > 1.6 * minor || area < 0.5 * r.w * r.h)
      continue;
    for (const i of samples(piece, w)) bits[i] = 1;
    count++;
    mass += area;
  }
  if (count >= 40 && mass >= 0.016 * dark.length) return { bits, mass };
}
// A strip of hatching, loose points or a textured photograph can't
// establish a printed face. Require two strong independent periods.
function period(grid: Grid, w: number, levels: Uint8Array, dots: Uint8Array) {
  const bank = new Uint8Array(dots.length),
    points: number[] = [];
  grid.distance(dots).forEach((d, i) => {
    if (d <= 2) {
      bank[i] = 1;
      points.push(i);
    }
  });
  const shifts = screenRepeatOffsets(
    { width: w, levels },
    bank,
    points,
    180,
  ).filter((v) => v.cost <= 0.43 && Math.hypot(v.dx, v.dy) <= 12);
  for (const a of shifts) {
    const pitch = Math.hypot(a.dx, a.dy);
    if (
      shifts.some(
        (b) =>
          Math.abs(a.dx * b.dy - b.dx * a.dy) >
          0.7 * pitch * Math.hypot(b.dx, b.dy),
      )
    )
      return pitch;
  }
}
function bodies(grid: Grid, gray: Uint8Array, dots: Uint8Array, b: PixelRect) {
  const white = gray.map((v, i) => Number(v >= 124 || dots[i]));
  const groups: number[][] = [],
    face = new Uint8Array(white.length);
  let sum = 0;
  for (const p of grid.components(white, 180)) {
    const r = p.rect;
    if (Math.min(r.x, r.y, b.w - r.x - r.w, b.h - r.y - r.h) < 1) continue;
    const area = samples(p, b.w),
      n = area.reduce((n, i) => n + dots[i], 0);
    if (n < Math.max(48, 0.1 * p.area) || n > 0.35 * p.area) continue;
    groups.push(area);
    sum += n;
    for (const i of area) face[i] = 1;
  }
  if (groups.length >= 2 && groups.length <= 24) return { groups, face, sum };
}
/** Connected screened lettering can touch a balloon or frame. Its *white*
 * interiors remain closed around the same repeat even when the outlines
 * form a single component with the artwork. */
export function screenedSoundCells(image: Raster, b: PixelRect) {
  const { w, h } = b;
  if (Math.min(w, h) < 36 || w * h < 4400 || w * h > 400000) return;
  const gray = neutralCrop(image, b);
  if (!gray) return;
  const grid = printMaskGrid(w, h),
    dots = dotField(grid, gray, w);
  if (!dots) return;
  const cells = bodies(grid, gray, dots.bits, b);
  if (!cells || cells.sum < 0.93 * dots.mass) return;
  const pitch = period(grid, w, gray, dots.bits);
  if (!pitch) return;
  const radius = Math.min(11, Math.round(1.4 * pitch));
  const gap = grid.distance(cells.face);
  const stroke = gray.map((v, i) =>
    Number(!cells.face[i] && v < 195 && gap[i] <= radius),
  );
  return { ...cells, gray, dots: dots.bits, stroke, grid };
}

export type SavedSoundFrame = {
  before: Buffer;
  after: Buffer;
  mask: Uint8Array;
  width: number;
  box: PixelRect;
};
type Print = NonNullable<ReturnType<typeof screenedSoundCells>>;
function fullMask(f: SavedSoundFrame, g: Print) {
  const { box: b, before: a, after: z, mask, width } = f;
  let saved = 0,
    outline = 0,
    cleared = 0;
  for (let i = 0; i < g.gray.length; i++) {
    const j = 4 * i,
      px = (b.y + Math.floor(i / b.w)) * width + b.x + (i % b.w);
    const d = Math.max(
      Math.abs(a[j] - z[j]),
      Math.abs(a[j + 1] - z[j + 1]),
      Math.abs(a[j + 2] - z[j + 2]),
    );
    if ((d > 2 && !mask[px]) || z[j + 3] !== 255) return false;
    if (mask[px]) saved++;
    if (!g.stroke[i] || g.gray[i] >= 115) continue;
    outline++;
    if (z[j + 1] - g.gray[i] >= 65) cleared++;
  }
  return (
    saved < 0.88 * g.gray.length &&
    outline > 0.045 * g.gray.length &&
    cleared >= 0.76 * outline
  );
}
// A partially erased bent tip may carry few printed dots. Thin pieces of
// panel line can survive, but a broad fragment of the outline cannot.
function retainedInk(f: SavedSoundFrame, g: Print) {
  const same = g.stroke.map((on, i) =>
    Number(
      on && g.gray[i] < 115 && Math.abs(f.after[4 * i + 1] - g.gray[i]) <= 6,
    ),
  );
  return g.grid
    .components(same, 28)
    .some(({ area, rect: r }) => area >= 4.5 * Math.max(r.w, r.h));
}
function clearedFace(f: SavedSoundFrame, g: Print, points: number[]) {
  let total = 0,
    light = 0,
    changed = 0,
    retained = 0;
  for (const i of points) {
    if (!g.dots[i]) continue;
    const v = f.after[4 * i + 1],
      delta = v - g.gray[i];
    total++;
    if (v >= 170) light++;
    if (delta > 28) changed++;
    if (Math.abs(delta) <= 10) retained++;
  }
  return (
    light >= 0.74 * total && changed >= 0.86 * total && retained <= 0.08 * total
  );
}
/** A saved mask must account for actual changes, not just touch the
 * selected frame. Check each closed cell so partially erased lettering
 * remains eligible for another pass. */
export function erasedScreenPrint(f: SavedSoundFrame) {
  const result = savedEvidence("savedScreen", f);
  if (result !== undefined) return result === 1;
  const g = screenedSoundCells(
    { bitmap: f.before, width: f.box.w },
    { ...f.box, x: 0, y: 0 },
  );
  return (
    !!g &&
    fullMask(f, g) &&
    !retainedInk(f, g) &&
    g.groups.every((row) => clearedFace(f, g, row))
  );
}
// The only nearby detection must have substantial *separate* ink. An
// isolated 1–3 pixel decoding speck cannot establish a second character.
export function isolatedScreenedSound(
  image: Raster,
  b: PixelRect,
  peer: Uint8Array,
) {
  const result = tryScreenedPeer(image, b, peer);
  if (result !== undefined) return result ?? undefined;
  const g = screenedSoundCells(image, b);
  if (!g) return;
  const ink = g.stroke.map((v, i) => Number(v || g.face[i]));
  const distance = g.grid.distance(ink);
  let area = 0;
  for (const piece of g.grid.components(peer, 4)) {
    if (samples(piece, b.w).some((i) => distance[i] < 9)) return;
    area += piece.area;
  }
  if (area < 24) return;
  return {
    model: {
      bounds: b,
      data: Uint8Array.from(distance, (d) => Number(d <= 1)),
    },
    paste: {
      bounds: b,
      data: Uint8Array.from(distance, (d) => Number(d <= 2.5)),
    },
  };
}

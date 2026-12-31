import type { Letter } from "./ideogramLetteringHangul";
import { writePen, type PenBox, type Brush } from "./ideogramLetteringPen";
import { visitLetteringCounters } from "./ideogramLetteringStroke";
import { tryPenProof } from "../runtimeSupport/nativeInkPen";
type Raster = Parameters<typeof writePen>[0];

// One workspace per block for counter detection, letter bodies, and
// local thinning. Nothing survives across the model call.
export function penWorkspace(size: number) {
  let queue: Uint32Array | undefined;
  let marked: Uint8Array | undefined;
  return {
    get queue() {
      return (queue ??= new Uint32Array(size));
    },
    get marked() {
      return (marked ??= new Uint8Array(size));
    },
    local: new Uint8Array(size),
  };
}
type Workspace = ReturnType<typeof penWorkspace>;
function count(
  mask: Uint8Array,
  w: number,
  threshold: number,
  inverse: boolean,
  scratch: Workspace,
) {
  const marked = scratch.marked.subarray(0, mask.length);
  for (let k = 0; k < mask.length; k++)
    marked[k] = Number(mask[k] >= threshold !== inverse);
  const area = Math.max(4, mask.length * 0.00044);
  let n = 0;
  visitLetteringCounters(
    marked,
    w,
    (_, size) => {
      if (size >= area) n++;
    },
    scratch.queue,
  );
  return n;
}
function intact(
  { mask, w }: Raster,
  glyph: Letter,
  scratch: Workspace,
  strict: boolean,
) {
  const n = count(mask, w, 90, true, scratch);
  if (n !== glyph.components) return false;
  if (strict)
    return (
      count(mask, w, 128, true, scratch) === glyph.components &&
      count(mask, w, 116, false, scratch) === glyph.holes
    );
  if (glyph.punctuation) return true;
  return !glyph.holes || count(mask, w, 116, false, scratch) >= glyph.holes;
}

function reduce(letter: Letter, brush: Brush, ratio: number) {
  const strokes = letter.strokes.map((s) => ({
    ...s,
    thickness: s.thickness * (0.49 + ratio * 0.48),
  }));
  return {
    letter: { ...letter, strokes },
    brush: {
      ...brush,
      lean: brush.lean * ratio,
      tilt: brush.tilt * ratio,
      rough: brush.rough * ratio * 0.45,
      dry: 0,
      bend: brush.bend * ratio * 0.7,
      taper: brush.taper * ratio,
      sharp: brush.sharp * ratio,
    },
  };
}

// A long free vertical next to forked strokes can reach the coda.
// On the first retry, reserve the terminal extension before relaxing the reference slant.
function lifted(glyph: Letter, reference: Brush) {
  if (!glyph.thin || !glyph.split || glyph.components < 4) return;
  const letter = reduce(glyph, reference, 0.7).letter;
  for (const s of letter.strokes) {
    const xy = s.xy;
    if (xy.length === 4 && xy[0] === xy[2] && !xy[1]) {
      s.xy = [xy[0], xy[1], xy[2], xy[3] * 0.89];
    }
  }
  return {
    letter,
    brush: {
      ...reference,
      tilt: Math.max(-0.415, reference.tilt),
      lean: Math.max(-0.25, reference.lean),
      sharp: reference.sharp * 0.65,
      taper: reference.taper * 0.91,
      dry: reference.dry * 0.6,
      lift: true,
    },
  };
}

// Test the skeleton before handing it to the generative model. If an
// inner counter vanishes or a detached jamo touches another, ease the
// pressure locally. The model is sampled only after this step completes.
export function writeChecked(
  dst: Raster,
  box: PenBox,
  glyph: Letter,
  brush: Brush,
  seed: number,
  scratch: Workspace,
  reference?: Brush,
) {
  const w = Math.ceil(box.w) + 10,
    h = Math.ceil(box.h) + 10;
  if (Math.min(w, h) < 24 || w * h > scratch.local.length) return false;
  const raster = { mask: scratch.local.subarray(0, w * h).fill(0), w, h };
  const local = { ...box, x: w / 2, y: h / 2 };
  const x0 = Math.floor(box.x - w / 2),
    y0 = Math.floor(box.y - h / 2);
  const place = (strict: boolean) =>
    tryPenProof(dst, raster, glyph, x0, y0, strict) ??
    (intact(raster, glyph, scratch, strict)
      ? copyStroke(dst, raster, x0, y0)
      : "retry");
  writePen(raster, local, glyph, brush, seed);
  let n = 0,
    lift = false;
  for (;;) {
    const proof = place(lift);
    if (proof !== "retry") return proof;
    if (n >= 2) return false;
    const retry =
      n === 0 && reference && Math.min(box.w, box.h) >= 108
        ? lifted(glyph, reference)
        : undefined;
    lift = !!retry;
    const reduced = retry ?? reduce(glyph, brush, n === 0 ? 0.79 : 0.43);
    raster.mask.fill(0);
    writePen(raster, local, reduced.letter, reduced.brush, seed);
    n++;
  }
}
function copyStroke(dst: Raster, raster: Raster, x0: number, y0: number) {
  const { w, h } = raster;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const a = raster.mask[y * w + x];
      if (!a) continue;
      const i = (y + y0) * dst.w + x + x0;
      if (
        x + x0 < 2 ||
        y + y0 < 2 ||
        x + x0 >= dst.w - 2 ||
        y + y0 >= dst.h - 2
      )
        return false;
      if (Math.min(dst.mask[i], a) >= 128) return false;
      dst.mask[i] = Math.max(a, dst.mask[i]);
    }
  return true;
}

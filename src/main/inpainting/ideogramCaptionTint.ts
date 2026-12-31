import type { FluxWorkerRequest } from "./fluxWorkerTypes";
import { displayTone, displayToneBins } from "./ideogramDisplayPalette";
import type { Crop } from "./ideogramPatchPaper";
import type { PixelRect } from "./maskGeometry";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { visitMaskComponents } from "./rasterMasks";

type Reading = Crop & { inkBounds: PixelRect | null };
type Spot = {
  hue: number[];
  span: number;
  total: number;
  hi: number;
  lo: number;
};
function mostFrequentTint(hist: Uint32Array) {
  let key = 0;
  for (let k = 1; k < hist.length; k++) {
    if (key && hist[k] <= hist[key]) continue;
    if (hist[k] < 128) continue;
    const a = displayTone(k);
    if (Math.max(...a) - Math.min(...a) > 88) key = k;
  }
  return key;
}
function measureTint(c: Reading): Spot | undefined {
  const r = c.inkBounds;
  if (!r) return;
  const span = Math.max(r.w, r.h);
  if (span < 90 || Math.min(r.w, r.h) > 0.75 * span) return;
  const sourceRect = { x: 0, y: 0, w: c.width, h: c.height };
  const hist = displayToneBins(
    { bitmap: c.original, width: c.width, sourceRect },
    c.stencil,
  );
  const total = hist.reduce((n, m) => n + m, 0);
  if (hist[0] < 0.12 * total || hist[511] < 0.04 * total) return;
  const key = mostFrequentTint(hist);
  if (!key || hist[key] < total * 0.055) return;
  const hue = displayTone(key);
  return {
    hue,
    span,
    total,
    hi: hue.indexOf(Math.max(...hue)),
    lo: hue.indexOf(Math.min(...hue)),
  };
}
function near(hue: number[], img: Buffer, i: number, r: number) {
  const k = i * 4;
  return (
    Math.abs(hue[0] - img[k]) < r &&
    Math.abs(hue[1] - img[k + 1]) < r &&
    Math.abs(hue[2] - img[k + 2]) < r
  );
}
function pale(img: Buffer, i: number) {
  const k = i * 4;
  return Math.min(img[k], img[k + 1], img[k + 2]) > 200;
}
function retainedTint(c: Crop, owner: Uint8Array, tone: Spot, pixels: Buffer) {
  const hits = new Uint8Array(owner.length);
  let dark = 0,
    lifted = 0;
  for (let i = 0; i < hits.length; i++) {
    if (!owner[i]) continue;
    const k = 4 * i;
    if (c.original[k + 3] !== 255) return;
    if (near(tone.hue, c.original, i, 47)) hits[i] = 1;
    if (
      c.stencil[i] &&
      Math.max(c.original[k], c.original[k + 1], c.original[k + 2]) < 80
    ) {
      dark++;
      if (pale(pixels, i)) lifted++;
    }
  }
  if (dark >= 0.12 * tone.total && lifted >= 0.68 * dark) return hits;
}
function inStencil(runs: readonly number[], stencil: Uint8Array) {
  let seen = 0;
  for (let k = 0; k < runs.length; k += 2)
    for (let i = runs[k]; i < runs[k + 1]; i++) if (stencil[i]) seen++;
  return seen;
}
function smallAccents(proof: Uint8Array, c: Crop, parts: number[][]) {
  if (!parts.length) return;
  const nearProof = dilateBinaryMaskDisk(proof, c.width, c.height, 6);
  for (const runs of parts) {
    if (inStencil(runs, nearProof) === inStencil(runs, c.stencil))
      for (let k = 0; k < runs.length; k += 2)
        proof.fill(1, runs[k], runs[k + 1]);
  }
}
function registeredTint(c: Crop, tone: Spot, hits: Uint8Array, pixels: Buffer) {
  const proof = new Uint8Array(hits.length),
    accents: number[][] = [];
  let count = 0,
    size = 0,
    retained = 0,
    marked = 0,
    largest = 0,
    smallest = Infinity;
  visitMaskComponents(hits, c.width, c.height, 3, (runs, n, r) => {
    if (n < 32) {
      if (n === inStencil(runs, c.stencil)) accents.push(runs.slice());
      return;
    }
    if (Math.min(r.w, r.h) < 6 || Math.max(r.w, r.h) > 0.45 * tone.span) return;
    const covered = inStencil(runs, c.stencil);
    if (covered < 0.55 * n || n > 0.8 * r.w * r.h) return;
    for (let k = 0; k < runs.length; k += 2)
      proof.fill(1, runs[k], runs[k + 1]);
    count++;
    size += n;
    marked += covered;
    largest = Math.max(largest, n);
    smallest = Math.min(smallest, n);
  });
  if (
    count < 5 ||
    size < 0.09 * tone.total ||
    marked < 0.72 * size ||
    largest > 0.48 * size ||
    largest < 1.75 * smallest
  )
    return;
  for (let i = 0; i < proof.length; i++)
    if (proof[i] && near(tone.hue, pixels, i, 66)) retained++;
  if (retained < 0.5 * size) return;
  smallAccents(proof, c, accents);
  return proof;
}
function tintReference(
  c: Crop,
  proof: Uint8Array,
  owner: Uint8Array,
  tone: Spot,
) {
  const fringe = dilateBinaryMaskDisk(proof, c.width, c.height, 2);
  const reference = Buffer.from(c.original);
  const { hi, lo } = tone;
  for (let i = 0; i < fringe.length; i++) {
    if (!fringe[i] || !owner[i]) continue;
    const k = 4 * i;
    const a = reference[k],
      b = reference[k + 1],
      d = reference[k + 2];
    if (
      !proof[i] &&
      (Math.max(a, b, d) - Math.min(a, b, d) < 13 ||
        reference[k + hi] < reference[k + lo])
    )
      continue;
    reference.fill(255, k, k + 3);
  }
  return reference;
}
function cleared(proof: Uint8Array, next: Buffer, tone: Spot) {
  let n = 0,
    remaining = 0,
    light = 0;
  for (let i = 0; i < proof.length; i++) {
    if (!proof[i]) continue;
    n++;
    if (near(tone.hue, next, i, 66)) remaining++;
    if (pale(next, i)) light++;
  }
  return remaining <= 0.08 * n && light > 0.7 * n;
}
// Ordinary captions can contain both dark type and a flat spot colour.
// Only when the dark type was cleared but the second ink was copied,
// hide the registered ink from one more prediction. Preserve the first
// restoration everywhere other than those registered strokes and their antialiasing.
export function retainedCaptionTint(
  req: FluxWorkerRequest,
  c: Reading,
  pixels: Buffer,
) {
  const owner = req.compositeOwnership;
  if (
    c.original.length !== pixels.length ||
    req.illustratedTitle !== "caption" ||
    req.speechBubble ||
    req.ideogramPrint ||
    !owner ||
    owner.length !== c.width * c.height ||
    c.stencil.length !== owner.length ||
    pixels.length !== 4 * owner.length
  )
    return;
  const tone = measureTint(c);
  if (!tone) return;
  const hits = retainedTint(c, owner, tone, pixels);
  if (!hits) return;
  const proof = registeredTint(c, tone, hits, pixels);
  if (!proof) return;
  const reference = tintReference(c, proof, owner, tone);
  return {
    reference,
    apply(next: Buffer) {
      if (next.length !== pixels.length || !cleared(proof, next, tone)) return;
      const around = dilateBinaryMaskDisk(proof, c.width, c.height, 3);
      for (let i = 0; i < around.length; i++) {
        if (!around[i] || !owner[i] || (hits[i] && !proof[i])) continue;
        const j = i * 4;
        if (!proof[i] && pixels[j + tone.hi] - pixels[j + tone.lo] < 9)
          continue;
        pixels[j] = next[j];
        pixels[j + 1] = next[j + 1];
        pixels[j + 2] = next[j + 2];
      }
    },
  };
}

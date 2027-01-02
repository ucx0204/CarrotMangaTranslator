import { trySceneLines } from "../runtimeSupport/nativeSoundPaper";
import { continuedCaptionLines } from "./continuedCaptionLines";
import { tryReadingProof } from "../runtimeSupport/nativeSourcePaper";
import type { FluxWorkerRequest } from "./fluxWorkerTypes";
import { neutralInk, type Crop } from "./ideogramPatchPaper";
import type { PixelRect } from "./maskGeometry";
import { visitMaskComponents } from "./rasterMasks";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";

type Printed = Crop & { pixels: Buffer };

// Measure the unprinted part of the edit and the exposed scan separately.
// Sampling only one side mistakes a white keyline for paper, or mistakes
// artwork just outside a white speech balloon for texture inside it.
function hasTone(
  c: Crop,
  outer: Uint8Array,
  inner: Uint8Array,
  fraction: number,
) {
  let area = 0,
    mid = 0;
  for (let i = 0; i < outer.length; i++) {
    if (inner[i]) {
      if (!outer[i]) return false;
      continue;
    }
    if (!outer[i]) continue;
    if (!neutralInk(c.original, 4 * i)) return false;
    const v = c.original[4 * i + 1];
    area++;
    mid += Number(v >= 80 && v < 235);
  }
  return area >= 256 && mid >= fraction * area;
}

function toneAcrossMargin(
  c: Crop,
  owner: Uint8Array,
  inside: number,
  outside: number,
) {
  if (!hasTone(c, owner, c.stencil, inside)) return false;
  const band = dilateBinaryMaskDisk(owner, c.width, c.height, 8);
  return hasTone(c, band, owner, outside);
}

export function texturedDialogue(req: FluxWorkerRequest, c: Crop) {
  const { compositeOwnership: owner, illustratedTitle: hint } = req;
  if (
    !req.verifyDialogue ||
    req.ideogramPrint ||
    owner?.length !== c.stencil.length
  )
    return false;
  if (req.speechBubble) return !hint && toneAcrossMargin(c, owner, 0.14, 0.25);
  return hint === "lettering" && toneAcrossMargin(c, owner, 0.65, 0.6);
}

// Black dialogue type on a transparent balloon needs its tone preserved.
// A broad white knockout on a drawing must itself disappear. Prefer the
// ordinary artwork prompt there, retaining the texture prompt for retry.
export function preserveTexture(req: FluxWorkerRequest, c: Crop) {
  if (!texturedDialogue(req, c)) return false;
  let area = 0,
    white = 0;
  for (let i = 0; i < c.stencil.length; i++) {
    if (!c.stencil[i]) continue;
    area++;
    white += Number(c.original[i * 4 + 1] >= 235);
  }
  return req.speechBubble ? white < 0.28 * area : white > 0.6 * area;
}

// Measure the white outline including holes and gaps. None of the light
// samples can belong to a connected component of the dark plane.
function lightMargin(f: Printed, r: PixelRect) {
  let prior = 0,
    both = 0;
  for (let y = r.y - 2; y < r.y + r.h + 2; y++)
    for (let x = r.x - 2; x < r.x + r.w + 2; x++) {
      const k = 4 * (y * f.width + x) + 1;
      if (f.original[k] > 219) {
        prior++;
        both += Number(f.pixels[k] > 185);
      }
    }
  return { prior, both };
}
function trace(f: Printed, runs: readonly number[]) {
  let selected = 0,
    dark = 0,
    matched = 0,
    error = 0;
  for (let j = 0; j < runs.length; j += 2) {
    for (let i = runs[j]; i < runs[j + 1]; i++) {
      const a = f.original[i * 4 + 1],
        b = f.pixels[i * 4 + 1];
      if (f.stencil[i]) selected++;
      if (a < 105) {
        dark++;
        matched += Number(b < 147);
      }
      error += Math.abs(a - b);
    }
  }
  return { selected, dark, matched, error };
}

function viable(f: Printed, r: PixelRect, area: number) {
  return (
    Math.min(r.w, r.h) >= 2 &&
    Math.max(r.w, r.h) >= 6 &&
    Math.max(r.w, r.h) <= 68 &&
    r.x >= 3 &&
    r.y >= 3 &&
    r.x + r.w + 3 <= f.width &&
    r.y + r.h + 3 <= f.height &&
    area * 40 >= 3 * r.w * r.h
  );
}

function measureIslands(f: Printed, counts: Uint32Array) {
  const plane = f.stencil.map((_, i) => Number(f.original[i * 4 + 1] < 151));
  visitMaskComponents(plane, f.width, f.height, 9, (runs, area, r) => {
    if (!viable(f, r, area)) return;
    const { selected, dark, matched, error } = trace(f, runs);
    if (selected * 25 < 22 * area || dark * 5 < 2 * area) return;
    const { prior, both } = lightMargin(f, r);
    if (prior * 25 < 14 * ((r.w + 4) * (r.h + 4) - area)) return;
    counts[5]++;
    counts[6] += area;
    if (
      matched * 100 >= 69 * dark &&
      both * 20 >= 13 * prior &&
      error <= 68 * area
    ) {
      counts[7]++;
      counts[8] += area;
    }
  });
}
function measurePrint(c: Crop, owner: Uint8Array, pixels: Buffer) {
  const counts = new Uint32Array(9);
  for (let i = 0; i < c.stencil.length; i++) {
    if (!c.stencil[i]) continue;
    if (!owner[i] || !neutralInk(c.original, 4 * i)) return;
    const old = c.original[i * 4 + 1],
      v = pixels[i * 4 + 1];
    counts[0]++;
    if (old < 105) {
      counts[1]++;
      counts[3] += Number(v < 131);
    }
    if (old >= 221) {
      counts[2]++;
      counts[4] += Number(v >= 195);
    }
  }
  if (counts[3] >= 32 && counts[4] >= 16)
    measureIslands({ ...c, pixels }, counts);
  return counts;
}

function singleMask(req: FluxWorkerRequest) {
  return (
    sceneReading(req) ||
    (req.illustratedTitle === "balloon-edge-reading" &&
      !req.compositeOwnership &&
      !req.speechBubble)
  );
}

function compatible(req: FluxWorkerRequest, c: Crop, pixels: Buffer) {
  const { illustratedTitle: hint, compositeOwnership: owner } = req;
  const n = c.stencil.length;
  if (
    n !== c.width * c.height ||
    c.original.length !== 4 * n ||
    pixels.length !== 4 * n
  )
    return;
  if (!req.verifyDialogue || req.ideogramPrint) return;
  if (singleMask(req)) return c.stencil;
  if (owner?.length !== n) return;
  if (!hint || hint === "caption" || hint === "lettering") return owner;
}

function repeated(counts: Uint32Array) {
  const [, dark, pale, kept, bright, , mass, hits, retained] = counts;
  return (
    hits >= 3 &&
    retained >= 96 &&
    retained * 4 >= 3 * mass &&
    kept * 5 >= 4 * dark &&
    bright * 5 >= 4 * pale
  );
}

// White type on black can leave no isolated dark components at all. A
// small aside at a balloon rim may have only two. In both cases require
// near-identical retention of *both* original polarities.
function retainedReading(
  hint: FluxWorkerRequest["illustratedTitle"],
  counts: Uint32Array,
) {
  const [area, dark, pale, kept, bright, , mass, hits, retained] = counts;
  if (kept < 0.94 * dark || bright < 0.94 * pale) return false;
  if (hint === "caption")
    return area >= 320 && dark * 3 >= area && pale * 6 >= area;
  return (
    hint === "balloon-edge-reading" &&
    pale >= 0.65 * area &&
    hits >= 2 &&
    retained >= 48 &&
    retained >= 0.75 * mass
  );
}

// Ordinary readings may have neither a detected speech bubble nor a sound
// label. Treat outline, ink and adjacent paper as a unit. A retained line in
// a drawing is not enough to discard a previously verifiable edit.
export function readingEvidence(
  req: FluxWorkerRequest,
  c: Crop,
  pixels: Buffer,
) {
  const owner = compatible(req, c, pixels);
  if (!owner) return;
  const native = tryReadingProof(c, owner, pixels);
  const result = native === undefined ? measurePrint(c, owner, pixels) : native;
  if (!result) return;
  const [area, dark, pale, , bright] = result;
  if (area < 160 || dark < 64) return;
  if (repeated(result) || retainedReading(req.illustratedTitle, result))
    return "copy";
  if (
    req.illustratedTitle === "lettering" &&
    pale * 5 >= 2 * area &&
    bright * 2 < pale
  )
    return "lost-paper";
  if (req.illustratedTitle === "caption")
    return captionProof(c, owner, pixels, result);
}

function captionProof(
  c: Crop,
  owner: Uint8Array,
  pixels: Buffer,
  result: Uint32Array,
) {
  const proof = markedCaption(result);
  if (proof === "cluster" && continuedCaptionLines(c, owner, pixels)) return;
  return proof;
}
function markedCaption(result: Uint32Array) {
  const [area, dark, pale, , , source, mass, hits, retained] = result;
  if (pale * 2 < area || dark * 3 > area || source < 6) return;
  if (hits >= 2 && retained >= 120 && retained * 12 >= mass) return "cluster";
  if (hits && retained >= 48) return "fragment";
}

export type ReadingEvidence = ReturnType<typeof readingEvidence>;
export function printedRetry(proof: ReadingEvidence, guide: boolean) {
  if (proof === "lost-paper") return "preserve";
  if (proof && guide) return "guide";
}

function sceneReading(r: FluxWorkerRequest) {
  return (
    r.verifyDialogue &&
    r.illustratedTitle === "isolated-title-stock" &&
    !r.compositeOwnership &&
    !r.ideogramPrint &&
    !r.speechBubble
  );
}

// A registered single-mask caption includes its entire white keyline.
// A rejected edit on smooth paper can be repaired from paired contours.
// A screen or an ambiguous crossing still requires a marked image.
export function retrySceneReading(
  request: FluxWorkerRequest,
  inputs: Crop,
  allowGuide: boolean,
) {
  if (!sceneReading(request)) return;
  return trySceneLines(inputs) ?? (allowGuide ? ("guide" as const) : undefined);
}

function marginContrast(
  { width, original }: Crop,
  owner: Uint8Array,
  ink: Uint8Array,
  result?: Buffer,
) {
  let black = 0,
    white = 0,
    drift = 0;
  let total = 0,
    keep = 0,
    edges = 0,
    mid = 0;
  for (let i = 0; i < owner.length; i++) {
    if (!owner[i]) continue;
    total++;
    if (ink[i]) continue;
    const k = 4 * i;
    const level = original[k + 1];
    if (original[k] !== level || original[k + 2] !== level) return;
    const across =
      i % width === width - 1 ? 0 : Math.abs(level - original[k + 5]);
    const down =
      i + width >= ink.length
        ? 0
        : Math.abs(level - original[k + 1 + 4 * width]);
    edges += Number(Math.max(across, down) > 72);
    mid += Number(level > 42 && level < 210);
    if (result) {
      black += Number(level < 42);
      white += Number(level > 225);
      drift += Number(
        Math.max(
          Math.abs(result[k] - level),
          Math.abs(result[k + 1] - level),
          Math.abs(result[k + 2] - level),
        ) > 48,
      );
    }
    keep++;
  }
  if (keep < Math.max(96, total * 0.1)) return;
  return { keep, edges, mid, black, white, drift };
}

export function screenedMargin(
  input: Crop,
  owner: Uint8Array,
  ink: Uint8Array,
  result?: Buffer,
) {
  const samples = marginContrast(input, owner, ink, result);
  if (!samples) return false;
  const { keep, edges, mid, black, white, drift } = samples;
  if (edges >= keep * 0.2 && mid >= keep * 0.2) return true;
  // A caption spanning a dark fade and a light figure has no single
  // surrounding tone. Reuse a stable outer bank only when the prediction
  // agrees with that bank on both sides. The complete edit, including
  // every ink pixel, still has to pass the ordinary crop verifier.
  return (
    keep >= 256 &&
    black * 6 >= keep &&
    white * 6 >= keep &&
    mid * 6 >= keep &&
    edges * 40 >= keep &&
    drift * 50 <= keep
  );
}

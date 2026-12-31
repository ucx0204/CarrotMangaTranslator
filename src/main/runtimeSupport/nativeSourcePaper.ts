import { pairFrames, type Window, isRasterSize } from "./nativeWindows";
import { nativeBitmapView, isRasterRect, rasterStage } from "./nativeRaster";
import { tryPastePaper } from "./nativePaper";
import type { PixelRect } from "../../shared/region";

import { exactCrop, type Crop } from "./nativeScreen";

type Samples = { active: number[]; probes: number[]; wide: Uint8Array };

function positions(points: number[], limit: number) {
  const ids = new Uint32Array(points.length);
  for (let i = 0; i < ids.length; i++) {
    ids[i] = points[i];
    if (ids[i] !== points[i] || ids[i] >= limit) return;
  }
  return ids;
}

// The single-use path reuses the sample buffer for the proposed colours.
// Zero is a measured refusal. An unavailable stage or stale bound falls
// through to the reusable boundary path.
export function trySourceCandidate(crop: Crop, box: PixelRect) {
  const predict = rasterStage("sourceCandidate");
  if (!predict || !exactCrop(crop) || !isRasterRect(box)) return;
  const { width, original, stencil } = crop;
  const capacity = Math.min(stencil.length, (box.w + 6) * (box.h + 6));
  const patch = new Uint32Array(capacity);
  const count = predict(width, original, stencil, patch);
  if (count === 0) return null;
  if (count === undefined || count > 65_536 || count > capacity) return;
  const result = Buffer.from(original);
  let cursor = 0;
  for (let i = 0; i < stencil.length; i++) {
    if (!stencil[i]) continue;
    const color = patch[cursor++];
    if (color >>> 24 !== 255) return;
    result.writeUInt32LE(color, i * 4);
  }
  if (cursor === count) return result;
}

export function trySourceSamples(
  crop: Crop,
  box: PixelRect,
  wide: Uint8Array,
  radius: number,
) {
  const collect = rasterStage("sourceSamples");
  if (
    !collect ||
    !exactCrop(crop) ||
    !isRasterRect(box) ||
    !Number.isSafeInteger(radius) ||
    radius < 0
  )
    return;
  const { width, original, stencil } = crop;
  const capacity = Math.min(
    stencil.length,
    (box.w + 2 * radius) * (box.h + 2 * radius),
  );
  const ids = new Uint32Array(capacity),
    counts = new Uint32Array(2);
  const status = collect(width, original, stencil, wide, ids, counts);
  if (status === 0) return null;
  if (status !== 1) return;
  const [end, start] = counts;
  const active = Array.from(ids.subarray(0, end)),
    collar = Array.from(ids.subarray(start));
  const probes: number[] = [];
  const step = Math.ceil(collar.length / 320);
  for (let i = 0; i < collar.length; i += step) probes.push(collar[i]);
  return { wide, active, collar, probes };
}

export function trySourceRepair(crop: Crop, boundary: Samples) {
  const restore = rasterStage("sourceRepair");
  if (!restore || !exactCrop(crop)) return;
  const { width, original, stencil } = crop;
  const ids = positions(boundary.active, stencil.length);
  const probes = positions(boundary.probes, stencil.length);
  if (!ids || !probes) return;
  // Stage only the pixels being replaced. Most candidates are rejected.
  const pixels = new Uint32Array(ids.length);
  const { wide } = boundary;
  const status = restore(width, original, stencil, wide, probes, ids, pixels);
  if (status === 0) return null;
  if (status !== 1) return;
  const result = Buffer.from(original);
  for (let i = 0; i < ids.length; i++)
    result.writeUInt32LE(pixels[i], ids[i] * 4);
  return result;
}

export function trySourceEvidence(crop: Crop, pixels: Buffer, box: PixelRect) {
  if (!exactCrop(crop) || !isRasterRect(box)) return;
  const status = rasterStage("sourceEvidence")?.(
    crop.width,
    crop.original,
    crop.stencil,
    pixels,
    Uint32Array.of(box.x, box.y, box.w, box.h),
  );
  if (status === 0 || status === 1) return status === 1;
}

export function trySourceSubstrate(
  crop: Crop,
  prior: Buffer,
  collar: number[],
) {
  const verify = rasterStage("sourceSubstrate");
  if (!verify || !exactCrop(crop)) return;
  const ids = positions(collar, crop.stencil.length);
  if (!ids) return;
  const status = verify(crop.width, crop.original, crop.stencil, prior, ids);
  if (status === 0 || status === 1) return status === 1;
}

export function trySourceAgreement(
  first: Buffer,
  second: Buffer,
  active: number[],
) {
  const check = rasterStage("sourceAgreement");
  if (!check) return;
  const ids = positions(active, first.length / 4);
  if (!ids) return;
  const status = check(ids.length, first, second, ids);
  if (status === 0 || status === 1) return status === 1;
}

export function tryClosedPaper(
  original: Buffer,
  stencil: Uint8Array,
  width: number,
  height: number,
  punctuation: boolean,
) {
  const restore = rasterStage("closedPaper");
  if (
    !restore ||
    !exactCrop({ original, stencil, width, height }) ||
    stencil.length > 4 * 1024 * 1024
  )
    return;
  const result = Buffer.allocUnsafe(original.length);
  const status = restore(
    width,
    original,
    stencil,
    Uint32Array.of(Number(punctuation)),
    result,
  );
  if (status === 0) return null;
  if (status === 1) return result;
}
export function tryBurstPaper(
  crop: Crop,
  bounds: PixelRect,
  word: PixelRect,
  fringe: boolean,
) {
  const measure = rasterStage("burstPaper");
  const { original, stencil, width } = crop;
  const { x, y, w, h } = bounds;
  if (
    !measure ||
    !exactCrop(crop) ||
    !isRasterRect(word) ||
    w * h > 4 * 1024 * 1024
  )
    return;
  const page = nativeBitmapView(original, width, bounds);
  if (!page) return;
  const mask = stencil.subarray(y * width + x, (y + h - 1) * width + x + w);
  const params = Uint32Array.of(
    w,
    h,
    Number(fringe),
    word.x - x,
    word.y - y,
    word.w,
    word.h,
  );
  const data = new Uint8Array(w * h),
    pixels = new Uint8Array(3);
  const status = measure(width, page, mask, params, data, pixels);
  if (status === 0) return null;
  if (status !== 1) return;
  const result = Buffer.from(original);
  if (tryPastePaper({ bounds, data, pixels }, result, width)) return result;
}

export function tryPrintedColumns(
  original: Buffer,
  stencil: Uint8Array,
  width: number,
  height: number,
) {
  if (!exactCrop({ original, stencil, width, height })) return;
  const status = rasterStage("printedColumns")?.(width, original, stencil);
  if (status === 0 || status === 1) return status === 1;
}
export function trySeparatePaper(
  original: Buffer,
  stencil: Uint8Array,
  width: number,
  height: number,
) {
  const separate = rasterStage("separatePaper");
  if (
    !separate ||
    !exactCrop({ original, stencil, width, height }) ||
    stencil.length > 4 * 1024 * 1024
  )
    return;
  const data = new Uint8Array(stencil.length);
  const pixels = new Uint8Array(3);
  const status = separate(width, original, stencil, data, pixels);
  if (status === 0) return null;
  if (status !== 1) return;
  const bounds = { x: 0, y: 0, w: width, h: height };
  const result = Buffer.from(original);
  if (tryPastePaper({ bounds, data, pixels }, result, width)) return result;
}
export function trySmallReadings(
  original: Buffer,
  paper: Buffer,
  stencil: Uint8Array,
  width: number,
  height: number,
) {
  if (!exactCrop({ original, stencil, width, height })) return false;
  return (
    rasterStage("smallReadings")?.(width, original, stencil, paper) !==
    undefined
  );
}

export function tryWhiteRinging(
  original: Buffer,
  restored: Buffer,
  width: number,
  height: number,
  box: PixelRect,
) {
  if (
    original.length !== width * height * 4 ||
    original.length !== restored.length ||
    !isRasterRect(box)
  )
    return false;
  const { x, y, w, h } = box;
  return (
    rasterStage("whiteRinging")?.(
      width,
      original,
      Uint32Array.of(x, y, w, h),
      restored,
    ) !== undefined
  );
}

export function tryReadingProof(c: Crop, owner: Uint8Array, pixels: Buffer) {
  const stage = rasterStage("readingProof");
  if (
    !stage ||
    !exactCrop(c) ||
    owner.length !== c.stencil.length ||
    pixels.length !== c.original.length
  )
    return;
  const counts = new Uint32Array(9);
  const rc = stage(c.width, c.original, pixels, c.stencil, owner, counts);
  if (rc === 0) return null;
  if (rc === 1) return counts;
}

export function tryBalloonAside(f: {
  bounds: PixelRect;
  word: PixelRect;
  em: number;
  gray: Uint8Array;
  print: Uint8Array;
  owner: Uint8Array;
  peers: Uint8Array;
}) {
  const run = rasterStage("balloonAside");
  if (
    !run ||
    !isRasterRect(f.bounds) ||
    !isRasterRect(f.word) ||
    !Number.isSafeInteger(f.em)
  )
    return;
  const { x, y, w, h } = f.word;
  const data = new Uint8Array(f.gray.length);
  const status = run(
    f.bounds.w,
    f.gray,
    f.print,
    f.owner,
    f.peers,
    Uint32Array.of(x, y, w, h, f.em),
    data,
  );
  if (status === 0) return null;
  if (status === 1) return { data, pixels: Uint8Array.of(255, 255, 255) };
  if (status === 2) {
    const pixels = new Uint8Array(3 * data.length);
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue;
      pixels.fill(data[i], 3 * i, 3 * i + 3);
      data[i] = 1;
    }
    return { data, pixels };
  }
}

export function tryCaptionResidue(
  c: Crop,
  owner: Uint8Array,
  pixels: Buffer,
  r: PixelRect,
  mode: "caption" | "aside",
) {
  const check = rasterStage("captionResidue");
  if (
    !check ||
    !exactCrop(c) ||
    !isRasterRect(r) ||
    owner.length !== c.stencil.length ||
    pixels.length !== c.original.length
  )
    return;
  const status = check(
    c.width,
    c.original,
    pixels,
    c.stencil,
    owner,
    Uint32Array.of(r.x, r.y, r.w, r.h, Number(mode === "aside")),
  );
  if (status === 0 || status === 1) return status === 1;
}

export function tryFlatCandidate(
  input: {
    source: Buffer;
    generated: Buffer;
    width: number;
    height: number;
    crop: PixelRect;
    nativeFlux?: boolean;
    speechBubble?: boolean;
    core?: Window;
  },
  constraint: Window,
  context?: Buffer,
) {
  const run = rasterStage("flatCandidate");
  const { width, height, crop, core, source, generated } = input;
  if (
    !run ||
    !isRasterSize(width, height) ||
    source.length !== width * height * 4
  )
    return false;
  const owned = core ?? constraint;
  const b = owned.bounds;
  if (![crop, constraint.bounds, b].every(isRasterRect)) return false;
  const flags =
    Number(!!input.nativeFlux) +
    2 * Number(!!input.speechBubble) +
    4 * Number(!!core) +
    8 * Number(!!context);
  const plan = Uint32Array.of(
    ...pairFrames(crop, constraint.bounds),
    b.x,
    b.y,
    b.w,
    b.h,
    flags,
  );
  return (
    run(
      width,
      source,
      constraint.data,
      owned.data,
      plan,
      generated,
      context ?? new Uint8Array(1),
    ) === 1
  );
}

// Undefined is the portable path. Null means no qualifying outline was found.
export function tryCaptionOutlines(
  pixels: Uint8Array,
  stride: number,
  box: PixelRect,
  face: number,
  mode: "dialogue" | "margin",
) {
  const run = rasterStage("captionOutlines");
  if (!run || !Number.isFinite(face)) return;
  const view = nativeBitmapView(pixels, stride, box);
  if (!view) return;
  const result = new Float64Array(4);
  const status = run(
    stride,
    view,
    Uint32Array.of(box.w, box.h, Number(mode === "margin")),
    Float64Array.of(face),
    result,
  );
  if (status === 0) return null;
  if (status === 1) return result;
}

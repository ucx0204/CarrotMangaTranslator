import type { PNG } from "pngjs";
import { rasterStage, isRasterRect } from "./nativeRaster";
import { trySoundPattern } from "./nativeScreenInk";

const empty = Uint8Array.of(0);

export function trySoundProof(image: PNG, output: PNG, template?: PNG) {
  const match =
    template?.width === image.width && template.height === image.height;
  return (
    rasterStage("soundProof")?.(
      image.width,
      image.data,
      match ? template.data : empty,
      output.data,
    ) === 1
  );
}

export function tryKeylineInk(src: PNG, clean: PNG) {
  const stage = rasterStage("keylineInk");
  if (!stage) return;
  const marks = new Uint8Array(src.width * src.height);
  const n = stage(src.width, src.data, clean.data, marks);
  if (n === 0) return null;
  if (n === 1) return marks;
}

export function trySoundPrint(
  layer: PNG,
  ink: {
    tone: number;
    pen: number;
    rim: number;
    hollow: boolean;
    pattern?: unknown;
  },
) {
  if (ink.hollow && ink.pattern) return trySoundPattern(layer, ink);
  return (
    rasterStage("soundPrint")?.(
      layer.width,
      Float64Array.of(ink.rim, ink.tone, ink.pen, Number(ink.hollow)),
      layer.data,
    ) === 1
  );
}

export function tryGuideDots(guide: PNG, raw: PNG) {
  const stage = rasterStage("dotGuide");
  if (!stage || guide.width !== raw.width || guide.height !== raw.height)
    return;
  const tones = new Uint8Array(raw.width * raw.height);
  const n = stage(raw.width, guide.data, raw.data, tones);
  if (n === 0) return null;
  if (n === 1) return tones;
}

export function restoreDots(tones: Uint8Array) {
  return (layer: PNG) => {
    if (rasterStage("restoreDots")?.(layer.width, tones, layer.data) === 1)
      return;
    for (let i = 0; i < tones.length; i++) {
      const k = i * 4;
      if (tones[i] && layer.data[k + 3] === 255)
        layer.data[k] = layer.data[k + 1] = layer.data[k + 2] = tones[i];
    }
  };
}

export function tryLetterInk(w: number, data: Buffer, strokes: Uint8Array) {
  const counts = new Uint32Array(2);
  if (rasterStage("letterInk")?.(w, data, strokes, counts) === 1) return counts;
}

export function tryCounterShape(
  data: Buffer,
  queue: Uint32Array,
  size: number,
  w: number,
  strokes: Uint8Array,
) {
  if (size < 256) return;
  const out = new Uint32Array(3);
  if (
    rasterStage("counterShape")?.(
      w,
      data,
      strokes,
      queue.subarray(0, size),
      out,
    ) !== 1
  )
    return;
  const [white, perimeter, box] = out;
  return {
    white,
    compactness: (4 * Math.PI * size) / (perimeter * perimeter),
    box,
  };
}

type SavedFrame = {
  before: Buffer;
  after: Buffer;
  mask: Uint8Array;
  width: number;
  box: { x: number; y: number; w: number; h: number };
};

export function savedEvidence(
  kind: "savedDarkStrokes" | "savedPrinted" | "savedScreen",
  f: SavedFrame,
) {
  const { x, y, w, h } = f.box;
  if (
    ![x, y, w, h].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    w < 1 ||
    h < 1 ||
    x + w > f.width ||
    y + h > f.mask.length / f.width
  )
    return;
  const proof = rasterStage(kind)?.(
    f.width,
    f.before,
    f.after,
    f.mask,
    Uint32Array.of(x, y, w, h),
  );
  if (proof === 0 || proof === 1 || proof === 2) return proof;
}

export function manualEvidence(
  kind: "savedRetained" | "savedManual",
  w: number,
  before: Buffer,
  after: Buffer,
) {
  const proof = rasterStage(kind)?.(w, before, after);
  if (proof === 0 || proof === 1 || proof === 2) return proof;
}
export function clearedBackground(
  w: number,
  before: Buffer,
  after: Buffer,
  ink: Uint8Array,
) {
  const status = rasterStage("savedBackground")?.(w, before, after, ink);
  if (status === 0 || status === 1) return status === 1;
}

export function tryScreenedPeer(
  image: { width: number; bitmap: Buffer },
  box: SavedFrame["box"],
  peer: Uint8Array,
) {
  const { x, y, w, h } = box;
  const isolate = rasterStage("isolateScreenPrint");
  if (
    !isolate ||
    peer.length !== w * h ||
    peer.length > 400_000 ||
    ![x, y, w, h].every(Number.isSafeInteger)
  )
    return;
  const model = new Uint8Array(peer.length),
    paste = new Uint8Array(peer.length);
  const status = isolate(
    image.width,
    image.bitmap,
    Uint32Array.of(x, y, w, h),
    peer,
    model,
    paste,
  );
  if (status === 0) return null;
  if (status === 1)
    return {
      model: { bounds: box, data: model },
      paste: { bounds: box, data: paste },
    };
}

// A negative decision about the measured paper must not retry a different
// reconstruction. Unsupported layouts still go through the portable path.
export function trySoundBackdrop(
  page: { width: number; bitmap: Uint8Array },
  bounds: SavedFrame["box"],
  { ink, open }: { ink: Uint8Array; open: Uint8Array },
) {
  const restore = rasterStage("restoreBackdrop");
  if (!restore || !isRasterRect(bounds) || ink.length > 2_000_000) return;
  const { x, y, w, h } = bounds;
  const pixels = new Uint8Array(3 * ink.length);
  const status = restore(
    page.width,
    page.bitmap,
    Uint32Array.of(x, y, w, h),
    ink,
    open,
    pixels,
  );
  if (status === 0) return null;
  if (status === 1) return { bounds, data: ink, pixels };
}

export function trySoundSpeedLines(
  gray: Uint8Array,
  bounds: SavedFrame["box"],
  { ink, open }: { ink: Uint8Array; open: Uint8Array },
) {
  const restore = rasterStage("restoreSpeedLines");
  if (
    !restore ||
    gray.length !== bounds.w * bounds.h ||
    gray.length > 2_000_000
  )
    return;
  const data = new Uint8Array(gray.length);
  const pixels = new Uint8Array(3 * gray.length);
  if (restore(bounds.w, gray, ink, open, data, pixels) === 1)
    return { bounds, data, pixels };
}

// The caller owns a single opaque frame, with no condition/owner split.
export function trySceneLines({
  original,
  stencil,
  width,
  height,
}: {
  original: Buffer;
  stencil: Uint8Array;
  width: number;
  height: number;
}) {
  const trace = rasterStage("restoreSceneLines");
  if (
    !trace ||
    width * height !== stencil.length ||
    stencil.length > 1_048_576 ||
    original.length !== 4 * stencil.length
  )
    return;
  const pixels = Buffer.allocUnsafeSlow(original.length);
  if (trace(width, original, stencil, pixels) === 1) return pixels;
}

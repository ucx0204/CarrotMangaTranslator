import type { PixelRect } from "../../shared/region";
import { isRasterRect, rasterStage } from "./nativeRaster";
import { pairFrames, isBytePlane } from "./nativeWindows";

type Window = { bounds: PixelRect; data: Uint8Array };
type Reading = {
  page: { width: number };
  owner: Window;
  measured?: Window;
  original: Buffer;
  result: Buffer;
  changed: Uint8Array;
  protectedMask?: Uint8Array;
};
// The optional trailing rectangles are consumed only by the fused white
// correction. The same first 14 fields describe the ABI 12 evidence pass.
function fringeInputs(
  f: Reading,
  word: PixelRect,
  peers: readonly PixelRect[] = [],
) {
  const measured = f.measured ?? f.owner;
  if (
    word.w * word.h > 180000 ||
    peers.length > 1024 ||
    ![word, f.owner.bounds, measured.bounds, ...peers].every(isRasterRect)
  )
    return;
  const args = Uint32Array.of(
    ...pairFrames(word, f.owner.bounds),
    measured.bounds.x,
    measured.bounds.y,
    measured.bounds.w,
    measured.bounds.h,
    Number(!!f.measured),
    Number(!!f.protectedMask),
    ...peers.flatMap(({ x, y, w, h }) => [x, y, w, h]),
  );
  return [
    f.changed,
    f.protectedMask ?? f.changed,
    f.owner.data,
    measured.data,
    args,
  ] as const;
}

export function tryWhiteEdges(
  f: Reading,
  word: PixelRect,
  peers: () => PixelRect[],
) {
  const level = rasterStage("whiteEdges");
  if (!level) return false;
  const inputs = fringeInputs(f, word, peers());
  if (!inputs) return false;
  const status = level(f.page.width, f.original, ...inputs, f.result);
  // Zero denotes an ordinary refusal with the whole page left intact.
  return status === 0 || status === 1;
}

export function tryPaperFringe(f: Reading, word: PixelRect) {
  const scan = rasterStage("paperFringe");
  if (!scan) return;
  const inputs = fringeInputs(f, word);
  if (!inputs) return;
  const n = word.w * word.h;
  const indices = new Uint32Array(n);
  const count = scan(f.page.width, f.original, f.result, ...inputs, indices);
  if (count !== undefined && count <= n) return indices.subarray(0, count);
}

export function tryContourTips(
  pixels: Buffer,
  width: number,
  frame: PixelRect,
  near: PixelRect,
  tips: boolean | "local",
) {
  const scan = rasterStage("contourTips");
  if (!scan || !isRasterRect(frame) || !isRasterRect(near)) return;
  const args = Uint32Array.of(
    ...pairFrames(frame, near),
    tips === "local" ? 2 : Number(tips),
  );
  const out = new Float64Array(9 * 96);
  const count = scan(width, pixels, args, out);
  if (count === undefined || count > 96) return;
  return Array.from({ length: count }, (_, t) => {
    const i = t * 9;
    return {
      x: out[i],
      y: out[i + 1],
      dx: out[i + 2],
      dy: out[i + 3],
      noise: out[i + 4],
      width: out[i + 5],
      shade: out[i + 6],
      length: out[i + 7],
      ...(out[i + 8] ? { turned: true as const } : {}),
    };
  });
}

export function tryRetainedMarks(o: Reading, b: PixelRect) {
  if (!isRasterRect(b)) return;
  const result = rasterStage("retainedMarks")?.(
    o.page.width,
    o.original,
    o.result,
    Uint32Array.of(b.x, b.y, b.w, b.h),
  );
  if (result !== undefined) return result === 1;
}

export function tryMeasuredMarks(o: Reading, b: PixelRect, owned: Uint8Array) {
  const scan = rasterStage("measuredMarks");
  if (!scan || !isRasterRect(b) || owned.length !== b.w * b.h) return;
  const { original, result, changed, protectedMask } = o;
  const layers = new Uint8Array(owned.length * 2);
  const frame = Uint32Array.of(b.x, b.y, b.w, b.h, Number(!!protectedMask));
  const stats = new Uint32Array(2);
  const status = scan(
    o.page.width,
    original,
    result,
    changed,
    protectedMask ?? changed,
    owned,
    frame,
    layers,
    stats,
  );
  if (status === 0) return null;
  if (status === 1)
    return {
      ink: layers.subarray(0, owned.length),
      erased: layers.subarray(owned.length),
      owned,
      cleared: stats[0],
      spread: stats[1],
    };
}

export function tryMarkPartition(
  o: Reading,
  peer: Window,
  patch: PixelRect,
  data: Uint8Array,
  box: PixelRect,
) {
  const partition = rasterStage("markPartition");
  const { owner } = o;
  if (
    !partition ||
    ![owner.bounds, peer.bounds, patch, box].every(isRasterRect)
  )
    return;
  const frames = Uint32Array.of(
    ...pairFrames(patch, owner.bounds),
    ...pairFrames(peer.bounds, box),
  );
  const stats = new Uint32Array(3);
  const neighbours = partition(
    o.page.width,
    o.original,
    o.result,
    o.changed,
    owner.data,
    peer.data,
    data,
    frames,
    stats,
  );
  if (neighbours !== undefined) return { neighbours, retained: stats[0] };
}

export function tryRestoredPrint(
  width: number,
  {
    sourceBitmap,
    bitmap,
    contextBitmap,
  }: { sourceBitmap: Buffer; bitmap: Buffer; contextBitmap: Buffer },
  frame: Window["bounds"],
  local: Uint8Array,
  validation: Uint8Array,
  selection?: Window,
) {
  const test = rasterStage("restoredWhite");
  if (
    !test ||
    !isBytePlane(local, frame) ||
    (selection && !isBytePlane(selection.data, selection.bounds))
  )
    return;
  const plan = selection
    ? pairFrames(frame, selection.bounds)
    : Uint32Array.of(frame.x, frame.y, frame.w, frame.h);
  const status = test(
    width,
    sourceBitmap,
    bitmap,
    contextBitmap,
    local,
    validation,
    selection?.data ?? local,
    plan,
  );
  if (status !== undefined) return status === 1;
}

// A declined preflight retains the original file-based inspection.
export function canSkipPenCheck(
  width: number,
  original: Buffer,
  stencil: Uint8Array,
  prior: Buffer,
) {
  return rasterStage("dialogueBridge")?.(width, original, stencil, prior) === 0;
}

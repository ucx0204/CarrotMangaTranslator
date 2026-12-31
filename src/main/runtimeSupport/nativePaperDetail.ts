import type { PixelRect } from "../../shared/region";
import { paperRepair } from "./nativePaper";
import { screenWeights } from "./nativeScreenFit";

type Mask = { bounds: PixelRect; data: Uint8Array };
const unbounded = new Uint8Array(1);

/** Both planes belong to this uncommitted white-paper proposal. A missing
 * limit property means a caller supplied an opaque ownership callback. */
export function tryWorkflowFlecks(
  field: {
    o: { width: number };
    bounds: PixelRect;
    word: PixelRect;
    em: number;
    mark: Uint8Array;
    limit?: Mask;
  },
  gray: Uint8Array,
  ink: Uint8Array,
  data: Uint8Array,
  edge: boolean,
) {
  if (!("limit" in field) || gray.length < 1024 || gray.length > 640_000)
    return;
  const { bounds, word, limit, mark, em } = field;
  const stage = limit
    ? paperRepair("workflowFlecks", bounds, word, limit.bounds)
    : paperRepair("workflowFlecks", bounds, word);
  if (!stage) return;
  const status = stage.apply(
    field.o.width,
    gray,
    mark,
    limit?.data ?? unbounded,
    stage.layout,
    Float64Array.of(em, Number(edge)),
    ink,
    data,
  );
  if (status === 0 || status === 1) return status === 1;
}

/** A sparse list preserves the host's ordering and leaves its data untouched
 * until the detector and ownership checks have approved each position. */
export function tryRingingSites(
  {
    original,
    stride,
    bounds,
    ink,
    data,
    pixels,
  }: Mask & {
    original: Buffer;
    stride: number;
    ink: Uint8Array;
    pixels: Uint8Array;
  },
  word: PixelRect,
) {
  const stage = paperRepair("ringingSites", bounds, {
    ...word,
    x: word.x - bounds.x,
    y: word.y - bounds.y,
  });
  if (!stage || data.length > 260_000) return;
  const sites = new Uint32Array(
    Math.min(2048, Math.ceil((word.w * word.h) / 32)),
  );
  const count = stage.apply(
    stride,
    original,
    ink,
    pixels,
    data,
    stage.layout,
    sites,
  );
  if (count !== undefined && count <= sites.length)
    return sites.subarray(0, count);
}

/** Sample the original colour crop and the detector on their own strides.
 * Neither a luminance plane nor an aligned detector copy crosses the ABI. */
export function tryCaptionReading(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  instance: Mask,
) {
  const n = bounds.w * bounds.h;
  if (n > 2_000_000) return;
  const stage = paperRepair("captionReading", bounds, instance.bounds);
  if (!stage) return;
  const data = new Uint8Array(n);
  const limit = new Uint8Array(n);
  const status = stage.apply(
    stride,
    bitmap,
    instance.data,
    stage.layout,
    data,
    limit,
  );
  if (status === 0) return null;
  if (status === 1)
    return {
      compositeMask: { bounds, data },
      constraint: { bounds, data: limit },
      featherPx: 2,
    };
}

export function tryWhiteReading(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  instance: Mask,
) {
  const stage = paperRepair("whiteReading", bounds, instance.bounds);
  if (!stage || bounds.w * bounds.h > 1_300_000) return;
  const data = new Uint8Array(bounds.w * bounds.h);
  const status = stage.apply(stride, bitmap, instance.data, stage.layout, data);
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}

/** The selected strip never exceeds the word padded by twelve pixels.
 * Retain only its actual extent in the final page plan. */
export function tryDecoratedReading(
  bitmap: Buffer,
  stride: number,
  {
    word,
    owner,
    balloon,
    print,
    em,
    reading,
  }: {
    word: PixelRect;
    owner: Mask;
    balloon: Mask;
    print: Mask;
    em: number;
    reading: string;
  },
) {
  const stage = paperRepair(
    "decoratedReading",
    word,
    owner.bounds,
    balloon.bounds,
    print.bounds,
  );
  const capacity = (word.w + 24) * (word.h + 24);
  if (!stage || capacity > 260_000) return;
  const data = new Uint8Array(capacity);
  const rect = new Uint32Array(4);
  const status = stage.apply(
    stride,
    bitmap,
    owner.data,
    balloon.data,
    print.data,
    stage.layout,
    Float64Array.of(em, reading.length, Number(reading.endsWith("?"))),
    data,
    rect,
  );
  if (status === 0) return { patch: undefined };
  const [x, y, w, h] = rect;
  if (status === 1 && w && h && w * h <= capacity)
    return {
      patch: {
        bounds: { x, y, w, h },
        data: data.slice(0, w * h),
        pixels: new Uint8Array(3).fill(255),
      },
    };
}

/** Sound boxes can extend off the page and retain fractional detector
 * coordinates. Keep them separate from the integer raster layout. */
export function tryDetachedReading(
  bitmap: Buffer,
  stride: number,
  {
    bounds,
    word,
    text,
    owner,
    reserve,
    em,
  }: {
    bounds: PixelRect;
    word: PixelRect;
    text: Mask;
    owner?: Mask;
    reserve: PixelRect[];
    em: number;
  },
  comma: boolean,
) {
  const n = bounds.w * bounds.h;
  if (n > 260_000 || reserve.length > 128) return;
  const stage = owner
    ? paperRepair("detachedReading", bounds, word, text.bounds, owner.bounds)
    : paperRepair("detachedReading", bounds, word, text.bounds);
  if (!stage) return;
  const data = new Uint8Array(n);
  const status = stage.apply(
    stride,
    bitmap,
    text.data,
    owner?.data ?? unbounded,
    stage.layout,
    Float64Array.of(
      em,
      Number(comma),
      ...reserve.flatMap(({ x, y, w, h }) => [x, y, w, h]),
    ),
    data,
  );
  if (status === 0) return { patch: undefined };
  if (status === 1)
    return {
      patch: { bounds, data, pixels: new Uint8Array(3).fill(owner ? 255 : 0) },
    };
}

/** The measured gradient is already valid. Only replace it if the sparse
 * margins predict the original dots throughout the source word. */
export function tryDottedReading(
  bitmap: Buffer,
  stride: number,
  patch: Mask & { pixels: Uint8Array },
  word: PixelRect,
  {
    owner,
    balloon,
    text,
    box,
  }: {
    owner: Mask;
    balloon: Mask;
    text: Mask;
    box: readonly number[];
  },
  radius: number,
) {
  const { bounds } = patch;
  const n = bounds.w * bounds.h;
  const stage = paperRepair(
    "dottedReading",
    bounds,
    word,
    owner.bounds,
    balloon.bounds,
    text.bounds,
  );
  if (!stage || n > 65536 || box.length !== 4) return;
  const data = new Uint8Array(n);
  const pixels = new Uint8Array(3 * n);
  const status = stage.apply(
    stride,
    bitmap,
    patch.data,
    owner.data,
    balloon.data,
    text.data,
    stage.layout,
    Float64Array.of(...box, radius, ...screenWeights),
    data,
    pixels,
  );
  if (status === 0) return patch;
  if (status === 1) return { bounds, data, pixels };
}

export function tryDetectedLettering(
  bitmap: Buffer,
  stride: number,
  instance: Mask,
  box: PixelRect,
  source: PixelRect,
  method:
    | "displayReading"
    | "columnReading"
    | "panelCrossing"
    | "pairedStops" = "displayReading",
) {
  const stage = paperRepair(method, box, source, instance.bounds);
  const limit =
    method === "displayReading" || method === "columnReading"
      ? 1_500_000
      : 65_536;
  if (!stage || box.w * box.h > limit) return;
  const data = new Uint8Array(box.w * box.h);
  const status = stage.apply(stride, bitmap, instance.data, stage.layout, data);
  if (status === 0) return { mask: undefined };
  if (status === 1) return { mask: { bounds: box, data } };
}

export function hasOwnedReading(stride: number, instance: Mask, owner: Mask) {
  const stage = paperRepair("balloonOwned", instance.bounds, owner.bounds);
  return stage?.apply(stride, instance.data, owner.data, stage.layout) === 1;
}

/** Keep the projected ink, tone and provisional outlines in one call.
 * Only the final selected keyline crosses back into the plan. */
export function tryGlowReading(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  instance: Mask,
  owner?: Mask,
) {
  const stage = owner
    ? paperRepair("glowReading", bounds, instance.bounds, owner.bounds)
    : paperRepair("glowReading", bounds, instance.bounds);
  if (!stage || bounds.w * bounds.h > 1_500_000) return;
  const data = new Uint8Array(bounds.w * bounds.h);
  const status = stage.apply(
    stride,
    bitmap,
    instance.data,
    owner?.data ?? unbounded,
    stage.layout,
    data,
  );
  if (status === 0) return { mask: undefined };
  if (status === 1) return { mask: { bounds, data } };
}

/** Measure and clip a single colour while the source pixel is in hand.
 * Textured stock can retry. A split glyph on flat stock must not retry. */
export function tryFlatReading(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  word: PixelRect,
  owner?: Mask,
) {
  const n = bounds.w * bounds.h;
  if (n > 260_000 || n < 1024 || Math.min(word.w, word.h) < 12) return;
  const stage = owner
    ? paperRepair("flatReading", bounds, word, owner.bounds)
    : paperRepair("flatReading", bounds, word);
  if (!stage) return;
  const data = new Uint8Array(n);
  const pixels = new Uint8Array(3);
  const status = stage.apply(
    stride,
    bitmap,
    owner?.data ?? unbounded,
    stage.layout,
    data,
    pixels,
  );
  if (status === 0) return { final: false, patch: undefined };
  if (status === 1) return { final: true, patch: { bounds, data, pixels } };
  if (status === 2) return { final: true, patch: undefined };
}

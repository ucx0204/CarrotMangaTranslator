import type { PixelRect } from "../../shared/region";
import { isRasterRect, nativeBitmapView } from "./nativeRaster";
import { acquireRaster } from "./nativeRasterBinding";
import { isBytePlane, isRasterSize } from "./nativeWindows";

type Art = {
  width: number;
  height: number;
  original: Buffer;
  stencil: Uint8Array;
};
const kind = { illustrated: 0, reviewed: 1, display: 2 } as const;

export function tryPrintClass(
  { width, height, original, stencil }: Art,
  mode: keyof typeof kind,
) {
  if (
    !isRasterSize(width, height) ||
    width * height !== stencil.length ||
    stencil.length < 16384
  )
    return;
  const status = acquireRaster()?.artworkKind?.(
    width,
    original,
    stencil,
    Uint32Array.of(width, kind[mode]),
  );
  if (status === 0 || status === 1) return status === 1;
}

export function tryIllustratedWindow(
  bitmap: Buffer,
  stride: number,
  box: PixelRect,
  core: Uint8Array,
  reviewed: boolean,
) {
  const page = nativeBitmapView(bitmap, stride, box);
  if (!page || !isBytePlane(core, box)) return;
  const mode = reviewed ? kind.reviewed : kind.illustrated;
  const status = acquireRaster()?.artworkKind?.(
    box.w,
    page,
    core,
    Uint32Array.of(stride, mode),
  );
  if (status === 0 || status === 1) return status === 1;
}

export function tryDisplayWash(
  bitmap: Buffer,
  stride: number,
  box: PixelRect,
  core: Uint8Array,
  selected: PixelRect,
  radius: number,
) {
  const page = nativeBitmapView(bitmap, stride, box);
  if (!page || !isBytePlane(core, box) || !isRasterSize(selected.w, selected.h))
    return;
  const measure = acquireRaster()?.displayWash;
  if (!measure) return;
  const data = new Uint8Array(core.length);
  const config = Uint32Array.of(stride, selected.w, selected.h, radius);
  const status = measure(box.w, page, core, config, data);
  if (status === 0) return null;
  if (status === 1) return { bounds: box, data };
}
export function tryInkWeights(
  source: Buffer,
  stencil: Uint8Array,
  width: number,
  height: number,
) {
  if (
    !isRasterSize(width, height) ||
    stencil.length !== width * height ||
    stencil.length > 8 * 1024 * 1024
  )
    return;
  const measure = acquireRaster()?.artworkWeights;
  if (!measure) return;
  const weights = new Float32Array(stencil.length);
  const status = measure(width, source, stencil, weights);
  if (status === 0) return null;
  if (status === 1) return weights;
}
export function tryArtworkBlend(
  result: Buffer,
  prediction: Buffer,
  stencil: Uint8Array,
  width: number,
  height: number,
  weights?: Float32Array,
) {
  if (!isRasterSize(width, height) || stencil.length !== width * height) return;
  const lib = acquireRaster();
  if (!lib) return;
  if (weights)
    return lib.artworkBlend?.(width, prediction, weights, result) === 1
      ? weights
      : undefined;
  const alpha = new Float32Array(stencil.length);
  if (lib.artworkFeather?.(width, prediction, stencil, alpha, result) === 1)
    return alpha;
}

type Mark = { bounds: PixelRect; data: Uint8Array };

export function tryCoverInk(
  mode: "coverContours" | "editionInk",
  bitmap: Buffer,
  stride: number,
  { bounds, data }: Mark,
) {
  const page = nativeBitmapView(bitmap, stride, bounds);
  if (!page || !isBytePlane(data, bounds)) return;
  const status = acquireRaster()?.[mode]?.(
    bounds.w,
    page,
    data,
    Uint32Array.of(stride),
  );
  if (status === 0 || status === 1) return status === 1;
}
export function tryCoverMask(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  ink: Uint8Array,
  radius?: number,
) {
  const page = nativeBitmapView(bitmap, stride, bounds);
  if (!page || !isBytePlane(ink, bounds)) return;
  const lib = acquireRaster();
  if (!lib) return;
  const data = new Uint8Array(ink.length);
  const status =
    radius === undefined
      ? lib.magazineLine?.(bounds.w, page, ink, Uint32Array.of(stride), data)
      : lib.coverPlate?.(
          bounds.w,
          page,
          ink,
          Uint32Array.of(stride, radius),
          data,
        );
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}
export function tryPlateEnvelope(
  width: number,
  core: Uint8Array,
  radius: number,
) {
  const measure = acquireRaster()?.plateEnvelope;
  if (!measure) return;
  const out = new Uint8Array(core.length);
  if (measure(width, core, Float64Array.of(radius), out) === 1) return out;
}

export function tryBrushComposite(
  width: number,
  matte: Uint8Array,
  trim: Float32Array,
) {
  const measure = acquireRaster()?.brushComposite;
  if (!measure) return;
  const out = new Uint8Array(matte.length);
  if (measure(width, matte, trim, out) === 1) return out;
}

export function tryTitleRows(
  width: number,
  ink: Uint8Array,
  reach: Float32Array,
) {
  const measure = acquireRaster()?.titleRows;
  if (!measure) return;
  const out = new Uint8Array(ink.length);
  if (measure(width, ink, reach, out) === 1) return out;
}

type FluxEdit = {
  bitmap: Buffer;
  generated: Buffer;
  width: number;
  height: number;
  crop: PixelRect;
  write: PixelRect;
  selection: PixelRect;
  feather: number;
  constraint?: Uint8Array;
};
export function tryFluxProtection({
  bitmap,
  generated,
  width,
  height,
  crop: c,
  write,
  selection,
  feather,
  constraint,
}: FluxEdit) {
  const page = nativeBitmapView(bitmap, width, c);
  if (!page || (constraint && constraint.length !== width * height))
    return false;
  const view = constraint?.subarray(
    c.y * width + c.x,
    (c.y + c.h - 1) * width + c.x + c.w,
  );
  const local = (box: PixelRect) => [box.x - c.x, box.y - c.y, box.w, box.h];
  const args = Uint32Array.of(
    c.w,
    c.h,
    feather,
    Number(!!constraint),
    ...local(selection),
    ...local(write),
  );
  return (
    acquireRaster()?.fluxProtect?.(
      width,
      page,
      view ?? page,
      args,
      generated,
    ) !== undefined
  );
}

type Band = {
  n: number;
  b: number;
  r: number;
  squares: number;
  low: number[];
  high: number[];
};
const bandWords = 10;
export function tryInkBands(source: Buffer) {
  const measure = acquireRaster()?.inkBands;
  if (!measure || source.length < 4096) return;
  const table = new Float64Array(16 * bandWords);
  const status = measure(source.length / 4, source, table);
  if (status === 0) return null;
  if (status === 1) return "grey" as const;
  if (status !== 2) return;
  return Array.from({ length: 16 }, (_, i) => {
    const j = i * bandWords;
    return {
      n: table[j],
      b: table[j + 1],
      r: table[j + 2],
      squares: table[j + 3],
      low: Array.from(table.subarray(j + 4, j + 7)),
      high: Array.from(table.subarray(j + 7, j + 10)),
    };
  });
}

function packBands(palette: "grey" | Band[]) {
  if (palette === "grey") return Float64Array.of(0);
  if (palette.length !== 16) return;
  const table = new Float64Array(16 * bandWords);
  for (const [i, { n, b, r, squares, low, high }] of palette.entries()) {
    if (low.length !== 3 || high.length !== 3) return;
    table.set([n, b, r, squares, ...low, ...high], i * bandWords);
  }
  return table;
}
export function tryInkCast(
  original: Buffer,
  pixels: Buffer,
  palette: "grey" | Band[],
) {
  const constrain = acquireRaster()?.inkCast;
  if (!constrain || original.length < 4096 || original.length !== pixels.length)
    return;
  const table = packBands(palette);
  if (!table) return;
  const status = constrain(original.length / 4, original, table, pixels);
  if (status === 0 || status === 1) return status === 1;
}

function changeViews(
  before: Buffer,
  after: Buffer,
  stride: number,
  localCandidate: boolean,
  alpha: boolean,
  bounds?: PixelRect,
) {
  if (!bounds)
    return { a: before, b: after, args: Uint32Array.of(stride, Number(alpha)) };
  return {
    a: nativeBitmapView(before, stride, bounds),
    b: localCandidate ? after : nativeBitmapView(after, stride, bounds),
    args: localCandidate
      ? Uint32Array.of(bounds.w, Number(alpha), 1)
      : Uint32Array.of(bounds.w, Number(alpha)),
  };
}

export function tryMaskedChange(
  before: Buffer,
  after: Buffer,
  mask: Uint8Array,
  includeAlpha: boolean,
  stride = mask.length,
  bounds?: PixelRect,
  localCandidate = false,
) {
  const measure = acquireRaster()?.maskedChange;
  if (!measure || mask.length < 1024 || (bounds && !isBytePlane(mask, bounds)))
    return;
  const { a, b, args } = changeViews(
    before,
    after,
    stride,
    localCandidate,
    includeAlpha,
    bounds,
  );
  if (!a || !b) return;
  const stats = new Float64Array(3);
  if (measure(stride, a, b, mask, args, stats) !== 1) return;
  return stats;
}

export function tryOutlineGuard(
  source: Buffer,
  width: number,
  page: PixelRect,
  generated: Buffer,
  cropWidth: number,
  local: PixelRect,
  owned: Uint8Array,
) {
  const guard = acquireRaster()?.outlineGuard;
  if (!guard || !isBytePlane(owned, page) || owned.length > 4 * 1024 * 1024)
    return;
  const before = nativeBitmapView(source, width, page, 324);
  const after = nativeBitmapView(generated, cropWidth, local, 324);
  if (!before || !after) return;
  const patch = Buffer.allocUnsafe(4 * owned.length);
  const status = guard(
    width,
    before,
    after,
    owned,
    Uint32Array.of(page.w, cropWidth),
    patch,
  );
  if (status === 0) return generated;
  if (status !== 1) return;
  const result = Buffer.from(generated);
  for (let y = 0; y < local.h; y++) {
    const index = 4 * ((local.y + y) * cropWidth + local.x);
    patch.copy(result, index, 4 * y * local.w, 4 * (y + 1) * local.w);
  }
  return result;
}

function rects(lines: PixelRect[]) {
  const out = new Uint32Array(lines.length * 4);
  for (const [i, b] of lines.entries()) out.set([b.x, b.y, b.w, b.h], i * 4);
  return out;
}

export function tryJacketSurvivors(
  width: number,
  original: PixelRect[],
  edited: PixelRect[],
  stencil: Uint8Array,
  residual: Uint8Array,
) {
  const inspect = acquireRaster()?.jacketSurvivors;
  if (!inspect || !original.every(isRasterRect) || !edited.every(isRasterRect))
    return false;
  return (
    inspect(width, rects(original), rects(edited), stencil, residual) === 1
  );
}

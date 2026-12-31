import type {
  RetouchCoverage,
  SampledRetouchSettings,
} from "../../shared/sampledRetouch";
import type {
  InpaintingMaskStroke,
  InpaintingRetouchGeometry,
  InpaintingRetouchShapeGeometry,
} from "../../shared/inpaintingTypes";
import { acquireRaster } from "./nativeRasterBinding";
import { isRasterSize } from "./nativeWindows";

type Color = { r: number; g: number; b: number };

// One call per edit, irrespective of the number of brush stamps. Points
// already have the editor's clipping and per-stroke length limits.
function paths(
  strokes: readonly InpaintingMaskStroke[],
  shapes: readonly InpaintingRetouchShapeGeometry[],
) {
  const size = strokes.reduce(
    (n, s) => n + 3 + 2 * s.points.length,
    5 * shapes.length,
  );
  if (!size || size > 2_000_000) return;
  const words = new Float64Array(size);
  let i = 0;
  for (const stroke of strokes) {
    words[i++] = 0;
    words[i++] = stroke.radiusPx;
    words[i++] = stroke.points.length;
    for (const point of stroke.points) {
      words[i++] = point.x;
      words[i++] = point.y;
    }
  }
  for (const shape of shapes) {
    words[i++] = shape.kind === "ellipse" ? 2 : 1;
    words[i++] = shape.start.x;
    words[i++] = shape.start.y;
    words[i++] = shape.end.x;
    words[i++] = shape.end.y;
  }
  return words;
}

export function tryDrawMask(
  strokes: InpaintingMaskStroke[],
  shapes: InpaintingRetouchShapeGeometry[],
  width: number,
  mask: Uint8Array,
) {
  if (mask.length < 1024 || !isRasterSize(width, mask.length / width))
    return false;
  const rasterize = acquireRaster()?.drawMask;
  if (!rasterize) return false;
  const commands = paths(strokes, shapes);
  return !!commands && rasterize(width, commands, mask) === 1;
}

const unusedSource = new Uint8Array(1);
const restore = new Uint8Array(1);

export function tryRetouch(
  bitmap: Buffer,
  original: Buffer,
  width: number,
  height: number,
  geometry: InpaintingRetouchGeometry,
  color: Color | null,
) {
  if (
    !isRasterSize(width, height) ||
    width * height < 1024 ||
    width * height * 4 !== bitmap.length
  )
    return false;
  const apply = acquireRaster()?.retouch;
  if (!apply) return false;
  const words =
    geometry.kind === "stroke" ? paths([geometry], []) : paths([], [geometry]);
  if (!words) return false;
  const paint = color ? Uint8Array.of(color.b, color.g, color.r) : restore;
  return (
    apply(width, words, paint, color ? unusedSource : original, bitmap) === 1
  );
}

type PagePair = { destination: Uint8Array; source: Uint8Array; width: number };
type Sparse = { positions: Int32Array; pixels: Uint8Array };
export function trySampleTiles(
  page: PagePair,
  coverage: RetouchCoverage,
  settings: SampledRetouchSettings,
  heal: boolean,
  positions: Int32Array,
  amounts: Float32Array,
) {
  if (!coverage.pixels) return 0;
  const select = acquireRaster()?.sampleTile;
  if (!select) return;
  let n = 0;
  const { offset, opacity } = settings;
  for (const tile of coverage.tiles) {
    const config = Float64Array.of(
      tile.x,
      tile.y,
      offset.x,
      offset.y,
      opacity,
      Number(heal),
    );
    const count = select(
      page.width,
      page.destination,
      page.source,
      tile.coverage,
      config,
      positions.subarray(n),
      amounts.subarray(n),
    );
    if (count === undefined || count > positions.length - n) return;
    n += count;
  }
  return n;
}

const noCorrection = new Float32Array(1);

export function tryBlendSample(
  page: PagePair,
  positions: Int32Array,
  amounts: Float32Array,
  pixels: Uint8Array,
  shift: number,
  channel: number,
  correction: Float32Array | null,
) {
  if (
    !positions.length ||
    !Number.isSafeInteger(shift) ||
    Math.abs(shift) > 0x7fffffff
  )
    return false;
  const mix = acquireRaster()?.sampleBlend;
  if (!mix) return false;
  return (
    mix(
      page.width,
      page.destination,
      page.source,
      positions,
      amounts.subarray(0, positions.length),
      correction ?? noCorrection,
      Int32Array.of(shift, channel),
      pixels,
    ) === 1
  );
}

export function trySampleChanged(
  image: Uint8Array,
  { positions, pixels }: Sparse,
) {
  if (positions.length < 64) return;
  const compare = acquireRaster()?.sampleChanged;
  if (!compare) return;
  const flag = new Uint8Array(1);
  if (compare(positions.length, positions, pixels, image, flag) === 1)
    return flag[0] === 1;
}

export function tryApplySample(
  image: Uint8Array,
  { positions, pixels }: Sparse,
) {
  return (
    positions.length >= 64 &&
    acquireRaster()?.sampleApply?.(
      positions.length,
      positions,
      pixels,
      image,
    ) === 1
  );
}

const allPixels = Int32Array.of(-1);
export function trySampleDifference(
  original: Uint8Array,
  image: Uint8Array,
  mask: Uint8Array,
  positions: Int32Array | undefined,
  changed: number,
) {
  if ((positions?.length ?? mask.length) < 64) return false;
  return (
    acquireRaster()?.sampleDifference?.(
      changed,
      original,
      image,
      positions ?? allPixels,
      mask,
    ) === 1
  );
}

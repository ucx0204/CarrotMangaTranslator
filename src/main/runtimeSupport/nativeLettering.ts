import {
  acquireRaster,
  disableRaster,
  isPrivateView,
  separate,
} from "./nativeRasterBinding";
import { isRasterSize } from "./nativeWindows";
import type { letterArtStages } from "./nativeLetterArtStages";
import type { inkShapeStages } from "./nativeInkShapeStages";
import type { inkRenderStages } from "./nativeInkRenderStages";

function plane(mask: Uint8Array, width: number, height: number) {
  return (
    mask instanceof Uint8Array &&
    isPrivateView(mask) &&
    isRasterSize(width, height) &&
    mask.length === width * height &&
    mask.length >= 1024
  );
}

export function tryFollowInk(
  guide: Uint8Array,
  ink: Uint8Array,
  width: number,
  stroke: number,
) {
  const height = ink.length / width;
  if (
    !plane(ink, width, height) ||
    !plane(guide, width, height) ||
    !Number.isFinite(stroke) ||
    ink.length > 4_000_000
  )
    return;
  const warp = acquireRaster()?.followInk;
  if (!warp) return;
  const out = new Uint8Array(ink.length);
  try {
    if (warp(guide, ink, out, ink.length, width, stroke) === 1) return out;
  } catch (error) {
    disableRaster(error);
  }
}

export function tryAlignInk(
  guide: Uint8Array,
  layer: Uint8Array,
  width: number,
  height: number,
  contrast: number,
) {
  if (
    !isRasterSize(width, height) ||
    !plane(layer, width * 4, height) ||
    guide.length !== layer.length ||
    !separate(guide, layer) ||
    !Number.isFinite(contrast) ||
    contrast <= 0 ||
    layer.length > 16_000_000
  )
    return false;
  const align = acquireRaster()?.alignInk;
  if (!align) return false;
  try {
    const status = align(guide, layer, layer.length, width, contrast);
    // A deliberate veto is a successful decision. Do not edit twice.
    return status === 1 || status === 0;
  } catch (error) {
    return disableRaster(error);
  }
}

export function tryGrowAlpha(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
) {
  if (
    !plane(mask, width, height) ||
    !Number.isSafeInteger(radius) ||
    radius < 0 ||
    radius > 65535
  )
    return;
  const expand = acquireRaster()?.growAlpha;
  if (!expand) return;
  const out = new Uint8Array(mask.length);
  try {
    if (expand(mask, out, mask.length, width, radius) === 1) return out;
  } catch (error) {
    disableRaster(error);
  }
}

export type Image = { width: number; height: number; data: Uint8Array };
type Color = [number, number, number];
type Matte = {
  paper: Color;
  noise: number;
  threshold: number;
  distances: Uint8Array;
};

export function isRgba({ width, height, data }: Image) {
  return plane(data, width * 4, height) && width * height <= 16_777_216;
}

export function tryLetterBorder(image: Image) {
  if (!isRgba(image)) return;
  const out = new Uint8Array(4);
  if (acquireRaster()?.letterBorder?.(image.width, image.data, out) === 1)
    return { paper: [out[0], out[1], out[2]] as Color, noise: out[3] };
}
export function tryLetterAlpha(image: Image) {
  if (!isRgba(image)) return;
  const read = acquireRaster()?.letterAlpha;
  if (!read) return;
  const out = new Uint8Array(image.width * image.height);
  if (read(image.width, image.data, out) === 1) return out;
}
export function tryLetterBounds(
  mask: Uint8Array,
  w: number,
  h: number,
  threshold: number,
) {
  if (!plane(mask, w, h)) return;
  const out = new Uint32Array(4);
  const status = acquireRaster()?.letterBounds?.(
    w,
    mask,
    Float64Array.of(threshold),
    out,
  );
  if (status === 0) return null;
  if (status === 1) return { x: out[0], y: out[1], w: out[2], h: out[3] };
}
export function tryLetterMatte(image: Image) {
  if (!isRgba(image)) return;
  const measure = acquireRaster()?.letterMatte;
  if (!measure) return;
  const levels = new Uint8Array(5),
    distances = new Uint8Array(image.width * image.height);
  if (measure(image.width, image.data, distances, levels) !== 1) return;
  const [r, g, b, noise, threshold] = levels;
  const green = g - Math.max(r, b);
  return {
    paper: [r, g, b] as Color,
    noise,
    threshold,
    distances,
    green,
    chroma: green > 96,
    floor: Math.max(7, Math.min(28, noise + 3)),
  };
}
export function trySeparateLetters(
  image: Image,
  matte: Matte,
  invert: boolean,
  dst: Uint8Array,
) {
  if (!isRgba(image)) return;
  const config = Uint8Array.of(
    ...matte.paper,
    matte.noise,
    matte.threshold,
    Number(invert),
  );
  const status = acquireRaster()?.separateLetters?.(
    image.width,
    image.data,
    matte.distances,
    config,
    dst,
  );
  if (status === 1) return null;
  if (status === 2) return "edge" as const;
  if (status === 3) return "coverage" as const;
}

// Keep the host's trigonometric samples for exact angle and extent parity.
let angles: Float64Array | undefined;
function baselineAngles() {
  return (angles ??= Float64Array.from(
    Array.from({ length: 81 }, (_, i) => {
      const rad = ((i - 40) * Math.PI) / 180;
      return [Math.cos(rad), Math.sin(rad)];
    }).flat(),
  ));
}
export function tryLetterStyle(image: Image) {
  if (!isRgba(image)) return;
  const measure = acquireRaster()?.letterStyle;
  if (!measure) return;
  const v = new Float64Array(22);
  if (measure(image.width, image.data, baselineAngles(), v) !== 1) return;
  const color = (i: number): Color => [v[i], v[i + 1], v[i + 2]];
  const body = color(15),
    rim = v[18] < 0 ? null : color(18);
  const stats = {
    clear: !!v[5],
    area: { x: v[8], y: v[9], w: v[10], h: v[11] },
    theta: v[12],
    bw: v[13],
    bh: v[14],
    paper: color(0),
    noise: v[3],
    ink: rim ? [body, rim] : [body],
    coverage: v[4],
    invert: !!v[6],
    chroma: !!v[7],
  };
  return { stats, body, rim, stroke: v[21] };
}

function sameCanvas(a: Image, b: Image) {
  return isRgba(a) && isRgba(b) && a.width === b.width && a.height === b.height;
}

/** Check the geometry of the lettering source and any matching layer
 * before allocating scratch space or submitting their RGBA views. */
export function letterArtStage<
  K extends
    | keyof typeof letterArtStages
    | keyof typeof inkShapeStages
    | keyof typeof inkRenderStages,
>(key: K, source?: Image, layer?: Image) {
  if (source && !(layer ? sameCanvas(source, layer) : isRgba(source))) return;
  return acquireRaster()?.[key];
}
export function tryLetterCoverage(
  guide: Image,
  layer: Image,
  chroma: boolean,
  mode: "text" | "marks" | "sound",
) {
  if (!sameCanvas(guide, layer)) return;
  const config = Uint8Array.of(
    Number(chroma),
    { text: 0, marks: 1, sound: 2 }[mode],
  );
  const status = acquireRaster()?.letterCoverage?.(
    guide.width,
    guide.data,
    layer.data,
    config,
  );
  if (status === 1 || status === 0) return !!status;
}
export function tryLetterHoles(image: Image) {
  if (!isRgba(image)) return;
  const out = new Float64Array(2);
  if (acquireRaster()?.letterHoles?.(image.width, image.data, out) === 1)
    return { count: out[0], ratio: out[1] };
}
export function trySoundLabels(
  mask: Uint8Array,
  width: number,
  inside: boolean,
  min: number,
) {
  if (
    !plane(mask, width, mask.length / width) ||
    !Number.isFinite(min) ||
    min > 0xffffffff ||
    mask.length > 16_777_216
  )
    return;
  const label = acquireRaster()?.soundLabels;
  if (!label) return;
  const ids = new Uint32Array(mask.length);
  const size = Math.max(1, Math.ceil(min));
  const areas = new Uint32Array(
    Math.min(65536, 1 + Math.floor(mask.length / size)),
  );
  const count = label(
    width,
    mask,
    Uint32Array.of(Number(inside), size),
    ids,
    areas,
  );
  if (count !== undefined && count < areas.length)
    return { ids, areas: Array.from(areas.subarray(0, count + 1)) };
}

export function tryJoinedLetters(
  guide: Image,
  layer: Image,
  expected: number,
  space: number,
) {
  if (
    !sameCanvas(guide, layer) ||
    !Number.isInteger(expected) ||
    space > 0xffffffff
  )
    return;
  const status = acquireRaster()?.joinedLetters?.(
    guide.width,
    guide.data,
    layer.data,
    Uint32Array.of(expected, space),
  );
  if (status === 0 || status === 1) return !!status;
}
export function tryPrintDetail(guide: Image, model: Image) {
  if (!sameCanvas(guide, model)) return;
  const status = acquireRaster()?.printDetail?.(
    guide.width,
    guide.data,
    model.data,
  );
  if (status === 0 || status === 1) return !!status;
}
export function trySoundOrientation(guide: Image, model: Image) {
  if (!sameCanvas(guide, model)) return;
  const mode = acquireRaster()?.soundOrientation?.(
    guide.width,
    guide.data,
    model.data,
  );
  if (mode !== undefined && mode <= 3) return mode;
}
export function trySoundReflect(model: Image, mode: number, out: Image) {
  if (!sameCanvas(model, out)) return false;
  return (
    acquireRaster()?.soundReflect?.(
      model.width,
      model.data,
      Uint8Array.of(mode),
      out.data,
    ) === 1
  );
}

function readEdgeRows(header: Float64Array, rows: Float64Array, count: number) {
  const [x, y, w, h, r, g, b, noise, interior, resampled] = header;
  const samples = Array.from({ length: count }, (_, i) => {
    const j = i * 9;
    return {
      x: rows[j],
      y: rows[j + 1],
      width: rows[j + 2],
      step: rows[j + 3],
      color: rows[j + 4],
      flank: rows[j + 5],
      opposite: rows[j + 6],
      hue: rows[j + 7],
      weight: rows[j + 8],
    };
  });
  return {
    frame: { x, y, w, h },
    samples,
    paper: [r, g, b] as Color,
    noise,
    interior: !!interior,
    resampled: !!resampled,
  };
}

export function tryLetterEdges(
  image: Image,
  vertical: boolean | undefined,
  subtitle: boolean,
  cleared: boolean,
) {
  if (!isRgba(image)) return;
  const measure = acquireRaster()?.letterEdges;
  if (!measure) return;
  const axis = vertical === undefined ? 0 : vertical ? 1 : 2;
  const options = Uint8Array.of(axis, Number(subtitle), Number(cleared));
  const header = new Float64Array(10);
  let size = Math.min(
    2048,
    Math.max(128, Math.ceil((image.width * image.height) / 256)),
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    const rows = new Float64Array(size * 9);
    const count = measure(image.width, image.data, options, header, rows);
    if (count === undefined || count > 12000) return;
    if (!count) return null;
    if (count <= size) return readEdgeRows(header, rows, count);
    size = count;
  }
}

import { letterArtStage, type Image } from "./nativeLettering";
type RGB = [number, number, number];
type Window = { x: number; y: number; w: number; h: number };

/** Retain the paired stroke's exact source tones without a separate array of
 * palette observations. The original scan rejects more than 12,000 samples. */
function readTitlePoints(src: Image, vertical: boolean, cleared: boolean) {
  const scan = letterArtStage("titlePoints", src);
  if (!scan) return;
  const { width: stride, data } = src;
  const limit = Math.min(12000, stride * src.height);
  const config = Uint8Array.of(vertical ? 1 : 2, 0, Number(cleared));
  const samples = new Uint32Array(limit * 2);
  const weights = new Float64Array(limit);
  const count = scan(stride, data, config, samples, weights);
  if (count === undefined || count > limit) return;
  function rgb(i: number): RGB {
    return [data[4 * i], data[4 * i + 1], data[4 * i + 2]];
  }
  function ray(j: number) {
    const i = samples[j * 2];
    const shape = samples[j * 2 + 1];
    const width = shape >>> 8;
    const step = shape & 128 ? stride : 1;
    const start = i - (width >>> 1) * step;
    return {
      x: i % stride,
      y: Math.floor(i / stride),
      width,
      weight: weights[j],
      hue: (shape & 127) - 3,
      rgb: rgb(i),
      ...(cleared && {
        flank: rgb(start - 2 * step),
        opposite: rgb(start + (width + 2) * step),
      }),
    };
  }
  const values = weights.subarray(0, count);
  function rays(labels?: Uint8Array, group = 0) {
    const rows = [];
    for (let j = 0; j < values.length; j++)
      if (!labels || labels[j] & group) rows.push(ray(j));
    return rows;
  }
  return { rays, weights: values, samples: samples.subarray(0, 2 * count) };
}

export function tryTitlePoints(
  src: Image,
  vertical: boolean,
  cleared: boolean,
) {
  return readTitlePoints(src, vertical, cleared)?.rays();
}

/** The group bits match ink_shape::titles. Choose one set of reverse
 * strokes and one optional fallback without expanding the other rays.
 * Vertical stacks can skip the selection stage entirely. */
export function tryTitleSurvey(
  src: Image,
  clean: Image | undefined,
  vertical: boolean,
) {
  const points = readTitlePoints(src, vertical, !!clean);
  if (!points) return;
  const select = () => {
    if (!clean || !points.weights.length) return;
    const vote = letterArtStage("titleSurvey", src, clean);
    if (!vote) return;
    const flags = new Uint8Array(points.weights.length);
    const chosen = vote(
      src.width,
      src.data,
      clean.data,
      Uint8Array.of(Number(vertical)),
      points.samples,
      points.weights,
      flags,
    );
    if (chosen === undefined || chosen > 63) return;
    const selected = (bits: number) =>
      chosen & bits ? points.rays(flags, chosen & bits) : undefined;
    return {
      reverse: () => selected(2 | 4 | 8),
      white: !!(chosen & (4 | 8)),
      regular: () => selected(1),
      extra: () => selected(16 | 32),
      thin: !!(chosen & 32),
    };
  };
  return { all: points.rays, select, ...columnMeasurements(src, points) };
}

function columnMeasurements(
  src: Image,
  points: NonNullable<ReturnType<typeof readTitlePoints>>,
) {
  const band = (left: number, end: number) => {
    if (!points.weights.length) return;
    const measure = letterArtStage("titleBand", src);
    if (!measure) return;
    const range = Float64Array.of(left, end),
      out = new Float64Array(2);
    if (
      measure(
        src.width,
        src.data,
        points.samples,
        points.weights,
        range,
        out,
      ) === 1
    )
      return { center: out[0], bottom: out[1] };
  };
  const tones = (windows: Window[], reverse: boolean) => {
    const n = windows.length;
    if (!points.weights.length || !n || n > 128) return;
    const measure = letterArtStage("titleTones", src);
    if (!measure) return;
    const boxes = new Float64Array(4 * n),
      out = new Float64Array(5 * n);
    for (let j = 0; j < n; j++) {
      const { x, y, w, h } = windows[j];
      boxes.set([x, y, w, h], j * 4);
    }
    if (
      measure(
        src.width,
        src.data,
        points.samples,
        points.weights,
        Uint8Array.of(Number(reverse)),
        boxes,
        out,
      ) !== n
    )
      return;
    return windows.map((_, j) => {
      const i = 5 * j;
      return {
        ink: [out[i], out[i + 1], out[i + 2]] as RGB,
        scale: out[i + 3],
        glow: out[i + 4],
      };
    });
  };
  return { band, tones };
}

/** Rarely more than a few stacks. A crowded or ambiguous page can fall
 * back without using an unbounded scratch list across the native boundary. */
export function tryTitleStacks(src: Image) {
  const scan = letterArtStage("titleStacks", src);
  if (!scan) return;
  const rows = new Uint32Array(256 * 5);
  const count = scan(src.width, src.data, rows);
  if (count === undefined || count > rows.length / 5) return;
  return Array.from({ length: count }, (_, j) => {
    const i = j * 5;
    return {
      x: rows[i] / 2,
      y: rows[i + 1],
      size: rows[i + 2],
      bottom: rows[i + 3],
      count: rows[i + 4],
    };
  });
}

// Up to four heading stripes and at most 35 non-overlapping bylines
// (each is at least 2.8% of the reference height).
export function tryTitleStripes(src: Image, clean: Image) {
  const scan = letterArtStage("titleStripes", src, clean);
  if (!scan) return;
  const out = new Uint32Array(1 + 40 * 5);
  const count = scan(src.width, src.data, clean.data, out);
  if (count === undefined || count > 40) return;
  if (!count) return null;
  const rows = Array.from({ length: count }, (_, j) => {
    const i = 1 + j * 5;
    const x = out[i],
      y = out[i + 1],
      w = out[i + 2],
      h = out[i + 3],
      tag = out[i + 4];
    return { x, y, w, h, slope: 0, capacity: w / h ** 0.87, tag };
  });
  return { lines: rows.slice(0, out[0]), foot: rows.slice(out[0]) };
}

export function tryImprintInks(
  src: Image,
  clean: Image,
  row: { y: number; h: number },
  spans: { from: number; to: number }[],
) {
  const scan = letterArtStage("imprintInks", src, clean);
  if (!scan || !spans.length || spans.length > 161) return;
  const windows = new Float64Array(2 * spans.length);
  for (let j = 0; j < spans.length; j++) {
    windows[2 * j] = spans[j].from;
    windows[2 * j + 1] = spans[j].to;
  }
  const out = new Float64Array(6 * spans.length);
  if (
    scan(
      src.width,
      src.data,
      clean.data,
      Uint32Array.of(row.y, row.h),
      windows,
      out,
    ) !== spans.length
  )
    return;
  return spans.map((_, j) => {
    const i = 6 * j;
    if (!out[i + 3]) return;
    return {
      pen: [out[i], out[i + 1], out[i + 2]] as RGB,
      accent: out[i + 3],
      open: out[i + 4],
      wide: out[i + 5],
    };
  });
}

import { rasterStage } from "./nativeRaster";
import { isRasterSize } from "./nativeWindows";
export function screenPoints(
  width: number,
  levels: ArrayLike<number>,
  bank: Uint8Array,
  points: number[],
  max = 65535,
) {
  if (
    !isRasterSize(width, bank.length / width) ||
    levels.length !== bank.length ||
    points.length < 100 ||
    points.length > max
  )
    return;
  const indices = new Uint32Array(points.length);
  for (let i = 0; i < indices.length; i++) {
    indices[i] = points[i];
    if (indices[i] !== points[i] || indices[i] >= bank.length) return;
  }
  return indices;
}
type ScreenFit = {
  shades: Float32Array;
  center: number;
  gain: number;
  basis: { x: number; y: number }[];
};
export function tryScreenPrediction(width: number, n: number, fit: ScreenFit) {
  const predict = rasterStage("screenPredict");
  if (!predict || n > 4_000_000) return;
  const [a, b] = fit.basis;
  if (!a || !b) return;
  const out = new Uint8Array(n);
  const params = Float64Array.of(a.x, a.y, b.x, b.y, fit.center, fit.gain);
  if (predict(width, fit.shades, params, out) === 1) return out;
}

type Axis = { x: number; y: number };
export const screenWeights = Float64Array.from({ length: 9 }, (_, i) =>
  Math.exp(-1.35 * i),
);
function axes(out: Float64Array) {
  return [
    { x: out[0], y: out[1] },
    { x: out[2], y: out[3] },
  ] as const;
}

export function tryPanelAxes(w: number, gray: Uint8Array, points: number[]) {
  const scan = rasterStage("panelAxes");
  if (!scan) return;
  const input = screenPoints(w, gray, gray, points);
  if (!input) return;
  const result = new Float64Array(4);
  const found = scan(w, gray, input, result);
  if (found === 0) return null;
  if (found === 1) return axes(result);
}

export function tryScreenFit(
  samples: { w: number; gray: Uint8Array; points: number[] },
  guess: Axis[],
  bins: number,
  interpolate: boolean,
) {
  const fit = rasterStage("screenFit");
  if (!fit || ![8, 16, 32].includes(bins) || guess.length !== 2) return;
  const { w, gray, points } = samples;
  const ids = screenPoints(w, gray, gray, points, 1_048_576);
  if (!ids) return;
  const [a, b] = guess;
  const params = Float64Array.of(
    a.x,
    a.y,
    b.x,
    b.y,
    Number(interpolate),
    ...screenWeights,
  );
  const shades = new Float32Array(bins * bins);
  const out = new Float64Array(8);
  if (fit(w, gray, ids, params, shades, out) !== 1) return;
  return {
    shades,
    basis: [...axes(out)],
    center: out[4],
    gain: out[5],
    correlation: out[6],
    error: out[7],
  };
}

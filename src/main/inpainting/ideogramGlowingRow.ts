import type { measureDisplayLayer } from "./ideogramDisplayInk";

type Layer = NonNullable<ReturnType<typeof measureDisplayLayer>>;

// A neighbouring caption may enter the selection by only one or two rows.
// Require clear paper between the tiny stroke and the coloured title.
function clippedLetter(
  { b, low }: Layer,
  r: Layer["b"],
  distance: Float32Array,
) {
  if (r.h > 2 || r.w < 5 || r.w > 0.08 * b.w) return false;
  if (r.y !== 0 && r.y + r.h !== b.h) return false;
  const edge = (r.y === 0 ? 0 : b.h - 1) * b.w;
  const inner = (r.y === 0 ? 2 : b.h - 3) * b.w;
  let white = 0;
  for (let x = r.x; x < r.x + r.w; x++) {
    if (low[inner + x] >= 215 && distance[edge + x] >= 8) white++;
  }
  return white >= 0.8 * r.w;
}

// A narrow component connected to the exposed side of the selection can
// be a cord, a fold or an outline. Broad dark fields often carry the glow.
function narrowLine(area: number, border: number, dark: number, depth: number) {
  return area >= 12 && border >= 3 && dark >= 6 && depth <= 14;
}

function preserveLines(layer: Layer, distance: Float32Array, radius: number) {
  const { grid, b, low, high } = layer;
  const ink = Uint8Array.from(distance, (d, i) =>
    Number(d > 3 && low[i] < 184 && high[i] < 224),
  );
  const depth = grid.distance(ink.map((v) => Number(!v)));
  const keep = new Uint8Array(distance.length);
  for (const { rect: r, data } of grid.components(ink, 8)) {
    const pixels = [];
    let border = 0,
      dark = 0,
      thickness = 0;
    for (let j = 0; j < data.length; j++) {
      if (!data[j]) continue;
      const x = r.x + (j % r.w),
        y = r.y + Math.floor(j / r.w);
      const i = x + y * b.w;
      if (
        Math.min(x, y, b.w - 1 - x, b.h - 1 - y) === 0 ||
        distance[i] > radius
      )
        border++;
      if (high[i] < 110) dark++;
      thickness = Math.max(thickness, depth[i]);
      pixels.push(i);
    }
    const line = narrowLine(pixels.length, border, dark, thickness);
    if (
      !line &&
      !(border >= 4 && dark >= 2 && clippedLetter(layer, r, distance))
    )
      continue;
    for (const i of pixels) keep[i] = 1;
  }
  return grid.distance(keep);
}

/** Accept a two-ink title only when separate printed shapes span the row
 * and the detected text and visible ink agree in both directions. */
export function measureGlowingRow(
  layer: Layer,
  face: Uint8Array,
  distance: Float32Array,
) {
  const { grid, b, selected } = layer;
  let total = 0,
    detected = 0,
    matched = 0;
  for (let i = 0; i < face.length; i++) {
    if (face[i]) total++;
    if (selected[i]) detected++;
    if (face[i] && selected[i]) matched++;
  }
  if (
    total < 0.26 * face.length ||
    total > 0.62 * face.length ||
    matched < 0.4 * total ||
    matched < 0.7 * detected
  )
    return;
  const components = grid.components(face, Math.ceil(0.02 * face.length));
  if (components.length < 2) return;
  const left = Math.min(...components.map((c) => c.rect.x));
  const right = Math.max(...components.map((c) => c.rect.x + c.rect.w));
  if (right - left < 0.76 * b.w) return;
  const radius = Math.min(32, Math.max(12, Math.round(0.1 * b.h)));
  const lines = preserveLines(layer, distance, radius);
  return Uint8Array.from(distance, (d, i) =>
    Number(d <= 3 || (d <= radius && lines[i] > 2)),
  );
}

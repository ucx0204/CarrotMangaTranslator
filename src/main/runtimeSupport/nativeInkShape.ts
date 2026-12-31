import { letterArtStage, type Image } from "./nativeLettering";

type RGB = [number, number, number];

/** Each accepted opening occupies at least 0.06% of the source. The
 * original dot-lattice test rejects more than 720 dots. No full-size
 * component queues or counter masks cross this boundary. */
export function tryInkSurface(src: Image, clean?: Image) {
  const background = clean === src ? undefined : clean;
  const scan = letterArtStage("inkSurface", src, background);
  if (!scan || src.width * src.height > 4_000_000) return;
  const span = src.width + src.height;
  const axes = new Float64Array(2 * span);
  const rows = new Uint32Array(1667 * 4);
  const points = new Float64Array(clean ? 720 * 4 : 1);
  const stats = new Float64Array(11);
  const status = scan(
    src.width,
    src.data,
    background?.data ?? Uint8Array.of(Number(clean === src)),
    axes,
    rows,
    points,
    stats,
  );
  if (status === undefined || status > rows.length / 4 + 1) return;
  if (!status) return null;
  return surfaceMetrics(
    axes,
    rows.subarray(0, (status - 1) * 4),
    points,
    stats,
  );
}

function surfaceMetrics(
  axes: Float64Array,
  rows: Uint32Array,
  points: Float64Array,
  stats: Float64Array,
) {
  const span = axes.length / 2;
  const [
    density,
    hollow,
    width,
    strength,
    area,
    regions,
    occupied,
    count,
    dx,
    dy,
    pen,
  ] = stats;
  if (!Number.isSafeInteger(count) || count < 0 || count * 4 > points.length)
    return;
  const openings = Array.from({ length: rows.length / 4 }, (_, j) => {
    const i = j * 4;
    return { x: rows[i], y: rows[i + 1], w: rows[i + 2], h: rows[i + 3] };
  });
  const dots = Array.from({ length: count }, (_, j) => {
    const i = j * 4;
    return {
      cx: points[i],
      cy: points[i + 1],
      area: points[i + 2],
      changed: !!points[i + 3],
    };
  });
  return {
    density,
    hollow: !!hollow,
    width,
    strength,
    area,
    regions,
    occupied,
    a: axes.subarray(0, span),
    b: axes.subarray(span),
    openings,
    dots,
    cast: dx || dy ? { dx, dy, pen } : undefined,
  };
}

/** Measure the single-channel candidates of a sound lettering sheet. An
 * earlier runtime continues to draw and evaluate ordinary RGBA layers. */
export function sheetTrials(width: number, height: number) {
  const measure = letterArtStage("glyphProfile");
  if (
    !measure ||
    !letterArtStage("glyphMask") ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    Math.min(width, height) < 5 ||
    Math.max(width, height) > 65535 ||
    width * height > 4_000_000
  )
    return;
  return (guide: Uint8Array, pen: number) => {
    const out = new Float64Array(36);
    if (measure(width, guide, Float64Array.of(pen), out) === 1) return out;
  };
}

function badgeRays() {
  const rays = new Float64Array(80);
  for (let j = 0; j < 40; j++) {
    const t = (j * Math.PI) / 20;
    rays[2 * j] = Math.cos(t);
    rays[2 * j + 1] = Math.sin(t);
  }
  return rays;
}

/** A badge title has at most five rows. Body rows carry RGB sums and a
 * population per source column, so later glyph placement can choose its
 * exact sampling window without walking component queues again. */
export function tryBadgeRows(src: Image, clean: Image) {
  const detect = letterArtStage("badgeRows", src, clean);
  if (!detect) return;
  const stride = src.width * 4;
  const columns = new Uint32Array(5 * stride);
  const strokes = new Uint8Array(src.width * src.height);
  const layout = new Float64Array(10 + 5 * 6);
  const n = detect(
    src.width,
    src.data,
    clean.data,
    badgeRays(),
    strokes,
    columns,
    layout,
  );
  if (n === undefined || n > 5) return;
  if (!n) return null;
  const [x, y, w, h, count, r, g, b, linked, rebuilt] = layout;
  const band = {
    x,
    y,
    w,
    h,
    count,
    ink: [r, g, b] as RGB,
    linked: !!linked,
  };
  const rows = Array.from({ length: n }, (_, i) => {
    const at = 10 + 6 * i;
    const key = layout[at + 5];
    return {
      x: layout[at],
      y: layout[at + 1],
      w: layout[at + 2],
      h: layout[at + 3],
      capacity: layout[at + 4],
      parts: [],
      chain: key === 2 ? band : undefined,
      columns: columns.subarray(key * stride, (key + 1) * stride),
    };
  });
  return { band, rows, rebuilt: !!rebuilt, strokes };
}

export function tryBadgeDiscs(
  layer: Image,
  cy: number,
  radius: number,
  ink: RGB,
  linked: boolean,
  centers: number[],
) {
  const paint = letterArtStage("badgeDiscs", layer);
  if (!paint || !centers.length || centers.length > 4096) return false;
  const plan = Float64Array.of(cy, radius, ...ink, Number(linked), ...centers);
  return paint(layer.width, plan, layer.data) === 1;
}

export function tryBadgeShade(
  layer: Image,
  mask: Image,
  shade: number,
  distance: number,
) {
  return (
    letterArtStage("badgeShade", layer, mask)?.(
      layer.width,
      mask.data,
      Float64Array.of(shade, distance),
      layer.data,
    ) === 1
  );
}

export function tryBadgeBrush(src: Image, strokes: Uint8Array) {
  const measure = letterArtStage("badgeBrush", src);
  if (!measure || strokes.length !== src.width * src.height) return;
  const stats = new Float64Array(2);
  const status = measure(src.width, src.data, strokes, stats);
  if (status === 0) return null;
  if (status === 1) return { width: stats[0], shade: stats[1] };
}

type BrushRay = {
  x: number;
  y: number;
  width: number;
  step: number;
  color: number;
  flank: number;
  weight: number;
};

/** Keep the original objects for downstream mark/layout selection. Only
 * send rays used by the bounded brush sampler, including custom tones. */
export function tryBrushStats<T extends BrushRay>(
  src: Image,
  samples: T[],
  outlined?: T[],
) {
  const measure = letterArtStage("brushStats", src);
  if (!measure || samples.length < 32) return;
  const stride = Math.ceil(samples.length / 1800);
  const count = Math.ceil(samples.length / stride);
  const rays = new Float64Array(count * 7);
  for (let i = 0; i < count; i++) {
    const r = samples[i * stride];
    const n = 7 * i;
    rays[n] = r.x;
    rays[n + 1] = r.y;
    rays[n + 2] = r.width;
    rays[n + 3] = r.step;
    rays[n + 4] = r.color;
    rays[n + 5] = r.flank;
    rays[n + 6] = r.weight;
  }
  const paired = new Uint8Array(count);
  const stats = new Float64Array(10);
  if (measure(src.width, src.data, rays, paired, stats) !== 1) return;
  if (outlined)
    for (let i = 0; i < count; i++)
      if (paired[i]) outlined.push(samples[i * stride]);
  return {
    hx: { angle: stats[0], concentration: stats[1] },
    vy: { angle: stats[2], concentration: stats[3] },
    width: stats[4],
    taper: stats[5],
    spread: stats[6],
    rough: stats[7],
    paired: stats[8],
    steep: stats[9],
  };
}

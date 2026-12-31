import type { PNG } from "pngjs";
import type { ColumnCell } from "./ideogramLetteringColumnInk";
import type { RGB } from "./ideogramLetteringPixels";
import {
  tryTitleStripes,
  tryImprintInks,
} from "../runtimeSupport/nativeInkColumns";
import {
  delta,
  splitTitle,
  type InkLine,
} from "./ideogramLetteringTitleEvidence";

type Label = { caption: string; name: string };
type Setter = (
  line: InkLine,
  labels: Label[],
  color: { name: RGB; caption: RGB },
  scale?: number,
) => ColumnCell[];
type Stripe = InkLine & { tag: number };
type Reading = { heading: string; values: Label[]; rows: number[] };
const white: RGB = [255, 255, 255];
const black: RGB = [8, 8, 8];

const gray = (p: Buffer, i: number) => (p[i] + 2 * p[i + 1] + p[i + 2]) * 0.25;
function pigment(p: Buffer, i: number) {
  const r = p[i],
    g = p[i + 1],
    b = p[i + 2];
  const v = gray(p, i);
  if (Math.max(r, g, b) - Math.min(r, g, b) < 44) return v < 108 ? 4 : -1;
  if (v < 97) return 3;
  return r + 10 >= g && r + 10 >= b ? 0 : g >= b ? 1 : 2;
}
// Ignore isolated seams in a line. A new stripe needs its own run.
function stripes(rows: number[], min: number) {
  const runs: { y: number; end: number; tag: number }[] = [];
  for (let y = 0; y < rows.length;) {
    const tag = rows[y],
      first = y;
    while (y < rows.length && rows[y] === tag) y++;
    if (tag < 0 || (min >= 9 && y - first < 2)) continue;
    const prev = runs.at(-1);
    if (prev && prev.tag === tag && first - prev.end <= Math.max(2, min * 0.25))
      prev.end = y;
    else runs.push({ y: first, end: y, tag });
  }
  return runs.filter((row) => row.end - row.y >= min);
}

type Run = ReturnType<typeof stripes>[number];
// Ignore thin cuts at the edges. A histogram keeps the work proportional
// to the source area even for a title that is nearly solid ink.
function span(cols: Uint32Array, { y, end, tag }: Run): Stripe {
  const h = end - y,
    floor = tag === 4 ? 0 : h * 0.17;
  let count = 0;
  for (let x = 0; x < cols.length; x++) {
    if (cols[x] < floor) cols[x] = 0;
    count += cols[x];
  }
  const position = (target: number) => {
    for (let x = 0; x < cols.length; x++) {
      if (target < cols[x]) return x;
      target -= cols[x];
    }
    return 0;
  };
  const trim = tag === 3 ? 0.04 : 0.009;
  const x = position(count * trim),
    w = position(count * (1 - trim)) - x + 1;
  return { x, y, w, h, slope: 0, capacity: w / h ** 0.87, tag };
}
function rowTypes(src: PNG, clean: PNG) {
  const { width: w, height: h, data: p } = src,
    rows = Array.from({ length: h }, () => [0, 0, 0, 0, 0]);
  let peak = 0;
  for (let y = 0; y < h; y++) {
    let colour = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (delta(i, src, clean) < 36) continue;
      const k = pigment(p, i);
      if (k >= 0) rows[y][k]++;
      if (k >= 0 && k < 4) colour++;
    }
    peak = Math.max(peak, colour);
  }
  if (peak < w * 0.125) return;
  return rows.map((row) => {
    const [a, b, c, d, k] = row;
    if (a + b + c + d < Math.max(5, peak * 0.067))
      return k > w * 0.065 ? 4 : -1;
    return row.indexOf(Math.max(a, b, c, d));
  });
}
// Keep dark kana adjacent to the coloured portion. Only a continuous
// black plate can represent a row with reverse lettering.
function stripe(src: PNG, clean: PNG, run: Run) {
  const { data: p, width: w } = src,
    cols = new Uint32Array(w);
  let n = 0;
  for (let y = run.y; y < run.end; y++)
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x);
      if (pigment(p, i) < 0 || delta(i, src, clean) < 36) continue;
      cols[x]++;
      n++;
    }
  const line = span(cols, run);
  if (
    line.w < w * 0.16 ||
    line.w < line.h * 1.8 ||
    (run.tag === 4 && n < line.w * line.h * 0.5)
  )
    return;
  return line;
}
function masthead(src: PNG, clean: PNG) {
  const h = src.height;
  const types = rowTypes(src, clean);
  if (!types) return;
  const top = types.reduce(
    (end, tag, y) => (tag >= 0 && tag < 4 ? y + 1 : end),
    0,
  );
  if (top < h * 0.31 || top > h * 0.75) return;
  const runs = stripes(types.slice(0, top), Math.max(9, h * 0.058));
  if (runs.length < 2 || runs.length > 4 || runs[0].y > h * 0.21) return;
  const lines: Stripe[] = [];

  for (const run of runs) {
    const l = stripe(src, clean, run);
    if (!l) return;
    lines.push(l);
  }
  if (
    lines.some(
      (line, n) => n > 0 && line.y - lines[n - 1].y - lines[n - 1].h > h * 0.08,
    )
  )
    return;
  return { top, lines };
}

// Ink can be black on black with only a white keyline removed.
// Require contrast on both sides and at least one changed sample.
function bylines(src: PNG, clean: PNG, top: number) {
  const { width: w, height: h, data: p } = src;
  const r = Math.max(3, Math.ceil(Math.min(w, h) * 0.02));
  function flank(i: number, d: number) {
    for (let j = 1; j <= r; j++) {
      const k = i + j * d;
      if (gray(p, k) > 194) return delta(k, src, clean) >= 33 ? 2 : 1;
    }
    return 0;
  }

  function outlined(i: number, d: number) {
    const a = flank(i, -d);
    if (!a) return false;
    const b = flank(i, d);
    return b > 0 && (a + b > 2 || delta(i, src, clean) >= 36);
  }
  const rows = Array.from({ length: h }, () => [] as number[]),
    edges = new Uint32Array(h);
  for (let y = top; y < h - r; y++)
    for (let x = r; x < w - r; x++) {
      const i = 4 * (y * w + x);
      if (pigment(p, i) !== 4) continue;

      const horizontal = outlined(i, 4);
      if (!horizontal && !outlined(i, 4 * w)) continue;
      if (horizontal && gray(p, i - 4) > 105) edges[y]++;
      rows[y].push(x);
    }
  const peak = Math.max(4, Math.max(...edges) * 0.235),
    mass = Math.max(5, Math.max(...rows.map((l) => l.length)) * 0.22);
  const bands = stripes(
    rows.map((l, y) => (l.length >= mass && edges[y] >= peak ? 1 : -1)),
    Math.max(7, h * 0.028),
  );
  return bands.map(({ y, end }) => {
    const cols = new Uint32Array(w);
    for (let i = y; i < end; i++) for (const x of rows[i]) cols[x]++;
    return span(cols, { y, end, tag: 4 });
  });
}
function distribution(read: Reading, lines: Stripe[]) {
  if (
    lines.length < 2 ||
    lines.length > read.values.length ||
    lines.some((l) => l.h < 7 || l.w < l.h * 3 || l.h > lines[0].h * 1.9)
  )
    return;
  if (read.rows.length > 1)
    return read.rows.length === lines.length ? read.rows : undefined;
  const gap = read.values.length - lines.length;
  if (gap > 1) return;
  const longest = lines.reduce(
    (best, l, i) => (l.capacity > lines[best].capacity ? i : best),
    0,
  );
  if (
    gap &&
    lines.some(
      (l, i) => i !== longest && l.capacity * 1.25 > lines[longest].capacity,
    )
  )
    return;
  return lines.map((_, i) => (i === longest ? 1 + gap : 1));
}
// Wide white strokes enclosed by removed pigment are reversed ink.
// A narrow gap in a normal letter is not an additional white syllable.
function counterWidth(src: PNG, clean: PNG, radius: number) {
  const { data: p, width: w } = src;
  const flank = (i: number, d: number) => {
    for (let j = 1; j <= radius; j++) {
      const k = i + d * j;
      if (gray(p, k) < 204 && delta(k, src, clean) >= 36) return j;
    }
    return 0;
  };

  function space(i: number, d: number) {
    const a = flank(i, -d),
      b = flank(i, d);
    if (!a || !b) return 0;
    return a + b >= radius * 0.9 ? 2 : 1;
  }
  return (i: number, x: number, y: number) => {
    if (x < radius || x >= w - radius || y < radius || y >= src.height - radius)
      return 0;
    const a = space(i, 4),
      b = space(i, w * 4);
    return a === 1 || b === 1 ? 1 : Math.max(a, b);
  };
}
function inks(src: PNG, clean: PNG, row: Stripe, from: number, to: number) {
  const { data: p, width: w } = src,
    groups = new Map<number, number[]>();
  const radius = Math.max(3, Math.round(Math.min(row.h, to - from) * 0.17));
  const space = counterWidth(src, clean, radius);
  let accent = 0,
    open = 0,
    wide = 0;
  const areas = (to - from) * row.h;
  for (let y = row.y; y < row.y + row.h; y++)
    for (let x = Math.floor(from); x < to; x++) {
      const i = 4 * (y * w + x);

      if (gray(p, i) > 223) {
        const size = space(i, x, y);
        open += Number(size > 0);
        wide += Number(size === 2);
      }
      if (delta(i, src, clean) < 36 || pigment(p, i) < 0 || gray(p, i) > 203)
        continue;
      const k = (p[i] >> 5) * 64 + (p[i + 1] >> 5) * 8 + (p[i + 2] >> 5),
        g = groups.get(k) ?? [0, 0, 0, 0];
      for (let j = 0; j < 3; j++) g[j] += p[i + j];
      g[3]++;
      groups.set(k, g);
      accent++;
    }
  const g = Array.from(groups.values()).sort((a, b) => b[3] - a[3])[0];
  if (!g) return;
  const pen = g.slice(0, 3).map((v) => Math.round(v / g[3])) as RGB;
  return {
    pen,
    accent: accent / areas,
    open: open / areas,
    wide: wide / areas,
  };
}
function letters(
  src: PNG,
  clean: PNG,
  row: Stripe,
  group: { space: boolean }[],
) {
  const reverse = row.tag === 4;
  const step = row.w / group.reduce((n, c) => n + (c.space ? 0.25 : 0) + 1, 0);
  const height = Math.min(step * 1.35, row.h * (reverse ? 0.79 : 0.91));
  if (height < 8 || step < 7) return [];
  let x = row.x;
  const positions = group.map((c) => {
    const start = x;
    if (c.space) x += step * 0.25;
    const from = x;
    x += step;
    return { start, from, to: x };
  });
  const spans = [{ from: row.x, to: row.x + row.w }, ...positions];
  const colors =
    tryImprintInks(src, clean, row, spans) ??
    spans.map(({ from, to }) => inks(src, clean, row, from, to));
  const tone = colors[0];
  if (!tone) return [];
  return positions.map(({ start, from, to }, j) => {
    const paint = colors[j + 1] ?? tone;
    const whiteType =
      tone.accent > 0.385 &&
      paint.accent > 0.31 &&
      paint.wide > Math.max(0.1, paint.open * 0.56);
    const ink = reverse || whiteType ? white : paint.pen;
    const width = step * (reverse ? 0.78 : 0.9);
    const box = {
      x: from + (step - width) / 2,
      y: row.y + (row.h - height) / 2,
      w: width,
      h: height,
    };
    const panel = reverse
      ? { x: start, y: row.y, w: to - start, h: row.h }
      : undefined;
    return {
      ...box,
      ink,
      panel,
      glow: reverse ? 0 : whiteType ? 0.122 : 0.082,
      halo: whiteType ? paint.pen : white,
      paperEdge: true,
    };
  });
}

function imprintLines(src: PNG, clean: PNG) {
  const native = tryTitleStripes(src, clean);
  if (native !== undefined) return native;
  const plan = masthead(src, clean);
  if (plan) return { lines: plan.lines, foot: bylines(src, clean, plan.top) };
}
export function titleImprint(src: PNG, clean: PNG, read: Reading, set: Setter) {
  if (
    !read.heading ||
    read.heading.length < 6 ||
    src.height < 130 ||
    src.width < 140
  )
    return;
  const plan = imprintLines(src, clean);
  if (!plan) return;
  const { foot } = plan;
  const counts = distribution(read, foot);
  if (!counts) return;
  const groups = splitTitle(read.heading, plan.lines, 3.25);
  if (groups.some((g) => g.length < 2)) return;
  const cells: ColumnCell[] = plan.lines.flatMap((l, i) =>
    letters(src, clean, l, groups[i]),
  );
  let used = 0;
  for (const [i, n] of counts.entries()) {
    cells.push(
      ...set(
        foot[i],
        read.values.slice(used, used + n),
        { name: black, caption: black },
        0.88,
      ),
    );
    used += n;
  }
  return { cells, count: 0, rounded: !plan.lines.some((l) => l.tag === 4) };
}

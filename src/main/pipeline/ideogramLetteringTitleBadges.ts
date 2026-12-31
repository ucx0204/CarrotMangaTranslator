import { measurePrintedBrush } from "./ideogramLetteringBrush";
import type { PNG } from "pngjs";
import type { RGB } from "./ideogramLetteringPixels";
import type { BBox } from "../../shared/textTypes";
import type { SoundComposition } from "./ideogramLetteringSoundLayout";
import {
  titleIslands,
  type TitleIsland,
} from "./ideogramLetteringNumeralShape";
import { printColumnInk, type ColumnCell } from "./ideogramLetteringColumnInk";
import { mapPrintedRows, splitTitle } from "./ideogramLetteringTitleEvidence";
import { byte } from "./ideogramLetteringColors";
import {
  tryBadgeDiscs,
  tryBadgeRows,
  tryBadgeShade,
} from "../runtimeSupport/nativeInkShape";

type Size = { width: number; height: number };
type Chain = BBox & { count: number; ink: RGB; linked: boolean };
type Run = BBox & {
  capacity: number;
  parts: TitleIsland[];
  chain?: Chain;
  columns?: Uint32Array;
};
type Glyphs = ReturnType<typeof splitTitle>[number];

// Work with complete connected strokes. A line or a ribbon that survives
// erasure is part of the page, even if white letters on it have disappeared.
function printIslands(src: PNG) {
  const { width: w, height: h, data } = src;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) {
    const k = i * 4;
    if (data[k] + data[k + 1] * 2 + data[k + 2] < 584) mask[i] = 255;
  }
  return titleIslands(mask, w, Math.max(60, w * h * 0.0009));
}
function erasedPrint(src: PNG, clean: PNG, islands: TitleIsland[]) {
  const { data } = src;
  return islands.filter(({ indices }) => {
    let dark = 0,
      clear = 0;
    for (const i of indices) {
      const delta = clean.data[4 * i + 1] - data[4 * i + 1];
      if (delta > 50) dark++;
      if (delta > 16) clear++;
    }
    // A halo in a shaded margin may be only slightly brighter than a gray stem.
    return (
      dark > indices.length * 0.56 ||
      (dark > indices.length * 0.32 && clear > indices.length * 0.55)
    );
  });
}

// Verify a solid ring outside the reversed letter, a bright counter and
// a clear exterior. A filled rectangle or a single round kana cannot pass.
function disc(src: PNG, x: number, y: number, r: number) {
  const { width: w, data } = src;
  const rgb: RGB = [0, 0, 0];
  let dark = 0,
    outside = 0,
    white = 0;
  for (let j = 0; j < 40; j++) {
    const t = (j * Math.PI) / 20,
      dx = Math.cos(t) * r,
      dy = Math.sin(t) * r;
    const at = (f: number) =>
      4 * (Math.floor(x + dx * f) + w * Math.floor(y + dy * f));
    const k = at(0.87);
    if (data[k + 1] < 160) {
      dark++;
      for (let c = 0; c < 3; c++) rgb[c] += data[k + c];
    }
    if (data[at(1.09) + 1] > 176) outside++;
    if (data[at((j % 7) / 10) + 1] > 192) white++;
  }
  if (dark < 34 || outside < 27 || white < 3 || white > 31) return;
  return rgb.map((v) => byte(v / dark)) as RGB;
}
function chain(src: PNG, box: TitleIsland, count: number): Chain | undefined {
  const { x, y, w, h } = box;
  if (count < 1 || count > 9) return;
  const step = (w - h) / Math.max(1, count - 1);
  if (
    count === 1
      ? Math.abs(w - h) > h * 0.08
      : step < h * 0.96 || step > h * 1.36
  )
    return;
  const ink: RGB = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const rgb = disc(src, x + h / 2 + i * step, y + h / 2, h / 2);
    if (!rgb) return;
    for (let j = 0; j < 3; j++) {
      if (i && Math.abs(ink[j] / i - rgb[j]) > 34) return;
      ink[j] += rgb[j];
    }
  }
  return {
    x,
    y,
    w,
    h,
    count,
    ink: ink.map((v) => byte(v / count)) as RGB,
    linked: count > 1,
  };
}
function matching(a: Chain, b: Chain) {
  return (
    b.count === 1 &&
    Math.abs(b.h - a.h) < a.h * 0.1 &&
    Math.abs(b.y - a.y) < a.h * 0.12 &&
    Math.abs(b.x - a.x - a.w) < a.h * 0.4 &&
    a.ink.every((v, i) => Math.abs(v - b.ink[i]) < 25)
  );
}
function locate(src: PNG, parts: TitleIsland[]) {
  const rows: Chain[] = [];
  for (const b of parts) {
    if (b.h < Math.max(src.height * 0.065, 16) || b.h > src.height * 0.45)
      continue;
    const n = Math.round(b.w / b.h);
    const hit = chain(src, b, n) ?? chain(src, b, n - 1);
    if (!hit) continue;
    const prev = rows.at(-1);
    if (prev && !prev.linked && matching(prev, hit)) {
      prev.w = hit.x + hit.w - prev.x;
      prev.count++;
    } else rows.push(hit);
  }
  const runs = rows.filter((row) => row.count >= 2);
  if (runs.length === 1) return runs[0];
}
// Some edits retain the panels and remove just their white lettering.
// Verify each counter separately before borrowing these centers.
function emptied(src: PNG, clean: PNG, band: Chain) {
  const radius = band.h / 2,
    step = (band.w - band.h) / (band.count - 1);
  for (let j = 0; j < band.count; j++) {
    if (!cleanDisc(src, clean, band, band.x + radius + j * step)) return false;
  }
  return true;
}
function cleanDisc(src: PNG, clean: PNG, band: Chain, cx: number) {
  const radius = band.h / 2,
    cy = band.y + radius;
  let original = 0,
    filled = 0,
    inside = 0;
  for (let y = band.y; y < band.y + band.h; y++)
    for (let x = Math.floor(cx - radius); x < cx + radius; x++) {
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > radius ** 2 * 0.76)
        continue;
      inside++;
      const k = 4 * (y * src.width + x) + 1;
      if (src.data[k] > 187) original++;
      if (Math.abs(clean.data[k] - band.ink[1]) <= 25) filled++;
    }
  return original >= inside * 0.04 && filled >= inside * 0.97;
}

function extent(parts: TitleIsland[]): Run | undefined {
  if (!parts.length) return;
  const x = Math.min(...parts.map((b) => b.x)),
    y = Math.min(...parts.map((b) => b.y));
  const w = Math.max(...parts.map((b) => b.x + b.w)) - x;
  const h = Math.max(...parts.map((b) => b.y + b.h)) - y;
  return { x, y, w, h, capacity: Math.max(1, w / h), parts };
}

function rowsOf(parts: TitleIsland[], band: Chain) {
  const above: TitleIsland[] = [],
    left: TitleIsland[] = [],
    right: TitleIsland[] = [],
    below: TitleIsland[] = [];
  const center = band.y + band.h / 2;
  for (const b of parts) {
    if (b.cy < center - band.h * 1.38) above.push(b);
    else if (b.cy > center + band.h * 0.91) below.push(b);
    else if (b.cx < band.x) left.push(b);
    else if (b.cx > band.x + band.w) right.push(b);
  }
  return fitRuns(band, above, left, right, below);
}
function fitRuns(
  band: Chain,
  above: TitleIsland[],
  left: TitleIsland[],
  right: TitleIsland[],
  below: TitleIsland[],
) {
  const row: Run = { ...band, capacity: band.count, parts: [], chain: band };
  const runs = [
    extent(above),
    extent(left),
    row,
    extent(right),
    extent(below),
  ].filter((r): r is Run => !!r && r.h >= band.h * 0.58 && r.w >= band.h * 0.5);
  if (runs.length < 2 || runs.some((r) => r.h > band.h * 4)) return;
  // Reserve the interline gap even if a source swash crosses the baseline.
  const bottom = runs.at(-1);
  if (bottom && !bottom.chain && bottom.parts === below) {
    for (const r of runs)
      if (r !== bottom) r.h = Math.min(r.h, bottom.y - r.y - 1);
  }
  if (runs.some((r) => r.h < band.h * 0.54)) return;
  return runs;
}

function color(src: PNG, row: Run, x: number, width: number) {
  const rgb: RGB = [0, 0, 0];
  let total = 0;
  if (row.columns) {
    for (let j = 0; j < src.width; j++) {
      if (Math.abs(j - x) > width / 2) continue;
      const i = 4 * j;
      rgb[0] += row.columns[i];
      rgb[1] += row.columns[i + 1];
      rgb[2] += row.columns[i + 2];
      total += row.columns[i + 3];
    }
  }
  for (const b of row.parts) {
    for (const k of b.indices) {
      if (Math.abs((k % src.width) - x) > width / 2) continue;
      for (let j = 0; j < 3; j++) rgb[j] += src.data[4 * k + j];
      total++;
    }
  }
  return total
    ? (rgb.map((v) => byte(v / total)) as RGB)
    : ([38, 38, 38] as RGB);
}

function letters(src: PNG, row: Run, group: Glyphs): ColumnCell[] {
  const gap = row.chain ? 0 : 0.19;
  const advance =
    row.w / (group.length + gap * group.filter((c) => c.space).length);
  const side = Math.min(row.h, advance * 0.89);
  let cursor = row.x;
  return group.map(({ space }) => {
    if (space) cursor += gap * advance;
    const x = cursor + advance * 0.5;
    cursor += advance;
    const y = row.y + row.h / 2;
    if (row.chain) {
      const d = side * 0.65;
      return {
        x: x - d / 2,
        y: y - d / 2,
        w: d,
        h: d,
        ink: [255, 255, 255],
        glow: 0,
      };
    }
    const w = Math.min(advance * 0.93, side * 1.2);
    const h = Math.min(row.h * 0.93, side * 1.14);
    return {
      x: x - w / 2,
      y: y - h / 2,
      w,
      h,
      ink: color(src, row, x, advance),
      glow: 0.052,
    };
  });
}

// Composite the measured flat ink behind the new Hangul, never copy the
// original white letter or its opaque background into the exported layer.
function layInk(
  layer: PNG,
  chain: Chain,
  dots: ColumnCell[],
  scale: number,
  sy: number,
) {
  const { data, width: w, height: h } = layer;
  const centers = dots.map((cell) => (cell.x + cell.w / 2) * scale);
  const cy = (dots[0].y + dots[0].h / 2) * sy;
  const r = (dots[0].w * scale) / 1.3;
  if (tryBadgeDiscs(layer, cy, r, chain.ink, chain.linked, centers)) return;
  const first = centers[0],
    last = centers[centers.length - 1];
  for (
    let y = Math.max(0, Math.floor(cy - r - 1));
    y < Math.min(h, cy + r + 1);
    y++
  )
    for (
      let x = Math.max(0, Math.floor(first - r - 1));
      x < Math.min(w, last + r + 1);
      x++
    ) {
      const dy = y + 0.5 - cy;
      let depth =
        chain.linked && x >= first && x <= last ? r * 0.095 - Math.abs(dy) : -1;
      for (const cx of centers)
        depth = Math.max(depth, r - Math.hypot(x + 0.5 - cx, dy));
      if (depth <= -0.5) continue;
      const i = (y * w + x) * 4;
      const a = data[i + 3] / 255,
        under = (1 - a) * Math.min(1, depth + 0.5);
      for (let c = 0; c < 3; c++)
        data[i + c] = byte(
          (data[i + c] * a + chain.ink[c] * under) / (a + under),
        );
      data[i + 3] = byte((a + under) * 255);
    }
}

function printedBands(src: PNG, clean: PNG, text: string) {
  if (src.width < src.height || !/^[가-힣 ]+$/u.test(text)) return;
  const n = text.replaceAll(" ", "").length;
  const native = tryBadgeRows(src, clean);
  if (native !== undefined)
    return native && native.rows.length <= n ? native : undefined;
  const islands = printIslands(src);
  const parts = erasedPrint(src, clean, islands);
  const rebuilt = locate(src, parts);
  const band = rebuilt ?? locate(src, islands);
  if (!band || (!rebuilt && !emptied(src, clean, band))) return;
  const rows = rowsOf(parts, band);
  if (!rows || rows.length > n) return;
  return { band, rows, rebuilt: !!rebuilt, strokes: undefined };
}

function bevel(layer: PNG, mask: PNG, shade: number, d: number) {
  if (tryBadgeShade(layer, mask, shade, d)) return;
  for (let y = 0; y < layer.height - d; y++)
    for (let x = 0; x < layer.width - d; x++) {
      const i = 4 * (y * layer.width + x);
      if (!mask.data[i + 3] || layer.data[i + 1] > 174) continue;
      const inner = mask.data[i + 3 + d * (layer.width + 1) * 4] / 255;
      const ink = 1 - ((1 - inner) * shade * mask.data[i + 3]) / 255;
      for (let j = 0; j < 3; j++)
        layer.data[i + j] = byte(layer.data[i + j] * ink);
    }
}

export function badgeTitle(
  src: PNG,
  clean: PNG,
  text: string,
  target: Size,
): SoundComposition | undefined {
  const bands = printedBands(src, clean, text);
  if (!bands) return;
  const { rows, band, rebuilt } = bands;
  const groups = splitTitle(text, rows, 2);
  const cells = rows.map((row, i) => letters(src, row, groups[i]));
  const discs = cells[rows.findIndex((r) => r.chain)];
  if (discs.length > band.count * 1.65 || discs.length < band.count * 0.56)
    return;
  if (!rebuilt) {
    if (discs.length !== band.count) return;
    const advance = (band.w - band.h) / (band.count - 1);
    discs.forEach((c, i) => {
      c.x = band.x + band.h / 2 + advance * i - c.w / 2;
    });
  }
  const all = cells.flat();
  mapPrintedRows(all, src, target);
  const brush = measurePrintedBrush(
    src,
    bands.strokes ?? rows.flatMap((r) => r.parts.map((part) => part.indices)),
  );
  const label = new Set(discs);
  if (brush) for (const cell of all) if (!label.has(cell)) cell.glow = 0.103;
  return {
    cells: all.map((c) =>
      label.has(c) ? { ...c, fontFamily: "seoul-namsan" } : c,
    ),
    pageGrid: true,
    fontFamily: brush ? "chosun-gungseo" : "shilla-culture",
    keepText: true,
    arrangement: "rows and circular badges, left to right",
    display(mask, model) {
      const layer = printColumnInk(mask, all, model);
      if (brush?.shade) {
        const d = Math.max(
          1,
          Math.round((brush.width * 0.102 * layer.width) / src.width),
        );
        bevel(layer, mask, brush.shade, d);
      }
      if (rebuilt)
        layInk(
          layer,
          band,
          discs,
          layer.width / src.width,
          layer.height / src.height,
        );
      return layer;
    },
  };
}

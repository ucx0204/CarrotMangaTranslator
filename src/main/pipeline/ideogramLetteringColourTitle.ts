import type { PNG } from "pngjs";
import { tryTitleCrossbars } from "../runtimeSupport/nativeTitlePressure";
import {
  tryTitleColors,
  tryTitleLight,
  tryTitlePlate,
} from "../runtimeSupport/nativeTitlePrint";
import type { BBox } from "../../shared/textTypes";
import { colourTitleBands, type TitleBand } from "../ideogramTitleBands";
import {
  printColumnInk,
  softenPrintAxis,
  type ColumnCell,
} from "./ideogramLetteringColumnInk";
import { byte, letteringColorField } from "./ideogramLetteringColors";
import { stemRatio } from "./ideogramLetteringSerif";
import { spread, intact } from "./ideogramLetteringWeight";
import { letteringDistances } from "./ideogramLetteringEffects";
import { alpha, type RGB } from "./ideogramLetteringPixels";
import type { SoundComposition } from "./ideogramLetteringSoundLayout";
import {
  letteringReferenceFrame,
  mapPrintedRows,
} from "./ideogramLetteringTitleEvidence";
import { titleInkGradient } from "./ideogramLetteringTitleGradient";
import { titleGroups } from "./ideogramLetteringTitleReading";

type Group = NonNullable<ReturnType<typeof titleGroups>>[number];
type Size = { width: number; height: number };
type Paint = { frame: BBox; src: PNG; ink: Uint8Array };

function rowColours({ frame, src, ink }: Paint, row: TitleBand) {
  const colours: number[] = [];
  const bins = Array.from({ length: Math.min(36, row.w) }, () => ({
    sum: 0,
    channels: [0, 0, 0],
  }));
  // A label may have neutral black or white type. Include those pixels,
  // excluding only the outer trim and corners.
  const dx = row.plate ? Math.ceil(row.w * 0.04) : 0;
  const dy = row.plate ? Math.ceil(row.h * 0.16) : 0;
  for (let y = row.y + dy; y < row.y + row.h - dy; y++) {
    for (let x = dx; x < row.w - dx; x++) {
      if (!row.plate && !ink[y * frame.w + row.x + x]) continue;
      const k = 4 * ((frame.y + y) * src.width + frame.x + row.x + x);
      const [r, g, b] = [src.data[k], src.data[k + 1], src.data[k + 2]];
      const color = (r << 16) | (g << 8) | b;
      if (row.plate) {
        colours.push(color);
        continue;
      }
      // Weight the interiors over antialiased edges. Equal-width samples
      // keep a dense character from tinting the thinner type next to it.
      const bin = bins[Math.floor((x * bins.length) / row.w)];
      const weight = (Math.max(r, g, b) - Math.min(r, g, b)) ** 4;
      bin.sum += weight;
      for (let c = 0; c < 3; c++) bin.channels[c] += src.data[k + c] * weight;
    }
  }
  return { colours, bins };
}

function rowField(bins: ReturnType<typeof rowColours>["bins"], w: number) {
  const samples = bins.flatMap(({ sum, channels }, i) => {
    if (!sum) return [];
    const [r, g, b] = channels.map((n) => byte(n / sum));
    const color = (r << 16) | (g << 8) | b;
    return [
      {
        x: ((i + 0.5) * w) / bins.length,
        y: 0.5,
        color,
        weight: 1,
        flank: 0xffffff,
        opposite: 0xffffff,
      },
    ];
  });
  return letteringColorField(samples, { x: 0, y: 0, w, h: 1 });
}

const light = (v: number) => (v >> 16) + 2 * ((v >> 8) & 255) + (v & 255);
function tint(colours: number[], start: number, end: number): RGB {
  const values = colours.slice(
    Math.floor(start * colours.length),
    Math.ceil(end * colours.length),
  );
  const channel = (shift: number) =>
    byte(values.reduce((s, v) => s + ((v >> shift) & 255), 0) / values.length);
  return [channel(16), channel(8), channel(0)];
}
function plateInk(colours: number[]) {
  colours.sort((a, b) => light(a) - light(b));
  const paper = tint(colours, 0.4, 0.65);
  const mid = light(colours[Math.floor(colours.length * 0.5)]);
  const lo = light(colours[Math.floor(colours.length * 0.04)]);
  const hi = light(colours[Math.floor(colours.length * 0.96)]);
  if (Math.max(mid - lo, hi - mid) < 144) {
    // Tiny inscriptions may be too sparse for a percentile estimate.
    const value = mid > 510 ? 16 : 255;
    const pen: RGB = [value, value, value];
    return { paper, pen };
  }
  const pen =
    mid - lo > hi - mid
      ? tint(colours, 0.012, 0.07)
      : tint(colours, 0.93, 0.988);
  return { paper, pen };
}

function placeCharacters(row: TitleBand, group: Group) {
  const space = 0.36;
  const units = group.map((g) => (/^[0-9A-Za-z]$/u.test(g.c) ? 0.62 : 1));
  const n = units.reduce(
    (total, u, i) => total + u + (group[i].space ? space : 0),
    0,
  );
  const advance = (row.w * (row.plate ? 0.9 : 1)) / n;
  const h = Math.min(
    row.h * (row.plate ? 0.52 : 1),
    advance * (row.headline ? 1.62 : 1.28),
  );
  let at = row.x + (row.w - n * advance) / 2;
  return group.map((g, i) => {
    if (g.space) at += space * advance;
    const slot = advance * units[i];
    const w = Math.min(
      slot * (row.headline ? 0.89 : 0.85),
      h * units[i] * (units[i] < 1 ? 0.8 : 1.16),
    );
    const x = at + (slot - w) / 2;
    at += slot;
    return {
      x,
      y: row.y + (row.h - h) / 2,
      w,
      h,
      stretch: units[i] < 1,
    };
  });
}

function rowPalette(p: Paint, row: TitleBand) {
  const native = tryTitleColors(p.src, p.frame, p.ink, row);
  if (native) return native;
  const { colours, bins } = rowColours(p, row);
  const plate = row.plate ? plateInk(colours) : undefined;
  return { plate, bins, light: !row.plate && palePaper(p, row) };
}

function paintRow(p: Paint, row: TitleBand, group: Group) {
  const { plate, bins, light } = rowPalette(p, row);
  const field = plate ? undefined : rowField(bins, row.w);
  const cells: ColumnCell[] = placeCharacters(row, group).map((c) => {
    const ink: RGB = plate?.pen ?? [120, 120, 120];
    const gradient =
      field && titleInkGradient(field, (c.x - row.x) / row.w, c.w / row.w, ink);
    if (gradient) {
      const rgb = gradient(0.5, 0.5, ink);
      for (let i = 0; i < 3; i++) ink[i] = byte(rgb[i]);
    }
    return {
      ...c,
      x: c.x + p.frame.x,
      y: c.y + p.frame.y,
      ink,
      gradient,
      glow: 0,
    };
  });
  return { cells, plate, light };
}

type Plate = ReturnType<typeof plateInk>;

// Keep the coloured cartouche without copying any pixels of its source
// inscription back into the cleared image.
function paintPlate(layer: PNG, box: BBox, plate: Plate) {
  const { width, height, data } = layer;
  const x = Math.round(box.x * width),
    y = Math.round(box.y * height);
  const w = Math.min(width - x, Math.round(box.w * width)),
    h = Math.min(height - y, Math.round(box.h * height));
  const border = Math.max(1, Math.round(h * 0.026));
  const offset = Math.max(2, Math.round(h * 0.083));
  const { paper, pen } = plate;
  const trim = paper.map((v, c) => byte(v * 0.77 + pen[c] * 0.23));
  if (tryTitlePlate(layer, { x, y, w, h }, paper, trim)) return;
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const dx = Math.min(i, w - 1 - i),
        dy = Math.min(j, h - 1 - j);
      if (dx < offset && dy < offset) continue;
      const edge = dx < border || dy < border;
      if (!edge && dy < offset) continue;
      const rgb = edge || dy < offset + border ? trim : paper;
      const k = 4 * ((y + j) * width + x + i);
      const alpha = data[k + 3] / 255;
      for (let c = 0; c < 3; c++)
        data[k + c] = byte(data[k + c] * alpha + rgb[c] * (1 - alpha));
      data[k + 3] = 255;
    }
}

// Register pen pressure on individual glyph masks. A thin crossbar may be
// only a few pixels tall. Reject any change in islands or counters before
// writing back, including at neighbouring alpha thresholds.
function fitCrossbars(sheet: PNG, b: BBox, contrast: number, plate: boolean) {
  const d = plate ? 0 : Math.min(1.35, b.h * contrast * 0.00165);
  const side = plate ? 0.95 : d * 0.5;
  if (tryTitleCrossbars(sheet, b, d, side)) return;
  const pad = 4,
    w = b.w + 2 * pad,
    h = b.h + 2 * pad;
  const pos = (i: number) =>
    4 * ((b.y + Math.floor(i / w) - pad) * sheet.width + b.x + (i % w) - pad) +
    3;
  const old = new Uint8Array(w * h);
  for (let y = pad; y < h - pad; y++) {
    for (let i = y * w + pad; i < (y + 1) * w - pad; i++)
      old[i] = sheet.data[pos(i)];
  }
  const narrowed = spread(old, w, [d, d], 0, false);
  const next = spread(narrowed, w, [side, side], 0, true);
  // Test exactly the shape that will be printed. Growth in the padding
  // would be clipped by the glyph box or leak into an adjacent glyph.
  for (let y = pad; y < h - pad; y++) {
    next.fill(0, y * w, y * w + pad);
    next.fill(0, (y + 1) * w - pad, (y + 1) * w);
  }
  if (!intact(old, next, w, new Uint8Array(4 * old.length))) return;
  for (let i = 0; i < next.length; i++)
    if (old[i] || next[i]) sheet.data[pos(i)] = next[i];
}

function titlePressure(p: Paint, rows: TitleBand[], groups: Group[]) {
  const head = rows.find((r) => r.headline);
  const contrast = head && stemRatio(p.ink, p.frame.w, head, 80);
  if (!contrast) return;
  const bands = groups.flatMap((g, i) => g.map(() => rows[i]));
  return (sheet: PNG, boxes: BBox[]) =>
    boxes.forEach((b, i) => {
      const row = bands[i];
      if (row.headline || row.plate)
        fitCrossbars(sheet, b, contrast.ratio, row.plate);
    });
}

function palePaper(p: Paint, row: TitleBand) {
  let total = 0,
    white = 0;
  for (let y = row.y; y < row.y + row.h; y += 2)
    for (let x = row.x; x < row.x + row.w; x += 2) {
      if (p.ink[y * p.frame.w + x]) continue;
      const k = 4 * ((y + p.frame.y) * p.src.width + p.frame.x + x);
      total++;
      if (p.src.data[k + 1] > 224) white++;
    }
  return white > 0.7 * total;
}

function applyLight(layer: PNG, i: number, light: number, gain: number) {
  const k = 4 * i;
  const a = Math.max(
    0,
    Math.min(1, 0.5 + (layer.data[k + 3] / 255 - 0.5) * gain),
  );
  const glow = light * (1 - a);
  if (glow > 0)
    for (let j = 0; j < 3; j++)
      layer.data[k + j] = byte(
        (layer.data[k + j] * a + glow * 255) / (a + glow),
      );
  layer.data[k + 3] = byte((a + glow) * 255);
}

// Smooth the white backing separately from its lettering. Shared light
// between close strokes should diffuse across the gap without softening the face.
function softPaper(
  layer: PNG,
  rows: TitleBand[],
  height: number,
  light: boolean[],
) {
  if (!light.some(Boolean)) return;
  const { width: w, height: h } = layer,
    scale = h / height;
  const mask = alpha(layer);
  const reach = new Float32Array(h);
  const gain = new Float32Array(h).fill(1);
  rows.forEach((row, index) => {
    const first = Math.floor(row.y * scale),
      last = Math.ceil((row.y + row.h) * scale);
    if (!light[index]) {
      mask.fill(0, w * first, w * last);
      return;
    }
    const r = scale * row.h * (row.headline ? 0.11 : 0.82);
    reach.fill(
      r,
      Math.max(0, Math.floor(first - r)),
      Math.min(h, Math.ceil(last + r)),
    );
    if (row.headline) gain.fill(2.1, first, last);
  });
  if (tryTitleLight(layer, mask, reach, gain)) return;
  const dist = letteringDistances(mask, w);
  const lit = new Float32Array(dist.length);
  for (let k = 0; k < lit.length; k++)
    lit[k] = Math.min(
      1,
      Math.max(0, reach[Math.floor(k / w)] * 0.535 - dist[k] / 12 + 0.5),
    );
  const tmp = new Float32Array(lit.length);
  const radius = Math.max(1, Math.round(h * 0.0135));
  for (let i = 0; i < 3; i++) {
    softenPrintAxis(lit, tmp, w, radius);
    softenPrintAxis(tmp, lit, h, radius);
  }
  for (let i = 0; i < lit.length; i++)
    if (lit[i] > 0.003) applyLight(layer, i, lit[i], gain[Math.floor(i / w)]);
}

function arrange(
  p: Paint,
  rows: TitleBand[],
  groups: Group[],
  target: Size,
): SoundComposition {
  const lines = rows.map((r, i) => paintRow(p, r, groups[i]));
  const cells = lines.flatMap((l) => l.cells);
  mapPrintedRows(cells, p.src, target);
  const frame = p.frame;
  const light = lines.map((l) => l.light);
  const shape = titlePressure(p, rows, groups);
  return {
    cells,
    arrangement:
      "horizontal rows, left to right, with the headline larger than captions",
    fontFamily: "nanum-myeongjo",
    keepText: true,
    title: true,
    pageGrid: true,
    fineSerifs: !!shape,
    shape,
    display(layer, model) {
      const output = printColumnInk(layer, cells, model);
      softPaper(output, rows, frame.h, light);
      lines.forEach(({ plate }, i) => {
        if (!plate) return;
        const r = rows[i];
        paintPlate(
          output,
          {
            x: r.x / frame.w,
            y: r.y / frame.h,
            w: r.w / frame.w,
            h: r.h / frame.h,
          },
          plate,
        );
      });
      return output;
    },
  };
}

export function colourTitle(
  src: PNG,
  target: Size,
  text: string,
  original: string,
) {
  const frame = letteringReferenceFrame(src, target);
  const measured = colourTitleBands(src, frame, original);
  if (!measured) return;
  const { rows, ink } = measured;
  const lanes = rows.map((r) => ({
    capacity: (r.w / r.h) * (r.plate ? 1.45 : r.headline ? 1.25 : 0.86),
  }));
  const groups = titleGroups(text, original, lanes, true);
  if (!groups || groups.some((g) => !g.length)) return;
  return arrange({ src, ink, frame }, rows, groups, target);
}

import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { titleColumns } from "../src/main/pipeline/ideogramLetteringColumns";
import type { RGB } from "../src/main/pipeline/ideogramLetteringPixels";
import {
  applyTitleGradient,
  type TitleGradient,
} from "../src/main/pipeline/ideogramLetteringTitleGradient";
import { columnSamples } from "../src/main/pipeline/ideogramLetteringTitlePanels";
import { titleTracks } from "../src/main/pipeline/ideogramLetteringTitleTrack";

const size = { width: 750, height: 286 };
const navy: RGB = [23, 82, 151],
  red: RGB = [187, 37, 83],
  gold: RGB = [184, 126, 16];
type Print = (x: number, y: number, glyph: number) => RGB;

function tint(t: number) {
  const mix = Math.max(0, Math.min(1, t));
  return navy.map((v, i) => Math.round(v + (red[i] - v) * mix)) as RGB;
}
const curve = (x: number) => 64 + 26 * Math.sin(x / 65);
const wave: Print = (x, y) => tint((y - curve(x)) / 15 + 0.5);
function stock() {
  const png = new PNG(size);
  png.data.fill(Buffer.from([242, 244, 249, 255]));
  return png;
}
function glyph(src: PNG, ink: Print, top: number, j: number) {
  const strokes = [
    [14, 8, 12, 92],
    [4, 7, 62, 12],
    [20, 46, 45, 10],
    [51, 29, 14, 71],
  ];
  for (const [left, start, w, h] of strokes)
    for (let y = start; y < start + h; y++)
      for (let u = left; u < left + w; u++) {
        const x = 31 + 86 * j + u;
        src.data.set(ink(x, y, j), 4 * ((top + y) * src.width + x));
      }
}

// Each stroke has a clean margin. Only its interior colour changes.
function cover(ink: Print = wave) {
  const src = stock(),
    clean = stock();
  for (const top of [21, 157])
    for (let j = 0; j < 8; j++) glyph(src, ink, top, j);
  const samples = columnSamples(src, false, true);
  return { src, clean, samples };
}

function measured(ink: Print = wave) {
  const { src, clean, samples } = cover(ink);
  const tracks = titleTracks(src, clean, samples, false, 16);
  assert.isDefined(tracks);
  const line = tracks.lines[0];
  const cells = Array.from({ length: 8 }, (_, j) => ({
    x: 31 + j * 86,
    y: 21,
    w: 76,
    h: 100,
    ink: navy,
    gradient: undefined as TitleGradient | undefined,
  }));
  const apply = () =>
    applyTitleGradient(src, clean, line, tracks.changed, cells);
  return { src, clean, line, marks: tracks.changed, cells, apply };
}

it("carries the sweep across the row and scales its height to each new glyph", () => {
  const { cells, apply } = measured();
  apply();
  const a = cells[0].gradient,
    b = cells[3].gradient;
  assert.isDefined(a);
  assert.isDefined(b);
  const buffer = a(0.25, 0.1, navy);
  expect(buffer[0]).toBeLessThan(50);
  expect(a(0.25, 0.6, navy)[0]).toBeLessThan(60);
  expect(b(0.25, 0.6, navy)[0]).toBeGreaterThan(160);
  expect(a(0.25, 0.92, navy)).toBe(buffer);
  expect(buffer[0]).toBeGreaterThan(155);
  const original = Array.from(a(0.25, 0.58, navy));
  const shifted = a(0.25, 0.58, [30, 82, 148]);
  expect(shifted[0]).toBeCloseTo(original[0] + 7);
  expect(shifted[2]).toBeCloseTo(original[2] - 3);
  expect(a(1.03, -0.02, navy).every(Number.isFinite)).toBe(true);
});

it("preserves a band with two transitions inside a letter", () => {
  const { cells, apply } = measured((x, y) =>
    tint((24 - Math.abs(y - curve(x))) / 10),
  );
  apply();
  const color = cells[4].gradient;
  assert.isDefined(color);
  expect(color(0.25, 0.05, navy)[0]).toBeLessThan(60);
  expect(color(0.25, 0.52, navy)[0]).toBeGreaterThan(160);
  expect(color(0.25, 0.92, navy)[0]).toBeLessThan(60);
});

it("colours the actual title strokes without changing opacity or an explicit guide", () => {
  const { src, clean } = cover();
  const compose = (automatic: boolean) => {
    const plan = titleColumns(
      src,
      "바다위에비친노을 새벽안개속산마을",
      "海に映った夕映え 朝霧の中の村",
      size,
      src,
      clean,
      automatic,
    );
    assert.isDefined(plan);
    return plan;
  };
  const auto = compose(true),
    explicit = compose(false);
  const sheet = new PNG(size);
  const first = auto.cells[0];
  const offset = (x: number, y: number) =>
    4 * (Math.round(y) * size.width + Math.round(x));
  const x = first.x + 0.25 * first.w;
  for (let j = 0; j < first.h; j++) {
    const i = offset(x, first.y + j);
    sheet.data.fill(255, i, i + 16);
  }
  const top = offset(x, first.y + first.h * 0.1),
    bottom = offset(x, first.y + first.h * 0.92);
  const normal = explicit.display(sheet),
    changed = auto.display(sheet);
  expect(normal.data[bottom]).toBe(normal.data[top]);
  expect(changed.data[top]).toBeLessThan(50);
  expect(changed.data[bottom]).toBeGreaterThan(145);
  expect(
    changed.data.every((v, i) => i % 4 !== 3 || v === normal.data[i]),
  ).toBe(true);
  const withModel = auto.display(sheet, src);
  expect(withModel.data[bottom] - withModel.data[top]).toBeGreaterThan(100);
});

const separate: Record<string, Print> = {
  "uniform ink": () => navy,
  "alternating colours on adjacent letters": (_x, _y, j) =>
    j % 2 ? navy : red,
  "three unrelated inks": (_x, _y, j) => [red, gold, navy][j % 3],
  "scattered gold dots": (x, y) =>
    ((x % 19) - 6) ** 2 + ((y % 17) - 8) ** 2 < 18 ? gold : navy,
  "a horizontal coloured rule": (_x, y) => tint((y - 66) / 12),
  "a single decorated glyph": (x, y, j) => (j === 4 ? wave(x, y, j) : navy),
  "a sharp colour seam": (x, y) => (y > curve(x) ? navy : red),
  "interrupted patches of two inks": (x, y) =>
    y > curve(x) ? (y % 7 === 2 ? tint(0.5) : red) : navy,
};
it.each(Object.keys(separate))("preserves existing print for %s", (name) => {
  const { src, clean, line, marks, cells } = measured(separate[name]);
  applyTitleGradient(src, clean, { ...line, ink: undefined }, marks, cells);
  expect(cells.every((c) => !c.gradient && c.ink === navy)).toBe(true);
});

it("rejects a colour change confined to artwork or interrupted by other ink", () => {
  const { src, clean, line, cells, marks, apply } = measured();
  applyTitleGradient(src, src, line, marks, cells);
  expect(cells[0].gradient).toBeUndefined();
  // Keep the paired centres but break every transition on the source.
  for (let y = 0; y < 140; y++)
    for (let x = 0; x < src.width; x++) {
      if (Math.abs(y - 21 - curve(x)) > 4) continue;
      src.data.set(gold, 4 * (y * src.width + x));
    }
  apply();
  expect(cells[0].gradient).toBeUndefined();
  applyTitleGradient(
    src,
    clean,
    line,
    marks.map((s) => ({ ...s, flank: undefined })),
    cells,
  );
  expect(cells[0].gradient).toBeUndefined();
});

it("does not override reverse, tilted, light or explicitly coloured lines", () => {
  const { src, clean, line, marks, cells } = measured();
  for (const extra of [
    { reverse: true },
    { slope: 0.1 },
    { light: true },
    { ink: navy },
  ]) {
    applyTitleGradient(src, clean, { ...line, ...extra }, marks, cells);
    expect(cells[0].gradient).toBeUndefined();
  }
  applyTitleGradient(
    src,
    new PNG({ width: src.width, height: 100 }),
    line,
    marks,
    cells,
  );
  applyTitleGradient(
    src,
    new PNG({ width: 100, height: src.height }),
    line,
    marks,
    cells,
  );
  expect(cells[0].gradient).toBeUndefined();
});

function paleType(slope: number, stockColor: RGB) {
  const src = stock(),
    clean = stock();
  const white: RGB = [255, 255, 255],
    accent: RGB = [252, 241, 177];
  clean.data.fill(Buffer.from([...stockColor, 255]));
  clean.data.copy(src.data);
  const line = { x: 44, y: 105, w: 500, h: 52, slope, light: true, ink: white };
  const cells = Array.from({ length: 5 }, (_, i) => {
    const x = 51 + i * 99,
      y = 102 + Math.round(slope * (x - 213));
    for (let j = 0; j < 56; j++)
      for (let k = 0; k < 42; k++) {
        if ((k > 10 && j > 9 && j < 38) || j < 4) continue;
        const off = ((y + j) * src.width + x + k) * 4;
        src.data.set(i < 2 ? accent : white, off);
      }
    return {
      x,
      y,
      w: 55,
      h: 52,
      ink: white,
      angle: undefined as number | undefined,
    };
  });
  return { src, clean, cells, line, white, accent };
}
it.each([0.17, -0.16, 0])(
  "carries separate bright inks along a caption at slope %s",
  (slope) => {
    const { src, clean, cells, line, white, accent } = paleType(
      slope,
      [201, 73, 152],
    );
    cells[2].angle = 0.31;
    cells[4].ink = navy;
    applyTitleGradient(src, clean, line, [], cells);
    expect(cells.map((c) => c.ink)).toEqual([
      accent,
      accent,
      white,
      white,
      navy,
    ]);
    expect(cells[0].angle).toBe(slope ? Math.atan(slope) : undefined);
    expect(cells[2].angle).toBe(0.31);
    expect(cells[4].angle).toBeUndefined();
  },
);
it("keeps a light caption unchanged without colored paper and enough matching ink", () => {
  const { src, clean, cells, line, white } = paleType(-0.09, [145, 145, 145]);
  applyTitleGradient(src, clean, line, [], cells);
  applyTitleGradient(src, src, { ...line, slope: undefined }, [], cells);
  clean.data.fill(Buffer.from([123, 72, 189, 0]));
  applyTitleGradient(src, clean, line, [], cells);
  clean.data.fill(Buffer.from([123, 72, 189, 255]));
  applyTitleGradient(src, clean, { ...line, slope: 0.52 }, [], cells);
  applyTitleGradient(src, clean, { ...line, ink: red }, [], cells);
  expect(cells.every((c) => !c.angle && c.ink === white)).toBe(true);
});

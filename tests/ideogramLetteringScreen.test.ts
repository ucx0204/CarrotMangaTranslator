import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import {
  printScreen,
  screenedBrush,
} from "../src/main/pipeline/ideogramLetteringScreen";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import {
  type Brush,
  writePen,
} from "../src/main/pipeline/ideogramLetteringPen";
import { penWorkspace } from "../src/main/pipeline/ideogramLetteringPenCheck";
import { composeHangul } from "../src/main/pipeline/ideogramLetteringHangul";
import type { LetteringLayout } from "../src/main/pipeline/ideogramLetteringPlacement";
import {
  prepareLetteringFinish,
  printLetteringFinish,
  type LetteringMaterial,
} from "../src/main/pipeline/ideogramLetteringFinish";
import { measureLetteringEffects } from "../src/main/pipeline/ideogramLetteringEffects";
import { letteringColors } from "../src/main/pipeline/ideogramLetteringColors";

const width = 256,
  height = 512;
function cross(src: PNG, n: number, rate: number, b: number, style: string) {
  for (let y = -b; y < 192 + b; y++)
    for (let x = -b; x < 164 + b; x++) {
      if (!((x >= 70 - b && x < 104 + b) || (y >= 70 - b && y < 104 + b)))
        continue;
      const i = 4 * ((y + 36 + n * 240) * width + x + 48);
      const plus = Math.cos(Math.PI * 2 * rate * (x + y)),
        minus = Math.cos(Math.PI * 2 * rate * (x - y));
      const level =
        style === "all" || y >= 104
          ? Math.round(70 + 30 * plus + (style === "lines" ? 0 : 30 * minus))
          : 2;
      const value = b ? 255 : level;
      src.data.set([value, value, value, 255], i);
    }
}
function pattern(rates = [0.125, 0.125], style = "solid") {
  const src = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    const c = 30 + ((i * 17) % 105);
    src.data.set([c, c, c, 255], 4 * i);
  }
  for (const [n, rate] of rates.entries())
    for (const b of [4, 0]) cross(src, n, rate, b, style);
  return src;
}
const layout: LetteringLayout = {
  title: true,
  vertical: false,
  brush: { auto: true, panelGuards: [] },
  text: "두근",
};
function brush(): Brush {
  return {
    thickness: 30,
    dry: 1,
    taper: 1,
    lean: -0.2,
    tilt: -0.12,
    bend: 0.3,
    round: 0.2,
    rough: 0,
    sharp: 0.8,
  };
}
function required<T>(item: T | undefined): T {
  assert.isDefined(item);
  return item;
}
const boxes = [
  { x: 128, y: 136, w: 180, h: 204 },
  { x: 128, y: 376, w: 180, h: 204 },
];
const original = pattern(),
  palette = required(measureLetteringPalette(original));
function detect(src = original, request = layout, style = brush()) {
  return screenedBrush(src, palette, request, penWorkspace(width * height), {
    style,
    vertical: true,
    angle: 0,
    boxes,
  });
}

it("derives the two diagonal periods and flat cuts from different screen pitches", () => {
  const style = brush(),
    before = Buffer.from(original.data);
  const screen = required(detect(original, layout, style));
  expect(screen.letters.map((t) => [t.wave.rate, t.flat])).toEqual([
    [0.125, 26],
    [0.125, 26],
  ]);
  expect(style.dry).toBe(0);
  expect(style.flatTail).toBeGreaterThan(0.35);
  expect(detect(pattern([0.155, 0.155]))?.letters[1].wave.rate).toBeCloseTo(
    0.155,
    3,
  );
  expect(original.data.equals(before)).toBe(true);
  const glyph = composeHangul("소", 14)[0];
  function draw(pen: Brush) {
    const mask = new Uint8Array(width * width);
    writePen(
      { mask, w: width, h: width },
      { x: 128, y: 128, w: 210, h: 210 },
      glyph,
      pen,
      1,
    );
    return mask;
  }
  expect(
    Buffer.from(draw(style)).equals(draw({ ...style, flatTail: undefined })),
  ).toBe(false);
});
it("rejects single hatching, mismatched screens, inverted starts and explicit choices", () => {
  const style = brush();
  for (const src of [
    pattern([0.125]),
    pattern([0.125, 0.144]),
    pattern(undefined, "all"),
    pattern(undefined, "lines"),
  ])
    expect(detect(src, layout, style)).toBeUndefined();
  for (const choice of [
    { title: false },
    { vertical: true },
    { text: "한" },
    { brush: { auto: false } },
    { brush: { auto: true, ink: 0, panelGuards: [] } },
    { brush: { auto: true, panelGuards: [{ x: 0, y: 0, w: 9, h: 10 }] } },
  ])
    expect(detect(original, { ...layout, ...choice }, style)).toBeUndefined();
  expect(style).toEqual(brush());
});
it("modulates only opaque stroke interiors of the two new silhouettes", () => {
  const screen = required(detect());
  const layer = new PNG({ width, height }),
    mask = new Uint8Array(width * height);
  for (const y0 of [32, 272])
    for (let y = y0; y < y0 + 190; y++)
      for (let x = 28; x <= 200; x++) {
        const i = y * width + x;
        const pixel = x < 30 ? 250 : 2;
        layer.data.set([pixel, pixel, pixel, 255], 4 * i);
        mask[i] = x < 30 ? 0 : x === 30 ? 184 : 255;
      }
  const frame = palette.frame,
    effects = measureLetteringEffects(original, palette, 1);
  const paint: LetteringMaterial = {
    effects,
    colors: letteringColors(palette, mask, width, frame, layout),
  };
  prepareLetteringFinish(original, palette, 1, paint, layout, {
    frame,
    brush: { vertical: true, engraving: undefined, outline: undefined, screen },
    scale: { x: 1, y: 1 },
    area: frame,
    angle: 0,
    placed: mask,
    coverage: 0.25,
  });
  expect(paint.screen).toBe(screen);
  const prior = Buffer.from(layer.data),
    silhouette = Buffer.from(mask);
  printLetteringFinish(
    layer,
    mask,
    width,
    frame,
    paint,
    new Uint16Array(mask.length),
  );
  let changed = 0,
    errors = 0;
  for (let i = 0; i < mask.length; i++) {
    const k = 4 * i;
    if (layer.data[k + 3] !== prior[k + 3]) errors++;
    if (layer.data[k] === prior[k]) continue;
    changed++;
    const y = Math.floor(i / width);
    if (
      mask[i] !== 255 ||
      i % width <= 31 ||
      i % width >= 200 ||
      (y - 32) % 240 < 38 ||
      layer.data[k] > 190
    )
      errors++;
  }
  expect(changed).toBeGreaterThan(10000);
  expect(errors).toBe(0);
  expect(silhouette.equals(mask)).toBe(true);
  mask.fill(255);
  const before = Buffer.from(layer.data);
  printScreen(layer, mask, width, frame, screen);
  expect(layer.data.equals(before)).toBe(true);
});

it("keeps sharp tails without two matching horizontal faces", () => {
  const src = pattern();
  for (let j = 0; j < 32; j++) {
    const y = 36 + 104 - Math.floor(0.6 * j);
    for (let row = y; row < 36 + 104; row++) {
      const i = row * width + 48 + j;
      src.data.fill(255, 4 * i, 4 * i + 4);
    }
  }
  const style = brush();
  const profile = detect(src, layout, style);
  expect(profile?.letters[0].flat).toBeUndefined();
  expect(profile?.letters[1].flat).toBe(26);
  expect(style).toEqual(brush());
});

it("rejects a featureless paper field or a dark edge", () => {
  const paper = new PNG({ width, height });
  paper.data.fill(255);
  expect(detect(paper)).toBeUndefined();
  const dim = {
    ...palette,
    inks: palette.inks.map((i) => ({ ...i, surround: 0x999999 })),
  };
  expect(
    screenedBrush(original, dim, layout, penWorkspace(width * height), {
      style: brush(),
      vertical: true,
      angle: 0,
      boxes,
    }),
  ).toBeUndefined();
});
it("preserves existing white highlights and skips unmeasurable weak fields", () => {
  const layer = new PNG({ width, height }),
    mask = new Uint8Array(width * height);
  for (const y of [64, 320]) mask.fill(255, y * width, (y + 130) * width);
  layer.data.fill(Buffer.from([3, 3, 3, 255]));
  const band = 4 * (150 * width + 120);
  layer.data.fill(243, band, band + 3);
  const screen = required(detect());
  const before = Buffer.from(layer.data);
  for (const letter of screen.letters) letter.count.fill(0);
  printScreen(layer, mask, width, palette.frame, screen);
  expect(layer.data.equals(before)).toBe(true);
  printScreen(layer, mask, width, palette.frame, required(detect()));
  expect(layer.data[band]).toBe(243);
  expect(layer.data.equals(before)).toBe(false);
});

it("ignores isolated dark specks and a narrow panel rule beside the measured pair", () => {
  const src = pattern();
  for (let y = 20; y <= 490; y++) {
    src.data.fill(255, 4 * (y * width + 5), 4 * (y * width + 35));
    if (y >= 29 && y <= 455)
      src.data.fill(
        Buffer.from([5, 5, 5, 255]),
        4 * (y * width + 10),
        4 * (y * width + 30),
      );
  }
  src.data.set([12, 12, 12, 255], 4 * (465 * width + 22));
  expect(detect(src)).toEqual(detect());
});

it("uses the confirmed syllable gap even when the coda gap is wider", () => {
  const screen = required(detect());
  const run = (ranges: number[][]) => {
    const layer = new PNG({ width, height }),
      mask = new Uint8Array(width * height);
    layer.data.fill(Buffer.from([3, 3, 3, 255]));
    for (const [start, end] of ranges)
      mask.fill(255, start * width, end * width);
    printScreen(layer, mask, width, palette.frame, screen);
    return layer.data;
  };
  const first = run([
    [34, 150],
    [210, 248],
    [265, 450],
  ]);
  const band = (from: number, to: number) =>
    first.filter(
      (v, i) =>
        i % 4 === 0 && i >= from * 4 * width && i < to * 4 * width && v > 3,
    ).length;
  expect(band(210, 248)).toBeGreaterThan(3000);
  expect(band(265, 290)).toBe(0);
  expect(band(360, 450)).toBeGreaterThan(3000);
  const empty = run([]);
  expect(empty.equals(run([[60, 240]]))).toBe(true);
  expect(
    empty.equals(
      run([
        [20, 40],
        [290, 481],
      ]),
    ),
  ).toBe(true);
  expect(empty.equals(run([[32, 480]]))).toBe(true);
});

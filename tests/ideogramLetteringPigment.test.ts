import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import {
  prepareTitleInk,
  type LetteringInk,
} from "../src/main/pipeline/ideogramLetteringPigment";
import { interpolateInk } from "../src/main/pipeline/ideogramLetteringColors";
import {
  finishLetteringLayer,
  prepareLetteringPaint,
  type LetteringPaint,
} from "../src/main/pipeline/ideogramLetteringPaint";
import type { LetteringLayout } from "../src/main/pipeline/ideogramLetteringPlacement";

const size = { width: 416, height: 160 };
const auto = { text: "맑은 하늘", title: true, vertical: false };
const pair = [
  [41, 79, 138],
  [218, 89, 45],
];
const shades = [
  [167, 41, 99],
  [231, 105, 163],
];
const gradient = [
  [99, 66, 37],
  [125, 92, 63],
  [148, 115, 86],
  [170, 137, 108],
];

function box(
  img: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: number[],
) {
  const ink = Buffer.from([...rgb, 255]);
  for (let row = y; row < y + h; row++) {
    const at = (row * img.width + x) * 4;
    img.data.fill(ink, at, at + 4 * w);
  }
}

// The source and template have different strokes on a light, textured stock.
function drawing(tones: number[][], layout: LetteringLayout = auto) {
  const source = new PNG(size),
    template = new PNG(size);
  source.data.fill(255);
  for (let x = 0; x < size.width; x += 2)
    for (const y of [0, size.height - 12])
      box(source, x, y, 1, 12, [124, 180, 231]);
  for (let i = 0; i < 8; i++) {
    const x = 22 + i * 48,
      color = tones[i % tones.length];
    box(source, x, 22, 13, 116, color);
    box(source, x + 13, 57, 23, 13, color);
    box(template, x + 5, 44, 12, 88, [12, 12, 12]);
    box(template, x - 4, 89, 33, 12, [12, 12, 12]);
  }
  const result = prepareLetteringPaint(source, template, layout);
  if (!result) throw new Error("Unmeasured ink");
  return { ...result, source, template };
}

// Separate model silhouette and alternating brush grain. The reply can
// preserve the measured color field or wash it out almost completely.
function reply(paint: LetteringPaint, faithful = false, end = size.width - 20) {
  const model = new PNG(size),
    rgb = new Float64Array(3);
  const { frame: f, colors } = paint;
  for (let y = 30; y < f.h - 30; y++)
    for (let x = 20; x < end; x++) {
      const u = x % 44;
      if (u > 22 && (y < 72 || y > 89)) continue;
      const k = 4 * ((y + f.y) * model.width + x + f.x);
      interpolateInk(colors, (x + 0.5) / f.w, (y + 0.5) / f.h, rgb);
      for (let j = 0; j < 3; j++)
        model.data[k + j] = faithful
          ? Math.round(rgb[j])
          : 95 - j * 10 + (x % 2 ? 6 : -6);
      model.data[k + 3] = u === 22 ? 128 : 255;
    }
  return model;
}

function compare(paint: LetteringPaint, model: PNG) {
  const prior = finishLetteringLayer(model, { ...paint, pigment: undefined });
  const after = finishLetteringLayer(model, paint);
  const { frame: f, colors } = paint;
  const rgb = new Float64Array(3);
  let beforeError = 0,
    afterError = 0,
    edgeChanges = 0,
    grain = 0;
  for (let y = 0; y < f.h; y++)
    for (let x = 0; x < f.w; x++) {
      const i = 4 * ((y + f.y) * model.width + x + f.x),
        k = 4 * (y * f.w + x);
      if (after.data[k + 3] !== prior.data[k + 3]) edgeChanges++;
      if (model.data[i + 3] <= 128) {
        if (after.data.readUInt32LE(k) !== prior.data.readUInt32LE(k))
          edgeChanges++;
        continue;
      }
      if (
        model.data[i - 1] === 255 &&
        x % 2 &&
        after.data[k] - after.data[k - 4] >= 5
      )
        grain++;
      interpolateInk(colors, (x + 0.5) / f.w, (y + 0.5) / f.h, rgb);
      for (let j = 0; j < 3; j++) {
        beforeError += Math.abs(rgb[j] - prior.data[k + j]);
        afterError += Math.abs(rgb[j] - after.data[k + j]);
      }
    }
  expect(edgeChanges).toBe(0);
  expect(grain).toBeGreaterThan(8000);
  expect(afterError).toBeLessThan(0.55 * beforeError);
}

it.each([
  { name: "two different inks", tones: pair },
  { name: "two shades of one hue", tones: shades },
  { name: "a continuous print gradient", tones: gradient },
])(
  "retains the model grain and silhouette when it loses $name",
  ({ tones }) => {
    const d = drawing(tones),
      model = reply(d.paint);
    const original = Buffer.from(model.data),
      guide = Buffer.from(d.guide.data);
    compare(d.paint, model);
    expect(model.data.equals(original)).toBe(true);
    expect(d.guide.data.equals(guide)).toBe(true);
  },
);

it("respects a compatible sampled color and skips unrelated manual ink", () => {
  const sampled = { ...auto, title: false, sampledInk: 0x294f8a };
  const d = drawing(pair, sampled);
  compare(d.paint, reply(d.paint));
  const custom = drawing(pair, { ...sampled, sampledInk: 0x05af13 });
  const manual = drawing(pair, { ...auto, title: false });
  expect(custom.guide.data.equals(d.guide.data)).toBe(true);
  expect(manual.guide.data.equals(d.guide.data)).toBe(true);
  for (const paint of [custom.paint, manual.paint, drawing([pair[0]]).paint]) {
    const model = reply(paint);
    expectUnchanged(model, paint);
  }
});

function expectUnchanged(model: PNG, paint: LetteringPaint) {
  const old = finishLetteringLayer(model, { ...paint, pigment: undefined });
  expect(finishLetteringLayer(model, paint).data.equals(old.data)).toBe(true);
}

it("leaves accurate color, tiny strokes and empty replies alone", () => {
  const { paint } = drawing(pair);
  expectUnchanged(reply(paint, true), paint);
  expectUnchanged(reply(paint, false, 22), paint);
  expectUnchanged(new PNG(size), paint);
});

it("keeps similar tones and broad midtones from becoming two solid inks", () => {
  const close = [pair[0], [101, 79, 138]];
  const main = [145, 33, 81],
    mid = [190, 78, 126],
    pale = [235, 123, 171];
  const broad = [main, main, main, main, mid, mid, pale, pale];
  for (const tones of [close, broad]) {
    const { paint } = drawing(tones);
    expectUnchanged(reply(paint), paint);
  }
});

it("keeps the rim visible where the final mask has opened a gap", () => {
  const { paint } = drawing(pair);
  const model = reply(paint);
  const { frame, colors } = paint;
  const restore = paint.pigment?.(model, frame, false);
  if (!restore) throw new Error("Missing ink correction");
  const x = 47,
    y = 40;
  const k = 4 * ((y + frame.y) * model.width + x + frame.x);
  expect(model.data[k + 3]).toBe(255);
  const rgb = new Float64Array(3);
  interpolateInk(colors, (x + 0.5) / frame.w, (y + 0.5) / frame.h, rgb);
  const rim = new Uint8Array([247, 244, 235, 255]);
  const dst = rim.slice();
  restore(rgb, k, dst, 0, 0);
  expect(dst).toEqual(rim);
  restore(rgb, k, dst, 0, 128);
  expect(dst).toEqual(rim);
  restore(rgb, k, dst, 0, 255);
  expect(dst).not.toEqual(rim);
  expect(dst[3]).toBe(rim[3]);
});

// A model can merge the source colors despite keeping each stroke distinct.
function bars(count = 8) {
  const model = new PNG(size);
  for (let i = 0; i < count; i++)
    box(model, 20 + i * 48, 38, 32, 88, [95, 85, 75]);
  return model;
}

function sampled(ink: number) {
  return {
    ...auto,
    title: false,
    sampledInk: ink,
    brush: { auto: false, ink },
  };
}

function expectSolidBars(tones: number[][], layout: LetteringLayout) {
  const { paint, guide } = drawing(tones, layout);
  const model = bars();
  // A small speck has too few pixels to vote and must retain its old ink.
  box(model, 8, 22, 5, 4, [95, 85, 75]);
  const before = Buffer.from(model.data),
    reference = Buffer.from(guide.data);
  const result = finishLetteringLayer(model, paint);
  const prior = finishLetteringLayer(
    model,
    drawing(tones, {
      ...layout,
      title: false,
      brush: undefined,
      sampledInk: (tones[0][0] << 16) | (tones[0][1] << 8) | tones[0][2],
    }).paint,
  );
  const sample = (img: PNG, x: number, y: number) =>
    img.data.readUInt32BE((y * size.width + x) * 4);
  expect(sample(result, 9, 23)).toBe(sample(prior, 9, 23));
  for (let i = 0; i < 8; i++) {
    const tone = Buffer.from([...tones[i % 2], 255]).readUInt32BE();
    const left = 20 + i * 48;
    for (const x of [left, left + 16, left + 31])
      expect(sample(result, x, 80)).toBe(tone);
    expect(sample(result, left - 1, 80)).toBe(sample(prior, left - 1, 80));
  }
  expect(result.data.equals(prior.data)).toBe(false);
  expect(finishLetteringLayer(model, paint).data.equals(result.data)).toBe(
    true,
  );
  expect(model.data.equals(before)).toBe(true);
  expect(guide.data.equals(reference)).toBe(true);
}

it("restores solid inks across entire generated strokes for automatic and sampled fills", () => {
  expectSolidBars(pair, { ...auto, text: "AB CD" });
  expectSolidBars(shades, sampled(0xa72963));
});

function continuous(
  tones: number[][],
  model: PNG,
  layout: LetteringLayout = auto,
) {
  const { paint } = drawing(tones, layout);
  const legacy = drawing(tones, {
    ...sampled(0xa72963),
    brush: undefined,
  }).paint;
  const result = finishLetteringLayer(model, paint);
  expect(result.data.equals(finishLetteringLayer(model, legacy).data)).toBe(
    true,
  );
}

it("leaves a selected secondary ink and a custom near-match on their existing finish", () => {
  for (const ink of [0xe769a3, 0xa73663])
    continuous(shades, bars(), sampled(ink));
  const custom = drawing(shades, sampled(0x051390)).paint;
  expectUnchanged(bars(), custom);
});

it("leaves spotty color, a rare shade and unbalanced stroke geometry continuous", () => {
  const [main, accent] = shades;
  continuous(
    [...Array<number[]>(5).fill(main), accent, accent, [186, 78, 119]],
    bars(),
  );
  continuous([...Array<number[]>(7).fill(main), accent], bars());
  continuous(shades, bars(4));
  const dots = new PNG(size);
  for (let row = 0; row < 7; row++)
    for (let col = 0; col < 12; col++)
      box(dots, 20 + 31 * col, 15 + 17 * row, 10, 10, [95, 85, 75]);
  continuous(shades, dots);
  const mass = new PNG(size);
  for (let j = 0; j < 7; j++) box(mass, 10, 15 + 17 * j, 14, 10, [95, 85, 75]);
  box(mass, 45, 10, 350, 140, [95, 85, 75]);
  continuous(shades, mass);
});
it("keeps split lettering and displaced balloon lettering outside pigment correction", () => {
  const { source, paint } = drawing(shades);
  const palette = measureLetteringPalette(source);
  if (!palette) throw Error("Missing source palette");
  const target: LetteringInk = {};
  prepareTitleInk(
    palette,
    { ...auto, balloon: { left: 1, bottom: 10 } },
    paint.colors,
    target,
    paint.frame,
  );
  expect(target.pigment).toBeUndefined();
  const [a, b] = pair;
  const split = drawing([a, a, a, a, b, b, b, b]).paint;
  expect(split.colors.split?.axis).toBe("x");
  expect(split.pigment).toBeUndefined();
});

it("does not expand a small accent even when it recurs in both orientations", () => {
  const [main, accent] = shades;
  const { source, template } = drawing([
    ...Array<number[]>(7).fill(main),
    accent,
  ]);
  const x = 22 + 7 * 48 + 13;
  for (const y of [82, 98]) box(source, x, y, 23, 13, accent);
  const d = prepareLetteringPaint(source, template, auto);
  const prior = prepareLetteringPaint(source, template, {
    ...sampled(0xa72963),
    brush: undefined,
  });
  if (!d?.paint.pigment || !prior?.paint.pigment)
    throw Error("Missing source inks");
  const model = bars();
  expect(
    finishLetteringLayer(model, d.paint).data.equals(
      finishLetteringLayer(model, prior.paint).data,
    ),
  ).toBe(true);
});

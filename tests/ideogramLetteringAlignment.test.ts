import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { alignLetteringStrokes } from "../src/main/pipeline/ideogramLetteringAlignment";
import {
  plainHangulContrast,
  visitLetteringCounters,
} from "../src/main/pipeline/ideogramLetteringStroke";
import { estimateLetteringStyle } from "../src/main/pipeline/ideogramLetteringStyle";

// The two upper strokes should be open on the left. A legitimate lower
// counter, a bottom row and a deliberate shift distinguish the model from the guide.
function specimen(
  options: {
    guide?: boolean;
    crossbar?: boolean;
    aperture?: boolean;
    unclosed?: boolean;
    shift?: number;
    short?: boolean;
  } = {},
) {
  const {
    guide = false,
    crossbar,
    aperture,
    unclosed,
    shift = 2,
    short,
  } = options;
  const image = new PNG({ width: 160, height: short ? 160 : 210 });
  if (guide) image.data.fill(255);
  const pen = guide ? [9, 9, 9, 255] : [21, 21, 21, 255];
  const offset = guide ? 0 : shift;
  function bar(x: number, y: number, width: number, height: number) {
    for (let j = y; j < y + height; j++)
      for (let i = x; i < x + width; i++)
        image.data.set(pen, 4 * ((j + offset) * image.width + i));
  }
  bar(28, 24, 102, 10);
  bar(28, 46, 102, 10);
  bar(120, 24, 10, 32);
  if (!guide && !unclosed) bar(28, 24, 6, 32);
  if (guide && crossbar) bar(35, 35, 68, 7);
  if (guide && aperture) {
    bar(28, 24, 6, 32);
    bar(41, 24, 4, 32);
  }
  bar(24, 74, 112, 10);
  bar(73, 76, 12, 20);
  bar(40, 106, 80, 10);
  bar(40, 136, 80, 10);
  bar(40, 106, 10, 40);
  bar(110, 106, 10, 40);
  if (!short) {
    bar(24, 160, 112, 10);
    bar(24, 185, 112, 10);
  }
  return image;
}

function at(x: number, y: number) {
  return (x + y * 160) * 4;
}

it("opens a spurious bridge, preserving model ink and position outside the local repair", () => {
  const guide = specimen({ guide: true });
  const layer = specimen();
  const original = Buffer.from(layer.data),
    originalGuide = Buffer.from(guide.data);
  expect(original[at(31, 40) + 3]).toBe(255);
  alignLetteringStrokes(guide, layer, 246);
  expect([...layer.data.subarray(at(31, 40), at(31, 40) + 4)]).toEqual([
    0, 0, 0, 0,
  ]);
  expect(
    layer.data.subarray(at(0, 106)).equals(original.subarray(at(0, 106))),
  ).toBe(true);
  expect(layer.data[at(70, 122) + 3]).toBe(0);
  expect(guide.data.equals(originalGuide)).toBe(true);
  expect(layer.data[at(49, 171) + 3]).toBe(255);
  expect(guide.data[at(49, 171)]).toBe(255);
});

it("restores a missing crossbar with generated color and never expands beyond both input masks", () => {
  const guide = specimen({ guide: true, crossbar: true });
  const layer = specimen();
  const before = Buffer.from(layer.data);
  const pixel = at(75, 39);
  expect(before[pixel + 3]).toBe(0);
  alignLetteringStrokes(guide, layer, 246);
  expect([...layer.data.subarray(pixel, pixel + 4)]).toEqual([21, 21, 21, 255]);
  let outside = 0,
    delta = 0,
    ink = 0;
  for (let p = 0; p < layer.data.length; p += 4) {
    const value = layer.data[p + 3];
    if (value && !before[p + 3] && guide.data[p] === 255) outside++;
    delta += Math.abs(value - before[p + 3]);
    ink += before[p + 3];
  }
  expect(outside).toBe(0);
  expect(delta).toBeLessThanOrEqual(0.1 * ink);
});

it("keeps a widened counter even when the original aperture overlaps only a small part of it", () => {
  const guide = specimen({ guide: true, aperture: true });
  const layer = specimen();
  const before = Buffer.from(layer.data);
  alignLetteringStrokes(guide, layer, 246);
  expect(layer.data.equals(before)).toBe(true);
});

it("keeps unambiguous models and declines corrections that would replace too much ink", () => {
  for (const [guide, layer] of [
    [specimen({ guide: true }), specimen({ unclosed: true })],
    [specimen({ guide: true }), specimen({ shift: 0 })],
    [specimen({ guide: true }), specimen({ shift: 7 })],
    [
      specimen({ guide: true, crossbar: true, short: true }),
      specimen({ short: true }),
    ],
    [specimen({ guide: true }), new PNG({ width: 160, height: 210 })],
  ]) {
    const before = Buffer.from(layer.data);
    alignLetteringStrokes(guide, layer, 246);
    expect(layer.data.equals(before)).toBe(true);
  }
});

it("does not recolor a model with an accent or a translucent fill", () => {
  for (const translucent of [false, true]) {
    const layer = specimen();
    if (translucent) {
      for (let i = 3; i < layer.data.length; i += 4)
        if (layer.data[i]) layer.data[i] = 216;
    } else layer.data[at(31, 40)] = 254;
    const before = Buffer.from(layer.data);
    alignLetteringStrokes(specimen({ guide: true }), layer, 246);
    expect(layer.data.equals(before)).toBe(true);
  }
});

it("limits the repair to plain high-contrast Hangul on light paper", () => {
  const { stats } = estimateLetteringStyle(specimen({ guide: true }));
  const block = { translatedText: "읽을게." };
  expect(plainHangulContrast(block, stats)).toBe(246);
  expect(
    plainHangulContrast({ translatedText: "Hello!" }, stats),
  ).toBeUndefined();
  expect(
    plainHangulContrast({ ...block, outlineWidthPx: 2 }, stats),
  ).toBeUndefined();
  expect(
    plainHangulContrast({ ...block, textOpacity: 0.5 }, stats),
  ).toBeUndefined();
  expect(
    plainHangulContrast(block, { ...stats, invert: true }),
  ).toBeUndefined();
  expect(
    plainHangulContrast(block, { ...stats, chroma: true }),
  ).toBeUndefined();
  expect(plainHangulContrast(block, { ...stats, noise: 20 })).toBeUndefined();
  expect(
    plainHangulContrast(block, { ...stats, ink: [[20, 80, 4]] }),
  ).toBeUndefined();
  expect(
    plainHangulContrast(block, { ...stats, ink: [[127, 127, 127]] }),
  ).toBeUndefined();
});

it("enumerates four-connected counters separately and excludes white space touching the border", () => {
  const mask = new Uint8Array(7 * 7).fill(1);
  for (const i of [0, 1, 8, 16, 17, 24, 32, 33, 35, 42]) mask[i] = 0;
  const found: number[][] = [];
  visitLetteringCounters(mask, 7, (pixels, n) =>
    found.push([...pixels.subarray(0, n)]),
  );
  expect(found).toEqual([
    [16, 17, 24],
    [32, 33],
  ]);
});

import {
  finishLetteringLayer,
  prepareLetteringPaint,
} from "../src/main/pipeline/ideogramLetteringPaint";
import { letteringDistances } from "../src/main/pipeline/ideogramLetteringEffects";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { letteringLayout } from "../src/main/pipeline/ideogramLetteringGuide";
import {
  titleNumeral,
  printNumeral,
} from "../src/main/pipeline/ideogramLetteringNumeral";
import {
  matchedNumeral,
  numeralShape,
} from "../src/main/pipeline/ideogramLetteringNumeralShape";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const w = 600,
  h = 236,
  size = { width: w, height: h };
const palette = {
  frame: { x: 0, y: 0, w, h },
  inks: [{ width: 21, spread: 0.2, hue: 2 }],
};
const layout = {
  text: "0기념!",
  numbered: true,
  title: true,
  vertical: false,
  brush: { auto: true },
};

function rect(
  dst: Uint8Array,
  x: number,
  y: number,
  width: number,
  height: number,
  value = 255,
) {
  for (let j = y; j < y + height; j++)
    dst.fill(value, j * w + x, j * w + x + width);
}
function frame(
  dst: Uint8Array,
  x: number,
  y: number,
  a: number,
  b: number,
  t: number,
) {
  rect(dst, x, y, a, b);
  rect(dst, x + t, y + t, a - 2 * t, b - 2 * t, 0);
}
function fixture() {
  const src = new PNG(size),
    m = new Uint8Array(w * h),
    placed = m.slice();
  src.data.fill(255);
  frame(m, 45, 27, 114, 179, 21);
  frame(m, 195, 101, 95, 90, 21);
  frame(m, 305, 76, 122, 115, 22);
  rect(m, 470, 63, 24, 97);
  rect(m, 471, 177, 25, 23);
  for (let i = 0; i < m.length; i++) {
    if (!m[i]) continue;
    const x = i % w,
      y = Math.floor(i / w),
      v = Math.round(17 * Math.cos(x / 20) + 17 * Math.sin(y / 15));
    src.data.set([150 + v, 105 + v, 69 + v, 255], 4 * i);
  }
  frame(placed, 32, 49, 87, 144, 16);
  frame(placed, 150, 43, 141, 161, 18);
  frame(placed, 321, 34, 142, 160, 19);
  rect(placed, 510, 34, 17, 120);
  rect(placed, 508, 174, 22, 22);
  return { src, placed };
}

it("checks the same digit, a single terminal mark, the source direction and the automatic title authority", () => {
  const page = makePage();
  const block = {
    ...makeBlock(),
    textRole: "sound" as const,
    translatedText: layout.text,
    sourceText: "０記念！",
    textColor: "#111111",
    autoFitText: true,
  };
  const enabled = (delta: Partial<typeof block>) => {
    const b = { ...block, ...delta };
    return letteringLayout(page, b, b, b.translatedText)?.numbered;
  };
  expect(enabled({})).toBe(true);
  for (const edit of [
    { sourceText: "8記念！" },
    { sourceText: "〇記念！" },
    { sourceText: "0一念!" },
    { sourceText: "01記念！" },
    { sourceText: "０記念" },
    { translatedText: "０기념!!" },
    { translatedText: "0기념?" },
    { confidence: 0.99 },
    { sourceDirection: "vertical" as const },
    { renderDirection: "vertical" as const },
    { rotationDeg: 0.001 },
    { renderBbox: block.bbox },
    { textColor: "#a06846" },
    { bold: true },
    { fontWidthScale: 1.001 },
    { autoFitText: false },
  ])
    expect(enabled(edit)).toBeFalsy();
});

it("keeps the isolated digit and both parts of the exclamation mark while drawing the central letters from each model mask", () => {
  const { src, placed } = fixture(),
    original = Buffer.from(src.data),
    guide = placed.slice();
  const p = titleNumeral(src, palette, layout, placed);
  if (!p) throw Error("title");
  const run = (body: Uint8Array) => {
    const image = new PNG(size);
    expect(printNumeral(image, body, p, new Uint16Array(w * h))).toBe(true);
    return image;
  };
  const first = run(placed);
  const other = placed.slice();
  rect(other, 150, 116, 141, 16);
  const second = run(other);
  expect(first.data.equals(second.data)).toBe(false);
  expect(placed.every((v, i) => v === guide[i])).toBe(true);
  expect(src.data.equals(original)).toBe(true);
  for (const [x, y] of [
    [50, 53],
    [479, 122],
    [476, 193],
  ]) {
    const i = 4 * (y * w + x);
    expect(first.data.subarray(i, i + 4)).toEqual(src.data.subarray(i, i + 4));
    expect(second.data.subarray(i, i + 4)).toEqual(src.data.subarray(i, i + 4));
  }
  expect(first.data[(122 * w + 100) * 4 + 3]).toBe(0);
  expect(first.data[(122 * w + 20) * 4 + 3]).toBe(0);
  expect(first.data.equals(run(placed).data)).toBe(true);
});

it("refuses unconfirmed surfaces and marks that touch, move off-axis or lose a point", () => {
  const { src, placed } = fixture();
  for (const edit of [
    { numbered: false },
    { title: false },
    { vertical: true },
    { balloon: { left: 1, bottom: 1 } },
    { brush: { auto: false } },
    { brush: { auto: true, ink: 0x774411 } },
  ])
    expect(
      titleNumeral(src, palette, { ...layout, ...edit }, placed),
    ).toBeUndefined();
  for (const style of [{ spread: 0 }, { width: 6 }, { hue: -1 }, { hue: 8 }]) {
    const inks = [{ ...palette.inks[0], ...style }];
    expect(
      titleNumeral(src, { ...palette, inks }, layout, placed),
    ).toBeUndefined();
  }
  const changed = (
    x: number,
    y: number,
    dx: number,
    dy: number,
    rgba: number[],
  ) => {
    const m = new PNG(size);
    src.data.copy(m.data);
    for (let i = 0; i < dy; i++)
      for (let j = 0; j < dx; j++) m.data.set(rgba, ((y + i) * w + x + j) * 4);
    return m;
  };
  const ink = [174, 112, 59, 255],
    white = [255, 255, 255, 255];
  for (const m of [
    changed(471, 177, 25, 23, white),
    changed(471, 158, 15, 20, ink),
    changed(496, 177, 21, 23, ink),
    changed(41, 100, 1, 24, [0, 0, 0, 255]),
    changed(44, 100, 1, 1, [0, 0, 0, 255]),
    changed(44, 100, 1, 1, [156, 187, 248, 255]),
    changed(44, 100, 1, 1, [255, 255, 255, 221]),
    changed(158, 117, 49, 10, ink),
    changed(45, 105, 114, 21, ink),
    changed(8, 128, 25, 25, ink),
  ])
    expect(titleNumeral(m, palette, layout, placed)).toBeUndefined();
});

it("rejects model drift and pressure that would join neighboring strokes without touching either buffer", () => {
  const { src, placed } = fixture();
  const p = titleNumeral(src, palette, layout, placed);
  if (!p) throw Error("title");
  const changed = (
    x: number,
    y: number,
    dx: number,
    dy: number,
    v?: number,
  ) => {
    const im = placed.slice();
    rect(im, x, y, dx, dy, v);
    return im;
  };
  const masks = [
    changed(32, 98, 87, 19),
    changed(510, 150, 17, 26),
    changed(508, 174, 22, 22, 0),
    changed(306, 65, 14, 9),
    changed(113, 65, 40, 5),
    changed(173, 65, 25, 108),
  ];
  for (const mask of masks) {
    const layer = new PNG(size),
      before = mask.slice();
    expect(printNumeral(layer, mask, p, new Uint16Array(w * h))).toBe(false);
    expect(layer.data.some(Boolean)).toBe(false);
    expect(mask.every((v, i) => v === before[i])).toBe(true);
  }
  expect(
    printNumeral(
      new PNG({ width: w, height: 100 }),
      placed,
      p,
      new Uint16Array(w * h),
    ),
  ).toBe(false);
});
it("compares two directions of ink distance and the topology of aligned counters, rejecting diagonal splits", () => {
  const m = new Uint8Array(w * h),
    box = { x: 100, y: 30, w: 100, h: 150 };
  frame(m, 100, 30, 100, 150, 15);
  const z = numeralShape(m, w, box);
  rect(m, 100, 98, 100, 14);
  const eight = numeralShape(m, w, box);
  if (!z || !eight) throw Error("shape");
  expect(matchedNumeral(z, z)).toBe(true);
  expect(matchedNumeral(z, eight)).toBe(false);
  rect(m, 115, 45, 70, 120, 0);
  for (let i = 0; i < 70; i++)
    rect(m, 115 + i, 143 - Math.floor(i * 1.42), 1, 21);
  expect(numeralShape(m, w, box)).toBeUndefined();
  expect(numeralShape(m.fill(0), w, box)).toBeUndefined();
});

it("retains model inputs and uses the ordinary finish if the response merges letters", () => {
  const { src, placed } = fixture();
  const shape = new Uint8Array(placed.length);
  for (let i = 0; i < shape.length; i++)
    if (src.data[4 * i] < 230) shape[i] = 255;
  const dist = letteringDistances(shape, w);
  const template = new PNG(size);
  for (let i = 0; i < shape.length; i++) {
    template.data[i * 4 + 3] = placed[i];
    const x = i % w,
      y = Math.floor(i / w);
    if (shape[i]) {
      const v = x > 185 && x < 340 ? 43 : 0;
      src.data.set([150 + v, 105 + v, 69 + v, 255], i * 4);
    } else if (dist[i] > 8 * 12) {
      const tint = 130 + ((x + y) % 9 < 4 ? 65 : 0);
      src.data.set([tint, tint + 30, 225, 255], i * 4);
    }
  }
  const before = prepareLetteringPaint(src, template, {
    ...layout,
    numbered: false,
  });
  const after = prepareLetteringPaint(src, template, layout);
  if (!before || !after) throw Error("placement");
  expect(after.paint.numbered).toBeDefined();
  expect(after.guide.data.equals(before.guide.data)).toBe(true);
  expect(after.stats).toEqual(before.stats);
  expect(after.layer.data.equals(before.layer.data)).toBe(false);
  const model = new PNG(size);
  model.data.fill(255, 4 * (w * 100 + 42), 4 * (w * 100 + 480));
  expect(
    finishLetteringLayer(model, after.paint).data.equals(
      finishLetteringLayer(model, before.paint).data,
    ),
  ).toBe(true);
});

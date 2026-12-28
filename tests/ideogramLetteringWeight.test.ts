import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { chooseTitleFace } from "../src/main/pipeline/ideogramLetteringSerif";
import { titleSpacing } from "../src/main/pipeline/ideogramLetteringSpacing";
import { prepareLetteringPaint } from "../src/main/pipeline/ideogramLetteringPaint";
import {
  easeTitleWeight,
  spread,
  intact,
} from "../src/main/pipeline/ideogramLetteringWeight";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const block = {
  ...makeBlock(),
  textColor: "#111111",
  textRole: "sound" as const,
  autoFitText: true,
  translatedText: "겨울 여행",
};
const page = { ...makePage(), blocks: [block] };
function emblem(depth = 30, inks = 2, rim = 252) {
  const source = new PNG({ width: 768, height: 256 });
  for (let y = 0; y < source.height; y++)
    for (let x = 0; x < source.width; x++) {
      const k = Math.floor(x / 192);
      const a = Math.abs((x % 192) - 96),
        b = Math.abs(y - 128);
      const d = Math.max(
        a - 71,
        b - 91,
        Math.min(71 - depth - a, 91 - depth - b),
      );
      const s = ((x * 71) ^ (y * 53)) & 127;
      const alt = inks === 2 ? k === 1 || k === 2 : inks === 3 && k > 1;
      const tone =
        d > 0
          ? d < 12
            ? [rim, rim, rim]
            : [30 + s, 42 + s, 63 + s]
          : alt
            ? [34, 98, 241]
            : [91, 1, 194];
      source.data.set([...tone, 255], 4 * (x + y * source.width));
    }
  return source;
}
it("uses a heavy specimen only on a large automatic two-tone print with a bright keyline", () => {
  const source = emblem(),
    original = Buffer.from(source.data);
  const face = chooseTitleFace(page, block, source, "current");
  expect(face?.heavy).toBe(true);
  expect(face?.specimen).toEqual({ ...block, fontFamily: "black-han-sans" });
  expect(source.data.equals(original)).toBe(true);
  expect(block.fontFamily).toBeUndefined();
  for (const src of [
    emblem(12),
    emblem(30, 1),
    emblem(30, 3),
    emblem(30, 2, 161),
  ])
    expect(chooseTitleFace(page, block, src, "current")?.heavy).toBeUndefined();
  expect(chooseTitleFace(page, block, source, "myeongjo-bold")).toBeUndefined();
  for (const override of [
    { fontFamily: "black-han-sans" },
    { fontWeight: 700 as const },
    { fontSizeIntent: "manual" as const },
    { bold: true },
    { textRole: "ordinary" as const },
    { textColor: "#fa1123" },
    { rotationDeg: 3 },
    { letterSpacing: 1 },
    { translatedText: "눈꽃 예보" },
    { translatedText: "겨울\n여행" },
    { sourceDirection: "vertical" as const },
    { outlineWidthPx: 0 },
  ])
    expect(
      chooseTitleFace(page, { ...block, ...override }, source, "current")
        ?.heavy,
    ).toBeUndefined();
});
const w = 200,
  area = { x: 12, y: 10, w: 160, h: 202 };
function letter(dx = 0) {
  const a = new Uint8Array(w * 224);
  function bar(x: number, y: number, b: number, d: number, v = 255) {
    for (let j = y; j < y + d; j++)
      a.fill(v, j * w + x + dx, j * w + x + dx + b);
  }
  bar(16, 12, 94, 119);
  bar(56, 52, 14, 39, 0);
  bar(122, 12, 40, 119);
  bar(101, 33, 42, 30);
  bar(101, 80, 42, 30);
  bar(21, 140, 141, 70);
  bar(57, 170, 69, 10, 0);
  return a;
}
const layout = { title: true, text: "역", vertical: false };
function handler() {
  const adjust = titleSpacing(layout, area, true);
  if (!adjust) throw new Error("Missing automatic heavy spacing");
  return adjust;
}
function mass(a: Uint8Array) {
  let sum = 0;
  for (const p of a) sum += p;
  return sum;
}
it("retains the round counter and both flat tips independently on a shifted model mask", () => {
  const apply = handler(),
    guide = letter(),
    model = letter(2);
  const original = model.slice();
  apply(model, w, true);
  expect(model).toEqual(original);
  apply(guide, w, false);
  apply(model, w, true);
  const ratio = mass(model) / mass(original);
  expect(ratio).toBeGreaterThan(0.7);
  expect(ratio).toBeLessThan(0.85);
  expect(model.some((v, i) => v > original[i])).toBe(false);
  for (const y of [50, 88]) {
    const at = (x: number) => model[y * w + x + 2];
    expect(at(72)).toBe(0);
    expect(at(100)).toBe(255);
    expect(at(109)).toBe(0);
    expect(at(116)).toBe(255);
    expect(at(132)).toBe(255);
  }
  expect(model[73 * w + 118]).toBe(0);
  const once = model.slice();
  apply(model, w, true);
  expect(model).toEqual(once);
});
it("vetoes displaced replies, incomplete branch evidence and fragile shapes", () => {
  const apply = handler(),
    shifted = letter(34),
    saved = shifted.slice();
  apply(letter(), w, false);
  apply(shifted, w, true);
  expect(shifted).toEqual(saved);
  const unpaired = letter();
  for (let y = 33; y < 63; y++) unpaired.fill(0, y * w + 110, y * w + 122);
  const plain = unpaired.slice();
  easeTitleWeight(plain, w, area);
  apply(unpaired, w, true);
  expect(unpaired).toEqual(plain);
  const fragile = letter();
  for (let y = 12; y < 131; y++) fragile.fill(0, y * w + 19, y * w + 29);
  const before = fragile.slice();
  expect(easeTitleWeight(fragile, w, area)).toBeUndefined();
  expect(fragile).toEqual(before);
  expect(titleSpacing(layout, area)).toBeUndefined();
  expect(titleSpacing({ ...layout, title: false }, area, true)).toBeUndefined();
  expect(
    titleSpacing({ ...layout, vertical: true }, area, true),
  ).toBeUndefined();
  expect(
    prepareLetteringPaint(
      emblem(),
      new PNG({ width: 200, height: 224 }),
      layout,
      undefined,
      { heavy: true },
    ),
  ).toBeUndefined();
});
it("keeps the serif pressure axes and counter checks unchanged after extraction", () => {
  const width = 60,
    mask = new Uint8Array(width * 36);
  for (let y = 8; y < 28; y++) {
    mask.fill(255, y * width + 8, y * width + 22);
    mask.fill(255, y * width + 34, y * width + 51);
  }
  const reduced = spread(mask, width, [1, 2], 30, false);
  const result = spread(reduced, width, [1, 2], 30, true);
  const expected = new Uint8Array(mask.length);
  for (let y = 9; y < 27; y++)
    expected.fill(255, y * width + 7, y * width + 23);
  for (let y = 10; y < 26; y++)
    expected.fill(255, y * width + 32, y * width + 53);
  expect(result).toEqual(expected);
  const scratch = new Uint8Array(mask.length * 4);
  expect(intact(mask, result, width, scratch)).toBe(true);
  for (let y = 13; y < 19; y++) result.fill(0, y * width + 11, y * width + 17);
  expect(intact(mask, result, width, scratch)).toBe(false);
});
it("keeps the model reference identical when fitting the visible weight of one specimen", () => {
  const source = emblem(),
    template = new PNG({ width: 768, height: 256 });
  for (let i = 0; i < source.data.length; i += 4) {
    if (source.data[i + 2] > 180 && source.data[i + 1] < 120)
      template.data[i + 3] = 255;
  }
  const style = { title: true, text: block.translatedText, vertical: false };
  const face = chooseTitleFace(page, block, source, "current");
  const plain = prepareLetteringPaint(source, template, style);
  const automatic = prepareLetteringPaint(
    source,
    template,
    style,
    undefined,
    face,
  );
  if (!plain || !automatic) throw new Error("Missing printed title");
  expect(automatic.paint.heavy).toBe(true);
  expect(automatic.guide.data.equals(plain.guide.data)).toBe(true);
  expect(automatic.layer.data.equals(plain.layer.data)).toBe(false);
  expect(plain.paint.spacing).toBeUndefined();
  expect(automatic.stats.area).toEqual(plain.stats.area);
});

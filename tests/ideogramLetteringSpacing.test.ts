import { PNG } from "pngjs";
import { letteringColors } from "../src/main/pipeline/ideogramLetteringColors";
import { letteringLayout } from "../src/main/pipeline/ideogramLetteringGuide";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import {
  prepareTitleInk,
  type LetteringInk,
} from "../src/main/pipeline/ideogramLetteringPigment";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import { expect, it } from "vitest";
import { titleSpacing } from "../src/main/pipeline/ideogramLetteringSpacing";
import { visitLetteringCounters } from "../src/main/pipeline/ideogramLetteringStroke";
const w = 128,
  h = 160,
  area = { x: 10, y: 10, w: 100, h: 128 };
function box(
  a: Uint8Array,
  x: number,
  y: number,
  width: number,
  height: number,
  value = 255,
) {
  for (let j = y; j < y + height; j++)
    a.fill(value, j * w + x, j * w + x + width);
}
function doubled(shift = 0) {
  const a = new Uint8Array(w * h);
  box(a, 10 + shift, 12, 60, 60);
  box(a, 33 + shift, 34, 10, 16, 0);
  box(a, 61 + shift, 34, 9, 16, 0);
  box(a, 77 + shift, 10, 18, 64);
  box(a, 13 + shift, 83, 82, 12);
  return a;
}
function joined() {
  const a = new Uint8Array(w * h);
  for (let y = 10; y < 130; y++)
    for (let x = 10; x < 70; x++) {
      const inRing = (width: number, height: number) =>
        ((x + 0.5 - 38) / width) ** 2 + ((y + 0.5 - 68) / height) ** 2 < 1;
      if (inRing(24, 32) && !inRing(12, 21)) a[y * w + x] = 255;
    }
  box(a, 70, 16, 12, 118);
  box(a, 88, 10, 12, 128);
  box(a, 54, 42, 18, 10);
  box(a, 54, 83, 18, 10);
  return a;
}
function holes(a: Uint8Array) {
  let n = 0;
  visitLetteringCounters(
    a.map((v) => Number(v >= 128)),
    w,
    () => {
      n++;
    },
  );
  return n;
}
function spacing(text: string) {
  const result = titleSpacing({ text, vertical: false, title: true }, area);
  if (!result) throw new Error("Missing title spacing");
  return result;
}
it("opens joined horizontal bars on the guide and measures a shifted reply independently", () => {
  const process = spacing("땀");
  const g = doubled(),
    m = doubled(3);
  expect(holes(g)).toBe(1);
  process(m, w, true);
  expect(m).toEqual(doubled(3));
  process(g, w, false);
  process(m, w, true);
  expect(holes(g)).toBe(0);
  expect(holes(m)).toBe(0);
  expect(g[20 * w + 42]).toBe(0);
  expect(m[20 * w + 45]).toBe(0);
  expect(m[20 * w + 42]).toBe(255);
  const before = m.slice();
  process(m, w, true);
  expect(m).toEqual(before);
  const far = doubled(11);
  process(far, w, true);
  expect(far).toEqual(doubled(11));
});
it("retains both short branches and the round initial on a double-stemmed vowel", () => {
  const process = spacing("예"),
    g = joined(),
    m = joined();
  expect(holes(g)).toBe(2);
  process(g, w, false);
  process(m, w, true);
  for (const a of [g, m]) {
    expect(holes(a)).toBe(1);
    expect(a[w * 68 + 58]).toBe(255);
    for (const y of [47, 88]) {
      expect(a[y * w + 62]).toBe(255);
      expect(a[y * w + 66]).toBe(255);
    }
  }
  expect(g).toEqual(m);
});
it("does not cut a closed consonant, already separated strokes, a single branch or a shifted counter", () => {
  const process = spacing("딴");
  const closed = doubled();
  box(closed, 61, 34, 9, 16);
  const before = closed.slice();
  process(closed, w, false);
  expect(closed).toEqual(before);
  const ordinary = doubled();
  process(ordinary, w, true);
  expect(ordinary).toEqual(doubled());
  const open = doubled();
  box(open, 42, 12, 4, 60, 0);
  const snapshot = open.slice();
  process(open, w, false);
  expect(open).toEqual(snapshot);
  const one = joined();
  box(one, 54, 42, 16, 10, 0);
  const original = one.slice();
  spacing("예")(one, w, false);
  expect(one).toEqual(original);
  for (const text of ["에", "포로", "말", "떡\n예", "따! 예"]) {
    expect(
      titleSpacing({ text, vertical: false, title: true }, area),
    ).toBeUndefined();
  }
  expect(titleSpacing({ text: "땅", vertical: true }, area)).toBeUndefined();
  expect(
    titleSpacing({ text: "딴", vertical: false }, { ...area, w: 37 }),
  ).toBeUndefined();
});
function sourceInk() {
  const source = new PNG({ width: 420, height: 150 });
  source.data.fill(255);
  for (let y = 0; y < 150; y++) {
    if (y < 15 || y >= 135)
      for (let j = 0; j < 420; j += 2)
        source.data.writeUInt32BE(0x89aacdff, (y * 420 + j) * 4);
    if (y < 20 || y >= 130) continue;
    for (let i = 0; i < 8; i++) {
      const start = (y * 420 + i * 50 + 20) * 4;
      source.data.fill(
        Buffer.from([42, 70, 147, 255]),
        start,
        start + 4 * (y >= 70 && y < 90 ? 38 : 18),
      );
    }
  }
  const palette = measureLetteringPalette(source);
  if (!palette) throw new Error("Missing source strokes");
  return palette;
}
it("uses a measured legacy print only with matching ink and an unmodified built-in face", () => {
  const palette = sourceInk();
  function plan(fontFamily: string, textColor: string, italic = false) {
    const block = {
      ...makeBlock(),
      textRole: "sound" as const,
      translatedText: "딴",
      outlineWidthPx: 0,
      textColor,
      fontFamily,
      italic,
    };
    const layout = letteringLayout(
      makePage(),
      block,
      block,
      block.translatedText,
    );
    if (!layout) throw new Error("Missing layout");
    const paint: LetteringInk = {};
    const colors = letteringColors(
      palette,
      new Uint8Array(420 * 150),
      420,
      palette.frame,
      layout,
    );
    prepareTitleInk(palette, layout, colors, paint, area);
    return paint.spacing;
  }
  expect(plan("black-han-sans", "#2a4693")).toBeDefined();
  expect(plan("black-han-sans", "#2a4693", true)).toBeUndefined();
  expect(plan("custom", "#2a4693")).toBeUndefined();
  expect(plan("black-han-sans", "#900020")).toBeUndefined();
});

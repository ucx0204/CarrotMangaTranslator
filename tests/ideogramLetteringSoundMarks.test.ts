import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { soundMarks } from "../src/main/pipeline/ideogramLetteringSoundMarks";
import type { SoundCell } from "../src/main/pipeline/ideogramLetteringSoundLayout";
function page(width = 352, height = 160) {
  const p = new PNG({ width, height });
  p.data.fill(255);
  return p;
}
function stroke(p: PNG, x: number, y: number, w: number, h: number) {
  for (let j = y; j < y + h; j++)
    p.data.fill(
      Buffer.from([0, 0, 0, 255]),
      4 * (j * p.width + x),
      4 * (j * p.width + x + w),
    );
}
const a = { x: 18, y: 15, w: 145, h: 118 },
  b = { x: 190, y: 26, w: 120, h: 106 };
function tryDash(
  p: PNG,
  cells: SoundCell[] = [a, b],
  source = "キー",
  clean = page(),
) {
  return soundMarks(p, clean, source, "째—", p, cells);
}
it("uses only the erased long stroke, with its slope, width and tips", () => {
  const p = page();
  stroke(p, 20, 10, 10, 100);
  stroke(p, 255, 106, 45, 11);
  for (let x = 0; x < 145; x++)
    stroke(p, x + 178, 37 + Math.floor(x * 0.27), 1, x < 40 ? 4 : 10);
  const clean = page();
  stroke(clean, 255, 106, 45, 11);
  const m = tryDash(p, [a, b], "キー", clean);
  assert(m);
  expect(m.layout).toHaveLength(1);
  expect(m.to).toMatchObject({ x: 178, y: 37, w: 145 });
  expect(m.to.h).toBeGreaterThan(38);
  expect(m.sheet.data.filter((v, i) => i % 4 === 3 && v > 0)).toHaveLength(
    40 * 4 + 105 * 10,
  );
  expect(tryDash(p, [a, b], "キ")).toBeUndefined();
  expect(tryDash(p, [a])).toBeUndefined();
  expect(tryDash(p, [a, b], "キー", p)).toBeUndefined();
  expect(tryDash(p, [a, b], "キー", page(331))).toBeUndefined();
  expect(tryDash(p, [a, b], "キー", page(352, 139))).toBeUndefined();
  expect(tryDash(p, [{ ...a, w: 310 }, b])).toBeUndefined();
});
it("reserves space for an upright mark and rejects parallel page rules and clipped ends", () => {
  const p = page(152, 361),
    clean = page(152, 361);
  const layout = [
    { x: 35, y: 12, w: 75, h: 75 },
    { x: 30, y: 95, w: 80, h: 65 },
    b,
  ];
  const read = () => soundMarks(p, clean, "はー", "하아—", p, layout);
  stroke(p, 45, 28, 58, 32);
  stroke(p, 79, 185, 7, 143);
  const mark = read();
  assert(mark);
  expect(mark.to).toEqual({ x: 79, y: 185, w: 7, h: 143 });
  expect(mark.layout).toHaveLength(2);
  stroke(p, 51, 185, 8, 146);
  expect(read()).toBeUndefined();
  const clipped = page();
  stroke(clipped, 184, 35, 166, 10);
  expect(tryDash(clipped)).toBeUndefined();
});
function bangs() {
  const p = page();
  for (const x of [233, 286]) {
    for (let i = 0; i < 70; i++)
      stroke(p, x + Math.floor((69 - i) * 0.45), 26 + i, 14, 1);
    stroke(p, x - 9, 106, 14, 12);
  }
  return p;
}
it("matches both slanted stems and dots even when a dot sits on dark ink", () => {
  const p = bangs(),
    clean = page();
  stroke(clean, 224, 106, 14, 12);
  const measure = (bg: PNG, src = "バッ！！") =>
    soundMarks(p, bg, src, "홱!!", p, [a, b, b]);
  const marks = measure(clean);
  assert(marks);
  expect(marks.layout.length).toBe(1);
  expect(marks.to.x).toBe(224);
  expect(marks.to.h).toBe(92);
  expect(measure(clean, "バッ!")).toBeUndefined();
  expect(measure(p)).toBeUndefined();
  stroke(p, 293, 70, 24, 47);
  expect(measure(clean)).toBeUndefined();
});
it("cannot emit extra detached artwork or use a slash instead of a true mark", () => {
  const p = page();
  stroke(p, 225, 13, 15, 82);
  stroke(p, 268, 115, 9, 9);
  stroke(p, 202, 137, 119, 11);
  expect(soundMarks(p, page(), "はっ!", "앗!", p, [a, b])).toBeUndefined();
  stroke(p, 225, 111, 14, 13);
  const found = soundMarks(p, page(), "はっ!", "앗!", p, [a, b]);
  assert(found);
  expect(found.to.w).toBe(15);
});

it("registers an already visible vowel tip at the edge without expanding the source selection", () => {
  const p = page(),
    clean = page();
  stroke(p, 38, 53, 21, 53);
  stroke(p, 116, 44, 27, 73);
  stroke(p, 278, 49, 70, 7);
  stroke(clean, 316, 49, 32, 7);
  const cells = [{ ...a, w: 73 }, { ...b, x: 101, w: 74 }, b];
  const measure = (paper = clean, source = "フウー", target = "후우—") =>
    soundMarks(p, paper, source, target, p, cells);
  const partial = measure();
  assert(partial);
  expect(partial.to.y).toBe(49);
  expect(partial.to.x + partial.to.w).toBeLessThan(p.width);
  expect(partial.layout).toHaveLength(2);
  expect(measure(page())).toBeUndefined();
  expect(measure(p)).toBeUndefined();
  expect(measure(clean, "フーア")).toBeUndefined();
  expect(measure(clean, "ウッ!", "후우!")).toBeUndefined();
  stroke(clean, 278, 49, 70, 7);
  expect(measure()?.to).toEqual(partial.to);
  // Nearby ink can be a panel border or a speed line, not part of a vowel.
  stroke(p, 312, 38, 36, 7);
  expect(measure()).toBeUndefined();
  stroke(p, 278, 106, 70, 7);
  expect(measure()).toBeUndefined();
});

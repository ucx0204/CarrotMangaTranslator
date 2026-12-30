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

function hollowStroke(
  src: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  thickness = 3,
) {
  stroke(src, x, y, w, thickness);
  stroke(src, x, y + h - thickness, w, thickness);
  stroke(src, x, y, thickness, h);
  stroke(src, x + w - thickness, y, thickness, h);
}
it("fills only the measured interior, across dots, between the two Hangul syllables", () => {
  const p = page(),
    clean = page();
  const left = { ...a, w: 90 },
    slot = { ...a, x: 120, w: 111, h: 14, stretch: true },
    right = { ...b, x: 248, w: 80 };
  const cells = [left, slot, right];
  // A screened dash with one dot. The dot is gone on the positive ink sheet.
  hollowStroke(p, 103, 63, 144, 20);
  stroke(p, 168, 71, 3, 3);
  const result = soundMarks(p, clean, "ドーン", "두ー둥", p, cells);
  assert(result);
  expect(result.index).toBe(1);
  expect(result.layout).toEqual(cells);
  expect(result.to).toEqual({ x: 120, y: 66, w: 111, h: 14 });
  expect(result.sheet.data.filter((v, i) => i % 4 === 3 && v)).toHaveLength(
    138 * 14,
  );
  expect(result.sheet.data.every((v, i) => i % 4 === 3 || v === 0)).toBe(true);
  expect(soundMarks(p, p, "ドーン", "두ー둥", p, cells)).toBeUndefined();
  expect(soundMarks(p, clean, "ドン", "두ー둥", p, cells)).toBeUndefined();
  const close = [left, { ...slot, stretch: false }, { ...right, x: 160 }];
  expect(soundMarks(p, clean, "ドーン", "두—둥", p, close)).toBeUndefined();
  const open = [left, { ...slot, stretch: false }, right];
  const m = soundMarks(p, clean, "ドーン", "두―둥", p, open);
  assert(m);
  expect(m.to.x).toBeGreaterThan(left.x + left.w);
  expect(m.to.x + m.to.w).toBeLessThan(right.x);
  hollowStroke(p, 105, 91, 144, 19);
  expect(soundMarks(p, clean, "ドーン", "두ー둥", p, cells)).toBeUndefined();
});
it("keeps the long hollow stroke below the text and protects parallel panel lines", () => {
  const p = page(152, 361),
    clean = page(152, 361);
  const layout = [
    { x: 10, y: 21, w: 126, h: 67 },
    { x: 10, y: 95, w: 126, h: 62 },
    b,
  ];
  const read = () => soundMarks(p, clean, "ジー", "빤히ー", p, layout, true);
  hollowStroke(p, 56, 169, 20, 175);
  const mark = read();
  assert(mark);
  expect(mark.index).toBe(2);
  expect(mark.layout).toHaveLength(2);
  expect(mark.to).toMatchObject({ x: 59, w: 14, h: 169, y: 172 });
  const last = mark.layout[1];
  expect(last.y + last.h).toBeLessThan(mark.to.y);
  hollowStroke(clean, 56, 169, 20, 175);
  expect(read()).toBeUndefined();
  const other = page(152, 361);
  hollowStroke(other, 3, 169, 16, 175);
  expect(
    soundMarks(other, page(152, 361), "ジー", "빤히ー", other, layout, true),
  ).toBeUndefined();
});
it("uses a diagonal brush ending at the cut only with cleared letters and a dense erased taper", () => {
  const p = page(),
    clean = page();
  const cells = [{ ...a, w: 76 }, { ...b, x: 110, w: 75 }, b];
  const read = (bg = clean) => soundMarks(p, bg, "ばぁー", "콰아ー", p, cells);
  for (let x = 248; x < 351; x++)
    stroke(p, x, 80 - Math.floor((x - 248) * 0.37), 1, 11);
  expect(read()).toBeUndefined();
  stroke(p, 25, 32, 13, 80);
  stroke(p, 120, 28, 14, 91);
  const m = read();
  assert(m);
  expect(m.layout).toHaveLength(2);
  expect(m.to.h).toBeGreaterThan(40);
  expect(m.to.x + m.to.w).toBeLessThan(p.width);
  stroke(p, 351, 42, 1, 11);
  expect(read()).toBeUndefined();
  for (let j = 40; j < 55; j++)
    p.data.fill(255, 4 * (j * p.width + 351), 4 * ((j + 1) * p.width));
  for (let x = 248; x < 351; x++)
    stroke(clean, x, 80 - Math.floor((x - 248) * 0.37), 1, 11);
  expect(read()).toBeUndefined();
});
it("leaves clipped rules, pale artwork and impossible letter clearances alone", () => {
  const p = page(),
    bg = page();
  stroke(p, 189, 1, 141, 9);
  expect(tryDash(p)).toBeUndefined();
  const near = page();
  hollowStroke(near, 167, 52, 170, 20);
  const blocked = [{ ...a, w: 282 }, b];
  expect(
    soundMarks(near, bg, "ジー", "짠ー", near, blocked, true),
  ).toBeUndefined();
  expect(
    soundMarks(
      near,
      bg,
      "ジー",
      "짠ー",
      { width: 252, height: 154 },
      [a, b],
      true,
    ),
  ).toBeUndefined();
  const slashes = page(),
    cells = [{ ...a, w: 77 }, { ...b, x: 110, w: 72 }, b];
  for (let x = 248; x < 351; x++) {
    const y = 80 - Math.floor((x - 248) * 0.36);
    stroke(slashes, x, y, 1, x > 274 && x < 279 ? 13 : 3);
    stroke(slashes, x, y + 11, 1, 2);
  }
  stroke(slashes, 40, 20, 16, 83);
  stroke(slashes, 115, 36, 14, 71);
  expect(soundMarks(slashes, bg, "ガアー", "우와ー", p, cells)).toBeUndefined();
});
it("discards a diagonal across the whole row and a thin frame with a broad side branch", () => {
  const p = page(),
    cells = [a, b];
  for (let x = 189; x <= 325; x++) {
    const y = 37 + Math.floor((x - 189) * 0.484);
    const cap = x < 192 || x > 322;
    stroke(p, x, y, 1, cap ? 18 : 3);
    stroke(p, x, y + 16, 1, 3);
  }
  expect(soundMarks(p, page(), "ジー", "쭉ー", p, cells, true)).toBeUndefined();
  const q = page();
  hollowStroke(q, 172, 82, 148, 16);
  stroke(q, 252, 39, 3, 46);
  stroke(q, 262, 39, 3, 46);
  stroke(q, 252, 39, 13, 3);
  for (let y = 82; y < 85; y++)
    q.data.fill(255, 4 * (y * q.width + 255), 4 * (y * q.width + 262));
  expect(soundMarks(q, page(), "ジー", "쭉ー", q, cells, true)).toBeUndefined();
});

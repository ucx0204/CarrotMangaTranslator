import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { measurePrintedBrush } from "../src/main/pipeline/ideogramLetteringBrush";
import { badgeTitle } from "../src/main/pipeline/ideogramLetteringTitleBadges";
import { titleColumns } from "../src/main/pipeline/ideogramLetteringColumns";

function paper(width = 600, height = 264) {
  const output = new PNG({ width, height });
  output.data.fill(255);
  return output;
}
function box(
  src: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  value: number,
) {
  for (let j = y; j < y + h; j++) {
    const k = 4 * (src.width * j + x);
    src.data.fill(Buffer.from([value, value, value, 255]), k, k + 4 * w);
  }
}
function chain(src: PNG, top: number, linked: boolean, reverse: boolean) {
  if (linked) box(src, 376, top + 22, 112, 4, 63);
  for (let i = 0; i < 3; i++) {
    const cx = 376 + 56 * i;
    for (let y = 0; y < 48; y++) {
      for (let x = -24; x < 24; x++) {
        if (Math.hypot(x + 0.5, y - 23.5) < 24)
          src.data.set([63, 63, 63, 255], (src.width * (top + y) + cx + x) * 4);
      }
    }
    if (reverse) {
      box(src, cx - 3, top + 8, 6, 32, 255);
      box(src, cx - 16, top + 20, 32, 8, 255);
    }
  }
}
function specimen(linked = true, reverse = true) {
  const src = paper();
  box(src, 66, 30, 220, 78, 42);
  box(src, 32, 151, 519, 91, 77);
  chain(src, 49, linked, reverse);
  return src;
}
const text = "바람 속에서 걷는 우리들";
it.each([true, false])(
  "rebuilds reverse medallions in their measured row and keeps the gaps and joins distinct, linked=%s",
  (linked) => {
    const src = specimen(linked),
      clean = paper();
    const plan = titleColumns(src, text, "風", src, src, clean);
    assert(plan);
    expect(plan.arrangement).toContain("circular");
    expect(plan.keepText).toBe(true);
    expect(plan.cells).toHaveLength(10);
    const centers = plan.cells
      .slice(2, 5)
      .map((b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 }));
    expect(centers[0].y).toBeCloseTo(73);
    expect(centers[2].x).toBeCloseTo(485, 0);
    const mask = new PNG({ width: src.width, height: src.height });
    for (const dot of centers)
      box(mask, Math.floor(dot.x) - 4, Math.floor(dot.y) - 8, 8, 16, 0);
    const layer = plan.display(mask);
    const pixel = (x: number, y: number) => {
      const index = 4 * (y * layer.width + Math.floor(x));
      return [...layer.data.subarray(index, index + 4)];
    };
    expect(pixel(centers[1].x, 73)).toEqual([255, 255, 255, 255]);
    expect(pixel(centers[1].x + 12, 73)).toEqual([63, 63, 63, 255]);
    expect(pixel(centers[1].x - 27, 73)[3]).toBe(linked ? 255 : 0);
    expect(pixel(centers[0].x - 20, 53)[3]).toBe(0);
    expect(pixel(0, 0)[3]).toBe(0);
    const large = plan.display(new PNG({ width: 1200, height: 528 }), src);
    expect(large.data[(146 * 1200 + 864) * 4 + 3]).toBe(255);
  },
);
it("does not promote preserved artwork, plain discs, mixed shapes, an explicit face or an unmatched word", () => {
  const src = specimen(),
    clean = paper();
  expect(badgeTitle(src, src, text, src)).toBeUndefined();
  expect(badgeTitle(specimen(true, false), clean, text, src)).toBeUndefined();
  expect(badgeTitle(src, clean, "봄", src)).toBeUndefined();
  expect(badgeTitle(src, clean, "the sky", src)).toBeUndefined();
  expect(badgeTitle(paper(256, 352), clean, text, src)).toBeUndefined();
  expect(
    titleColumns(src, text, "風", src, src, clean, false)?.arrangement,
  ).not.toContain("circular");
  const lone = paper();
  chain(lone, 48, true, true);
  expect(badgeTitle(lone, clean, text, src)).toBeUndefined();
  chain(lone, 135, true, true);
  expect(badgeTitle(lone, clean, text, src)).toBeUndefined();
  const boxy = paper();
  box(boxy, 68, 58, 173, 50, 22);
  box(boxy, 80, 69, 152, 23, 255);
  expect(badgeTitle(boxy, clean, text, src)).toBeUndefined();
});
it.each([true, false])(
  "keeps the existing circles transparent and centers new letters on cleared badges, linked=%s",
  (linked) => {
    const src = specimen(linked),
      clean = paper();
    chain(clean, 49, linked, false);
    const plan = badgeTitle(src, clean, text, src);
    assert(plan);
    const discs = plan.cells.slice(2, 5);
    expect(discs.map((c) => Math.round(c.x + c.w / 2))).toEqual([
      376, 432, 488,
    ]);
    expect(discs.every((c) => c.fontFamily === "seoul-namsan")).toBe(true);
    expect(plan.cells[0].fontFamily).toBeUndefined();
    const layer = plan.display(
      new PNG({ width: src.width, height: src.height }),
    );
    expect(layer.data.some(Boolean)).toBe(false);
    // White lettering left in even one emblem is not a clean background.
    box(clean, 429, 60, 6, 25, 255);
    expect(badgeTitle(src, clean, text, src)).toBeUndefined();
  },
);

it.each([65, 98, 121, 126])(
  "uses an inset shadow only on repeated darker lower edges, rim %i",
  (rim) => {
    const src = paper(),
      clean = paper();
    for (const [x, y] of [
      [30, 36],
      [95, 40],
      [172, 35],
      [240, 44],
      [30, 149],
      [120, 150],
      [214, 163],
      [302, 168],
      [397, 152],
      [487, 151],
    ]) {
      // Two joined strokes with the same rim along the bottom and right.
      box(src, x, y, 58, 17, 98);
      box(src, x + 55, y, 3, 17, rim);
      box(src, x, y + 14, 58, 3, rim);
      box(src, x + 20, y, 17, 71, 98);
      box(src, x + 34, y, 3, 71, rim);
      box(src, x + 20, y + 68, 17, 3, rim);
    }
    chain(src, 49, true, true);
    chain(clean, 49, true, false);
    const plan = badgeTitle(src, clean, text, src);
    assert(plan);
    expect(plan.fontFamily).toBe("chosun-gungseo");
    const mask = new PNG({ width: src.width, height: src.height });
    for (const c of plan.cells)
      box(
        mask,
        Math.floor(c.x + c.w / 2) - 6,
        Math.floor(c.y + c.h / 2) - 6,
        12,
        12,
        0,
      );
    const layer = plan.display(mask);
    const value = (n: number, d = 0) => {
      const c = plan.cells[n],
        x = Math.floor(c.x + c.w / 2) + d,
        y = Math.floor(c.y + c.h / 2) + d;
      return layer.data[4 * (x + layer.width * y) + 1];
    };
    if (rim < 98) expect(value(0, 5)).toBeLessThan(value(0));
    else expect(value(0, 5)).toBe(value(0));
    expect(value(2, 5)).toBe(255);
  },
);

it("ignores plain paper, noisy brushwork and an isolated rim without a second axis", () => {
  const src = paper();
  expect(measurePrintedBrush(src, [])).toBeUndefined();
  const group = new Uint32Array(src.width * src.height).map((_, i) => i);
  for (let y = 35; y < 215; y += 40) {
    box(src, 30, y, 520, 18, 98);
    box(src, 30, y + 15, 520, 3, 64);
  }
  expect(measurePrintedBrush(src, [group])?.shade).toBe(0);
  for (let y = 35; y < 215; y += 40)
    for (let x = 30; x < 550; x += 4) {
      box(src, x, y - 2, 2, 4, 98);
      box(src, x, y + 16, 2, 3, 255);
    }
  expect(measurePrintedBrush(src, [group])).toBeUndefined();
});

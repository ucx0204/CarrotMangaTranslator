import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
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

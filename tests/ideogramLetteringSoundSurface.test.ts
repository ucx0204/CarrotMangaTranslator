import { PNG } from "pngjs";
import {
  measureHatching,
  hatchFill,
} from "../src/main/pipeline/ideogramLetteringHatching";
import {
  handInk,
  pressureFace,
} from "../src/main/pipeline/ideogramLetteringHandInk";
import { reviewedSoundInk } from "../src/main/pipeline/ideogramLetteringSoundInk";
import { assert, expect, it } from "vitest";
import { texturedSound } from "../src/main/pipeline/ideogramLetteringSoundSurface";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
import { makeBlock } from "./unifiedInpaintingUiFixtures";

function paper(w = 160, h = 184) {
  const src = new PNG({ width: w, height: h });
  src.data.fill(255);
  return src;
}
function rectangle(
  src: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  v: number,
) {
  const pixel = Buffer.from([v, v, v, 255]);
  for (let j = y; j < y + h; j++)
    src.data.fill(pixel, 4 * (j * src.width + x), 4 * (j * src.width + x + w));
}
function embossed(dx = 8, dy = 0) {
  const src = paper();
  rectangle(src, 23, 30, 112, 120, 4);
  rectangle(
    src,
    25 + Math.max(-dx, 0),
    32 + Math.max(-dy, 0),
    108 - Math.abs(dx),
    116 - Math.abs(dy),
    255,
  );
  return src;
}
function hairs(vertical: boolean) {
  const src = paper();
  for (let x = 30; x < 130; x += 2) {
    if (vertical) rectangle(src, x, 29, 1, 122, 0);
    else rectangle(src, 29, x, 102, 1, 0);
  }
  return src;
}
function plan(
  src: PNG,
  text: string,
  style = src,
  clean = paper(src.width, src.height),
) {
  const block = toPlainSoundEffectBlock({
    ...makeBlock(),
    sourceText: "パッ",
    translatedText: text,
    textColor: "#111111",
    fontFamily: "nanum-myeongjo",
    fontSizeIntent: "manual",
    outlineWidthPx: 5,
  });
  return texturedSound(block, src, style, text, src, clean);
}
it("requires directional evidence, a plain syllable run, and a measurable ink sample", () => {
  expect(plan(embossed(0), "팡")).toBeUndefined();
  expect(plan(embossed(), "반짝!")).toBeUndefined();
  expect(plan(paper(), "톡")).toBeUndefined();
  const solid = paper();
  rectangle(solid, 50, 26, 33, 110, 0);
  expect(plan(solid, "붕")).toBeUndefined();
});
function mask(scale = 1) {
  const src = new PNG({ width: 160 * scale, height: 184 * scale });
  rectangle(src, 44 * scale, 46 * scale, 67 * scale, 77 * scale, 0);
  return src;
}
function value(src: PNG, x: number, y: number) {
  const k = 4 * (y * src.width + x);
  return src.data[k + 3] > 80 ? src.data[k] : 255;
}
it.each([
  [8, 0],
  [-8, 0],
  [0, -8],
  [0, 8],
])(
  "copies solid relief in the measured direction %i,%i leaving the original mask intact",
  (dx, dy) => {
    const src = embossed(dx, dy);
    const run = plan(src, "팍");
    assert(run);
    const layer = mask();
    const orig = Buffer.from(layer.data);
    const print = run.display(layer);
    const x = dx > 0 ? 110 : dx < 0 ? 44 : 75;
    const y = dy > 0 ? 122 : dy < 0 ? 46 : 80;
    expect(value(print, x + dx / 2, y + dy / 2)).toBeLessThan(42);
    expect(value(print, x - dx / 2, y - dy / 2)).toBeGreaterThan(230);
    expect(value(print, 77, 80)).toBeGreaterThan(235);
    expect(layer.data.equals(orig)).toBe(true);
    expect(run.keepText).toBe(true);
    expect(run.shape).toBeUndefined();
    expect(run.cells).toHaveLength(1);
  },
);
it("uses the anchor's shadow but follows the local writing direction and bounds", () => {
  const style = embossed(9, 6);
  for (const vertical of [false, true]) {
    const src = vertical ? paper(86, 220) : paper(300, 160);
    rectangle(src, src.width - 22, 5, 16, src.height - 12, 8);
    const run = plan(src, "번쩍", style);
    assert(run);
    const [a, b] = run.cells;
    expect(vertical ? b.y - a.y : b.x - a.x).toBeGreaterThan(56);
    expect(run.arrangement.includes("column")).toBe(vertical);
    for (const cell of run.cells) {
      const c = Math.abs(Math.cos(cell.angle ?? 0)),
        s = Math.abs(Math.sin(cell.angle ?? 0));
      const right = cell.x + cell.w / 2 + (cell.w * c + cell.h * s) / 2;
      const bottom = cell.y + cell.h / 2 + (cell.h * c + cell.w * s) / 2;
      expect(right).toBeLessThan(src.width);
      expect(bottom).toBeLessThan(src.height);
    }
  }
});
it.each([true, false])(
  "measures directional dry strokes and limits the transferred model grain to registered ink, vertical=%s",
  (vertical) => {
    const src = hairs(vertical),
      base = mask(2);
    const run = plan(src, "부", src, src);
    assert(run);
    expect(run.shape).toBeTypeOf("function");
    const raw = paper();
    rectangle(raw, 44, 46, 67, 77, 84);
    const proposed = run.display(base, raw);
    const failed = run.display(base, paper());
    const guide = run.display(base);
    const first = vertical ? [92, 100, 94, 100] : [90, 100, 90, 102];
    const [x, y, u, v] = first;
    for (const print of [guide, proposed, failed]) {
      expect(value(print, x, y)).toBeLessThan(value(print, u, v) - 65);
      expect(print.data[3]).toBe(0);
      expect(print.data[(print.width * 81 + 60) * 4 + 3]).toBe(0);
    }
    expect(value(proposed, x, y)).toBeGreaterThan(value(failed, x, y) + 12);
    expect(value(failed, x, y)).toBeLessThan(32);
    expect(base.data[4 * (100 * base.width + 90)]).toBe(0);
  },
);

function ruleSample(vertical: boolean, n = 9, gap = 2, length = 42) {
  const src = paper();
  const width = n * (10 + gap) + gap;
  const draw = (x: number, y: number, dx: number, dy: number, v: number) =>
    vertical
      ? rectangle(src, x, y, dx, dy, v)
      : rectangle(src, y, x, dy, dx, v);
  draw(18, 45, width, length + gap * 2, 2);
  for (let i = 0; i < n; i++)
    draw(18 + gap + i * (10 + gap), 45 + gap, 10, length, 255);
  return src;
}
it.each([true, false])(
  "prints the pitch and axis of closed hatching across the new glyph rather than carrying over source pixels, vertical=%s",
  (vertical) => {
    const src = ruleSample(vertical);
    const run = plan(src, "퐁");
    assert(run);
    const layer = mask(2);
    const sample = run.display(layer, src);
    const vals = Array.from({ length: 80 }, (_, i) =>
      vertical ? value(sample, i + 113, 144) : value(sample, 160, i + 113),
    );
    const switches = vals.flatMap((n, i) =>
      n < 100 && vals[i - 1] > 100 ? [i] : [],
    );
    expect(switches.length).toBeGreaterThanOrEqual(3);
    expect(switches[1] - switches[0]).toBe(24);
    expect(Math.max(...vals)).toBeGreaterThan(245);
    expect(value(sample, 88, 140)).toBeLessThan(45);
    expect(sample.data[3]).toBe(0);
    expect(run.fontFamily).toBe("jua");
  },
);
it("does not infer an engraved fill from a short row, tiny windows or isolated graphic shapes", () => {
  for (const src of [
    ruleSample(true, 4),
    ruleSample(false, 9, 2, 9),
    ruleSample(false, 7, 6),
    ruleSample(false, 1, 8, 16),
  ]) {
    expect(plan(src, "퐁")?.fontFamily).not.toBe("jua");
  }
});

function boxed(ox = 15, oy = 30) {
  const src = paper();
  rectangle(src, ox, oy, 126, 97, 6);
  for (let y = 0; y < 7; y++)
    for (let x = y % 2; x < 9; x += 2)
      rectangle(src, ox + 8 + 12 * x, oy + 7 + 12 * y, 12, 12, 255);
  return src;
}
it("checks both axes and the half-step diagonal before restoring an alternating square screen", () => {
  const src = boxed(),
    run = plan(src, "하하하");
  assert(run);
  expect(run.fontFamily).toBe("black-han-sans");
  const probe = measureHatching(src);
  const regions = (x: number, y: number, w: number, h: number) => {
    const q = Uint32Array.from(
      { length: w * h },
      (_, i) => (y + Math.floor(i / w)) * src.width + x + (i % w),
    );
    probe.observe(q, q.length);
  };
  regions(0, 0, 1, 1);
  regions(8, 4, 75, 38);
  regions(15, 30, 5, 40);
  for (let y = 0; y < 7; y++)
    for (let x = y % 2; x < 9; x += 2)
      regions(23 + 12 * x, 37 + 12 * y, 12, 12);
  const pattern = probe.result();
  assert(pattern?.checker);
  expect(pattern.pitch).toBe(12);
  const fill = hatchFill(pattern, 320, 2);
  const tone = (x: number, y: number) => fill(y * 320 + x);
  expect(tone(6, 6)).toBe(tone(30, 30));
  expect(tone(6, 6)).not.toBe(tone(6, 30));
  expect(tone(6, 6)).toBe(tone(54, 6));
  expect(tone(30, 6)).toBe(tone(6, 30));
});
it("declines square grids, irregular or aligned windows and overlapping rows", () => {
  const src = paper();
  function gaps(points: number[][]) {
    const sample = measureHatching(src);
    for (const [x, y, w, h] of points) {
      const q = Uint32Array.from(
        { length: w * h },
        (_, i) => (y + Math.floor(i / w)) * src.width + x + (i % w),
      );
      sample.observe(q, q.length);
    }
    return sample.result();
  }
  expect(
    gaps(
      Array.from({ length: 25 }, (_, i) => [
        15 + (i % 5) * 19,
        15 + Math.floor(i / 5) * 19,
        12,
        12,
      ]),
    ),
  ).toBeUndefined();
  expect(
    gaps(
      Array.from({ length: 16 }, (_, i) => [
        20 + (i % 4) * 10,
        10 + Math.floor(i / 4) * 38,
        8,
        29,
      ]),
    ),
  ).toBeUndefined();
  expect(
    gaps(
      [10, 18, 26, 34, 42, 61, 80, 99, 118].map((x, i) => [
        x,
        10,
        i < 4 ? 7 : 16,
        25,
      ]),
    ),
  ).toBeUndefined();
  const crosses = Array.from({ length: 10 }, (_, i) => [
    12 + i * 12,
    10,
    10,
    42,
  ]);
  expect(
    gaps([...crosses, ...crosses.map(([x, , w, h]) => [12, 51 + x, h, w])]),
  ).toBeUndefined();
});
function strokes(w = 160, h = 184, p = 5) {
  const src = paper(w, h);
  rectangle(src, 30, 42, 85, p, 12);
  rectangle(src, 62, 32, p, 112, 12);
  rectangle(src, 37, 105, 81, p, 12);
  return src;
}
it("uses the measured mark and keeps the local placement when sharing a different pen", () => {
  const style = strokes(160, 184, 5),
    clean = paper(),
    src = strokes(160, 184, 14);
  const block = toPlainSoundEffectBlock({
    ...makeBlock(),
    translatedText: "톡",
    sourceText: "ポン",
    textColor: "#111111",
    textAlign: "center",
  });
  const ink = reviewedSoundInk(block, style, src);
  assert(ink);
  expect(handInk(ink, src, style, "톡", src, clean)).toBeUndefined();
  expect(handInk(ink, src, style, "톡", src, src, clean)).toBeUndefined();
  const sample = handInk(ink, src, style, "톡", src, clean, clean);
  assert(sample?.shape);
  expect(sample.fontFamily).toBe("gaegu");
  expect(sample.cells).toHaveLength(1);
  expect(sample.display(mask(), style).data[3]).toBe(0);
  const run = plan(src, "톡");
  expect(run?.fontFamily).toBe("jua");
  expect(run?.shape).toBeTypeOf("function");
  expect([0.032, 0.052, 0.083, 0.11, 0.18].map(pressureFace)).toEqual([
    "nanum-brush-script",
    "gaegu",
    "kkubulim",
    "griun-pol-sensibility",
    "black-han-sans",
  ]);
});
it.each([false, true])(
  "recognizes the white rim around a dark core over a shaded page vertical=%s",
  (vertical) => {
    const w = vertical ? 160 : 300,
      h = vertical ? 300 : 160;
    const src = paper(w, h),
      bg = paper(w, h);
    for (const img of [src, bg]) {
      rectangle(img, 0, 0, w, h, 160);
      for (let x = 0; x < w; x += 4) rectangle(img, x, 0, 1, h, 89);
    }
    for (let i = 0; i < 2; i++) {
      const x = vertical ? 38 : 30 + i * 130,
        y = vertical ? 30 + i * 130 : 40;
      rectangle(src, x, y, 86, 85, 255);
      rectangle(src, x + 12, y + 30, 60, 14, 23);
      rectangle(src, x + 34, y + 14, 12, 58, 23);
    }
    const solid = strokes();
    const ink = reviewedSoundInk(
      toPlainSoundEffectBlock({
        ...makeBlock(),
        translatedText: "킁킁",
        textColor: "#111111",
        textAlign: "center",
      }),
      solid,
      solid,
    );
    assert(ink);
    const hand = handInk(ink, src, src, "킁킁", src, bg);
    assert(hand);
    expect(hand.cells).toHaveLength(2);
    expect(hand.cells[0].w > 0).toBe(true);
    expect(hand.arrangement.includes("column")).toBe(vertical);
    expect(hand.display(mask(), solid).data[3]).toBe(0);
    const run = plan(src, "킁킁", src, bg);
    assert(run);
    expect(run.keepText).toBe(true);
    expect(run.arrangement.includes("column")).toBe(vertical);
    expect(run.cells).toHaveLength(2);
  },
);

import { separateSoundInk } from "../src/main/pipeline/ideogramLetteringHalftone";
import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { makeBlock } from "./unifiedInpaintingUiFixtures";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
import { clearedPoints } from "../src/main/pipeline/ideogramLetteringSoundClusters";
import {
  soundNib,
  strokeSlant,
  directionError,
} from "../src/main/pipeline/ideogramLetteringSoundNib";
import {
  motionCells,
  motionSound,
  phrasePen,
} from "../src/main/pipeline/ideogramLetteringSoundMotion";
import { texturedSound } from "../src/main/pipeline/ideogramLetteringSoundSurface";
import {
  motionFinish,
  rimAroundWord,
} from "../src/main/pipeline/ideogramLetteringSoundFinish";
import { soundClearance } from "../src/main/pipeline/ideogramLetteringSoundClearance";
import {
  keylineInk,
  keylineSound,
  insetSound,
} from "../src/main/pipeline/ideogramLetteringSoundKeyline";
import { reviewedSoundInk } from "../src/main/pipeline/ideogramLetteringSoundInk";

function raster(width = 220, height = 280, tone = 255) {
  const a = new PNG({ width, height });
  if (tone >= 0) a.data.fill(Buffer.from([tone, tone, tone, 255]));
  return a;
}
function box(a: PNG, x: number, y: number, w: number, h: number, v = 0) {
  for (let i = y; i < y + h; i++)
    a.data.fill(
      Buffer.from([v, v, v, 255]),
      4 * (i * a.width + x),
      4 * (i * a.width + x + w),
    );
}
function run(
  a: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  slope: number,
) {
  for (let j = 0; j < h; j++) box(a, x + Math.floor(slope * j), y + j, w, 1);
}
function block(t: string) {
  return toPlainSoundEffectBlock({
    ...makeBlock(),
    sourceText: "バッ",
    translatedText: t,
    fontSizeIntent: "manual",
    outlineWidthPx: 5,
    textColor: "#111111",
  });
}
function stroke(wide = 12) {
  const src = raster();
  run(src, 38, 23, wide, 111, 0.23);
  run(src, 110, 39, wide, 83, -0.42);
  run(src, 131, 145, wide, 93, -0.22);
  run(src, 167, 152, wide, 94, 0.26);
  return src;
}
function ink(src = stroke(), t = "팍") {
  const a = reviewedSoundInk(block(t), src, src);
  assert(a);
  return a;
}

it.each([true, false])(
  "keeps the artist's two unequal beats, vertical=%s",
  (vertical) => {
    const src = stroke(),
      paper = raster();
    const target = vertical ? src : { width: 330, height: 220 };
    const field = clearedPoints(src, paper, target);
    assert(field);
    const nib = soundNib(src, paper, field);
    expect(nib.pen).toBeGreaterThan(0.02);
    expect(nib.energy + nib.swing).toBeGreaterThan(0.1);
    for (const t of ["쫙!", "찌릿", "쫙?"]) {
      const cells = motionCells(src, field, t, vertical, nib, 6);
      assert(cells);
      expect(cells).toHaveLength(2);
      const [a, b] = cells;
      expect(vertical ? b.y - a.y : b.x - a.x).toBeGreaterThan(0);
      if (t.endsWith("!")) expect(b.w).toBeLessThan(b.h * 0.4);
      for (const cell of cells) {
        expect(Math.min(cell.x, cell.y)).toBeGreaterThan(0);
        expect(cell.x + cell.w).toBeLessThan(src.width);
        expect(cell.y + cell.h).toBeLessThan(src.height);
      }
    }
  },
);
it("does not invent a direction if only one short segment was erased", () => {
  const a = raster(),
    clean = raster();
  box(a, 61, 55, 25, 42);
  const field = clearedPoints(a, clean, a);
  assert(field);
  const nib = soundNib(a, clean, field);
  expect(motionCells(a, field, "토독", false, nib, 7)).toBeUndefined();
  const s = stroke(),
    brush = ink(s);
  expect(motionSound(brush, s, s, "TOC", s, clean)).toBeUndefined();
  expect(motionSound(brush, s, s, "톡", s, s)).toBeUndefined();
  expect(motionSound(brush, s, s, "톡", s, raster(38, 18))).toBeUndefined();
  expect(
    motionSound({ ...brush, pattern: () => 99 }, s, s, "톡", s, clean),
  ).toBeUndefined();
});
it.each([5, 13, 24])(
  "shares the reference pressure but never the other word's location, width=%i",
  (width) => {
    const src = stroke(),
      paper = raster(),
      ref = stroke(width);
    const a = ink(src);
    expect(motionSound(a, src, ref, "툭", src, paper)).toBeUndefined();
    expect(motionSound(a, src, ref, "툭", src, paper, ref)).toBeUndefined();
    const plan = motionSound(a, src, ref, "툭", src, paper, paper);
    assert(plan?.hand);
    const other = motionSound(
      a,
      src,
      ref,
      "툭",
      { width: 192, height: 233 },
      paper,
      paper,
    );
    assert(other?.hand);
    expect(plan.hand.weight).toBeGreaterThan(4);
    expect(plan.hand.pen).toBeCloseTo(other.hand.pen, 1);
    expect(plan.keepText).toBe(true);
    expect(plan.cells[0].w).toBeGreaterThan(80);
  },
);
it.each(["짜악!", "찌릿", "쭈욱?", "으윽", "확"])(
  "draws %s once on a sheet without writing over punctuation",
  (t) => {
    const src = stroke(),
      paper = raster();
    const plan = motionSound(
      { ...ink(src), hollow: true },
      src,
      src,
      t,
      src,
      paper,
    );
    assert(plan?.shape);
    const sheet = raster(200 * t.length, 190, -1);
    const boxes = Array.from(t, (_, i) => ({
      x: i * 200 + 15,
      y: 12,
      w: 170,
      h: 163,
    }));
    for (const { x, y, w, h } of boxes) box(sheet, x, y, w, h);
    const before = Buffer.from(sheet.data);
    plan.shape(sheet, boxes);
    if (t.endsWith("?")) {
      const k = (t.length - 1) * 800;
      expect(sheet.data.subarray(k, k + 800)).toEqual(
        before.subarray(k, k + 800),
      );
    }
    expect(plan.display(sheet).data[3]).toBe(0);
  },
);

function outlined(pieces = 3, tone = 26) {
  const src = raster(220, 280, tone),
    clean = raster(220, 280, tone);
  for (let i = 0; i < pieces; i++) {
    const x = 19 + i * 61,
      y = 21 + 18 * i;
    for (let j = 0; j < 169; j++) {
      const xx = x + Math.floor(0.14 * j);
      box(src, xx, y + j, 44, 1, 255);
      if (j > 8 && j < 160) box(src, xx + 9, y + j, 26, 1, 5);
    }
  }
  return { src, clean };
}
it("distinguishes dark lettering edged in white from white lettering on a dark panel", () => {
  const { src, clean } = outlined();
  const a = keylineInk(src, clean);
  assert(a);
  expect(a.src.data[4 * (32 * 220 + 31)]).toBe(5);
  expect(a.src.data[0]).toBe(255);
  expect(a.clean.data.every((x) => x === 255)).toBe(true);
  expect(keylineInk(src, src)).toBeUndefined();
  expect(keylineInk(src, raster(35, 35))).toBeUndefined();
  expect(keylineInk(outlined(1).src, clean)).toBeUndefined();
  expect(keylineInk(outlined(3, 229).src, clean)).toBeUndefined();
  const plan = keylineSound(block("쿵"), src, src, "쿵", src, clean);
  assert(plan?.reference);
  expect(
    texturedSound(block("쿵"), src, src, "쿵", src, clean)?.reference,
  ).toBeDefined();
  const other = stroke();
  expect(
    keylineSound(block("쿵"), other, src, "쿵", other, raster()),
  ).toBeUndefined();
  expect(
    keylineSound(block("쿵"), other, src, "쿵", other, raster(), clean)
      ?.reference,
  ).toBeDefined();
  expect(
    keylineSound(block("쿵"), src, outlined().src, "쿵", src, clean, clean)
      ?.reference,
  ).toBeDefined();
});
it("keeps small ink bubbles as highlights inside new strokes only", () => {
  const src = raster(),
    paper = raster();
  box(src, 26, 27, 162, 94);
  for (const x of [48, 99, 147, 167])
    for (let j = -10; j <= 10; j++)
      for (let i = -10; i <= 10; i++) {
        const d = Math.hypot(i, j);
        if (d >= 6 && d < 8) box(src, x + i, 61 + j, 1, 1, 255);
      }
  const mask = raster(220, 280, -1);
  box(mask, 26, 46, 170, 48);
  const draw = motionFinish(
    src,
    paper,
    { ...ink(), hollow: false },
    3,
    212,
    13,
  );
  const a = draw(mask, src);
  const highlights = a.data.filter(
    (v, i) => i % 4 === 0 && v > 100 && v < 255 && a.data[i + 3] === 255,
  );
  expect(highlights.length).toBeGreaterThan(50);
  const absent = motionFinish(
    src,
    src,
    { ...ink(), hollow: false },
    3,
    212,
    13,
  );
  expect(absent(mask).data[4 * (61 * 220 + 55)]).toBeLessThan(60);
  const blank = raster(220, 280, -1);
  expect(draw(blank).data.some(Boolean)).toBe(false);
});

function drawing(vertical: boolean, flip: boolean, clear = true) {
  const src = vertical ? raster(192, 382) : raster(382, 192);
  const clean = raster(src.width, src.height);
  const mark = (
    image: PNG,
    x: number,
    y: number,
    w: number,
    h: number,
    v: number,
  ) => {
    if (flip) x = 192 - x - w;
    if (vertical) box(image, x, y, w, h, v);
    else box(image, y, x, h, w, v);
  };
  for (const a of [src, clean]) {
    mark(a, 91, 43, 68, 74, 0);
    mark(a, 98, 50, 54, 60, 255);
  }
  if (clear) mark(src, 24, 28, 28, 266, 0);
  return { src, clean, mark };
}
it.each([
  [true, false],
  [true, true],
  [false, false],
  [false, true],
])(
  "bends around retained artwork without clipping a later foot, vertical=%s, flip=%s",
  (vertical, flip) => {
    const { src, clean, mark } = drawing(vertical, flip);
    const steer = soundClearance(src, clean, src);
    assert(steer);
    const layer = raster(src.width, src.height, -1);
    mark(layer, 18, 23, 157, 150, 0);
    mark(layer, 18, 268, 157, 48, 0);
    const result = steer(layer);
    const preserved = Buffer.from(result.data);
    expect(steer(result, "retouch").data.equals(preserved)).toBe(true);
    const alpha = (x: number, y: number) => {
      const u = flip ? 191 - x : x;
      return result.data[
        4 * (vertical ? y * src.width + u : u * src.width + y) + 3
      ];
    };
    expect(alpha(127, 71)).toBe(0);
    expect(alpha(38, 81)).toBeGreaterThan(200);
    expect(alpha(136, 298)).toBe(255);
    expect(alpha(53, 198)).toBe(0);
  },
);
it("keeps the ordinary layout for a missing comparison, fresh gaps or symmetric ink", () => {
  const { src, clean, mark } = drawing(true, false, false);
  expect(soundClearance(src, clean, src)).toBeUndefined();
  expect(soundClearance(src, raster(33, 44), src)).toBeUndefined();
  expect(soundClearance(raster(96, 96), raster(96, 96), src)).toBeUndefined();
  mark(src, 112, 132, 53, 132, 0);
  expect(soundClearance(src, clean, src)).toBeUndefined();
  mark(src, 76, 40, 89, 88, 255);
  expect(soundClearance(src, clean, src)).toBeUndefined();
  expect(soundClearance(stroke(), raster(), src)).toBeUndefined();
});

it("uses the same nib for filled-outlined handwriting and preserves its screen", () => {
  const src = stroke(),
    paper = raster();
  const texture = { ...ink(src), hollow: true, pattern: () => 137 };
  const plan = motionSound(texture, src, src, "톡", src, paper);
  assert(plan?.hand?.hollow);
  const word = raster(220, 280, -1);
  box(word, 50, 90, 110, 90);
  const layer = plan.display(word);
  expect(layer.data[(135 * 220 + 105) * 4]).toBe(137);
});

it("keeps the measured beats and changes only Hangul, including after spaces", () => {
  const src = stroke(),
    paper = raster();
  const base = motionSound(ink(src), src, src, "쾅쿵", src, paper);
  assert(base?.hand);
  const adapt = (value: string, run = base, clean = paper) =>
    phrasePen(run, block(value), src, src, value, src, clean);
  expect(adapt("쾅쿵")).toBe(base);
  const phrase = {
    ...base,
    hand: undefined,
    cells: [...base.cells, ...base.cells],
  };
  expect(adapt("쾅쿵", phrase)).toBe(phrase);
  expect(adapt("…..", phrase)).toBe(phrase);
  expect(adapt("쿵".repeat(9), phrase)).toBe(phrase);
  expect(adapt("쿵zz…", phrase)).toBe(phrase);
  expect(adapt("쿵…", phrase)).toBe(phrase);
  expect(adapt("쿵… 쿵…", phrase, src)).toBe(phrase);
  const printed = {
    ...phrase,
    keepText: true,
    cells: phrase.cells.map((cell, i) => ({ ...cell, stretch: i === 1 })),
  };
  expect(adapt("쾅ー쾅!", printed)).toBe(printed);
  expect(adapt("쾅—쾅!", printed)).toBe(printed);
  const ordinary = {
    ...printed,
    cells: printed.cells.map((cell) => ({ ...cell, stretch: false })),
  };
  expect(adapt("쾅ー쾅!", ordinary)?.hand).toBeDefined();
  const plan = adapt("쿵… 쿵…", phrase);
  assert(plan?.hand && plan.shape);
  expect(plan.cells).toBe(phrase.cells);
  const s = raster(640, 160, -1);
  const boxes = Array.from({ length: 4 }, (_, i) => ({
    x: i * 160 + 12,
    y: 12,
    w: 136,
    h: 136,
  }));
  for (const { x, y, w, h } of boxes) box(s, x, y, w, h);
  const before = Buffer.from(s.data);
  plan.shape(s, boxes);
  for (let j = 0; j < 4; j++) {
    const a = 4 * (640 * 42 + 160 * j);
    expect(
      s.data.subarray(a, a + 640).equals(before.subarray(a, a + 640)),
    ).toBe(j % 2 === 1);
  }
  const repeat = (t: string) =>
    phrasePen(undefined, block(t), src, src, t, src, paper);
  expect(repeat("쿵쿵쿵")?.hand).toBeDefined();
  expect(repeat("쿵쿵")).toBeUndefined();
});

it("recognizes an ink core inside a second outline without darkening a white letter", () => {
  const src = raster(),
    clean = raster();
  box(src, 12, 11, 196, 255);
  box(src, 19, 18, 182, 241, 255);
  run(src, 35, 31, 17, 93, 0.27);
  run(src, 124, 46, 13, 89, -0.3);
  run(src, 62, 148, 15, 89, 0.3);
  const b = ink(src);
  expect(b.hollow).toBe(true);
  const plan = texturedSound(block("툭"), src, src, "툭", src, clean);
  assert(plan?.hand);
  expect(plan.hand.hollow).toBe(false);
  const word = raster(220, 280, -1);
  box(word, 80, 39, 50, 188);
  const layer = plan.display(word);
  const row = Array.from({ length: 80 }, (_, i) =>
    layer.data[(120 * 220 + 22 + i) * 4 + 3]
      ? layer.data[(120 * 220 + 22 + i) * 4]
      : -1,
  );
  const dark = row.findIndex((x) => x >= 0 && x < 60);
  expect(dark).toBeGreaterThan(3);
  expect(row.slice(dark + 1)).toContain(255);
  expect(row.at(-1)).toBeLessThan(60);
  expect(insetSound(b, src, src, "툭", src, src)).toBeUndefined();
  expect(insetSound(b, src, src, "툭", src, raster(33, 55))).toBeUndefined();
  expect(insetSound(b, clean, src, "톡", src, clean)).toBeUndefined();
  expect(insetSound(b, clean, src, "톡", src, clean, clean)).toBeUndefined();
  expect(
    insetSound(b, stroke(), src, "톡", src, clean, clean)?.hand?.hollow,
  ).toBe(false);
  expect(insetSound(b, clean, clean, "톡", src, clean)).toBeUndefined();
});
it("outlines only the outside of the white separation, leaving a clear counter", () => {
  const layer = raster(88, 88, -1);
  box(layer, 17, 17, 50, 50, 255);
  box(layer, 23, 23, 38, 38);
  box(layer, 29, 29, 26, 26, 255);
  for (let y = 35; y < 49; y++)
    layer.data.fill(0, 4 * (y * 88 + 35), 4 * (y * 88 + 49));
  const result = rimAroundWord(layer, 4, 18);
  const point = (x: number) =>
    Array.from(result.data.subarray((40 * 88 + x) * 4, (40 * 88 + x) * 4 + 4));
  expect(point(7)[3]).toBe(0);
  expect(point(15)).toEqual([18, 18, 18, 255]);
  expect(point(18)).toEqual([255, 255, 255, 255]);
  expect(point(25)).toEqual([0, 0, 0, 255]);
  expect(point(40)).toEqual([255, 255, 255, 255]);
});
it("requires a clean, erased rim across multiple independent strokes", () => {
  const { src, clean } = outlined(3, 102);
  const unlit = PNG.sync.read(PNG.sync.write(src));
  for (let i = 0; i < src.data.length; i += 4)
    if (src.data[i] > 200) unlit.data.fill(164, i, i + 3);
  expect(keylineInk(unlit, clean)).toBeUndefined();
  const same = raster(220, 280, 210);
  expect(keylineInk(src, same)).toBeUndefined();
  const faint = PNG.sync.read(PNG.sync.write(src));
  for (let i = 0; i < faint.data.length; i += 4)
    if (faint.data[i] < 30) faint.data.fill(91, i, i + 3);
  expect(keylineInk(faint, clean)).toBeUndefined();
});

it("prefers the actual pen direction to an otherwise identical mirrored stroke", () => {
  const src = raster(),
    clean = raster();
  run(src, 41, 46, 23, 142, 0.45);
  run(src, 116, 74, 24, 170, 0.44);
  const field = clearedPoints(src, clean, src);
  assert(field);
  const nib = soundNib(src, clean, field);
  const positive = raster(220, 280, -1),
    mirror = raster(220, 280, -1);
  run(positive, 41, 46, 23, 142, 0.45);
  run(positive, 116, 74, 24, 170, 0.44);
  run(mirror, 114, 46, 23, 142, -0.45);
  run(mirror, 192, 74, 24, 170, -0.44);
  const score = (x: PNG) =>
    directionError(x, nib.profile, nib.pen * Math.sqrt(src.width * src.height));
  expect(score(positive) + 0.25).toBeLessThan(score(mirror));
  expect(directionError(positive, undefined, 22)).toBe(0);
});
it("takes the local rotation from each beat instead of always alternating by index", () => {
  const src = raster(),
    clean = raster();
  run(src, 36, 22, 21, 104, 0.45);
  run(src, 142, 145, 19, 107, -0.45);
  const field = clearedPoints(src, clean, src);
  assert(field);
  const nib = soundNib(src, clean, field);
  const a = strokeSlant(nib, 0.3, 0.23, 0, false);
  const b = strokeSlant(nib, 0.55, 0.75, 0, false);
  expect(a).toBeLessThan(b - 0.12);
  const motion = motionSound(ink(src, "툭툭"), src, src, "툭툭", src, clean);
  assert(motion?.alternate);
  expect(motion.alternate.map((c) => c.angle)).not.toEqual(
    motion.cells.map((c) => c.angle),
  );
});

it("carries the irregular outlines of flecks inside a worn brush, never the background", () => {
  const ref = raster(),
    clean = raster(),
    mask = raster(220, 280, -1);
  box(ref, 20, 30, 178, 218);
  box(mask, 33, 29, 152, 222);
  for (const x of [47, 151])
    for (const y of [65, 167]) {
      box(ref, x, y, 6, 5, 252);
      box(ref, x + 2, y - 1, 4, 2, 240);
    }
  const sample = (bg: PNG) =>
    motionFinish(ref, bg, { ...ink(), hollow: false }, 2, 200, 15)(mask);
  const printed = sample(clean),
    blank = sample(ref);
  const at = (p: PNG, x: number, y: number) => p.data[(y * p.width + x) * 4];
  expect(at(printed, 49, 66)).toBeGreaterThan(170);
  expect(at(blank, 49, 66)).toBeLessThan(55);
  expect(at(printed, 109, 106)).toBeLessThan(55);
  expect(at(printed, 152, 169)).toBeGreaterThan(150);
  expect(printed.data[3]).toBe(0);
});
function panel(vertical = true, flip = false) {
  const n = 192,
    src = raster(n, n),
    clean = raster(n, n);
  const mark = (p: PNG, x: number, y: number, w: number, h: number, v = 0) => {
    const u = flip ? n - x - w : x;
    if (vertical) box(p, u, y, w, h, v);
    else box(p, y, u, h, w, v);
  };
  for (const p of [src, clean]) {
    mark(p, 5, 30, 26, 126);
    mark(p, 140, 0, 12, n);
  }
  mark(src, 140, 24, 12, 144, 255);
  mark(src, 70, 45, 62, 31);
  return { src, clean, mark, layer: () => raster(n, n, -1) };
}
it.each([
  [true, false],
  [true, true],
  [false, true],
  [false, false],
])(
  "keeps a whole glyph inside the restored panel line, vertical=%s, mirrored=%s",
  (vertical, flip) => {
    const { src, clean, mark, layer } = panel(vertical, flip);
    const orig = Buffer.from(src.data);
    const ink = separateSoundInk(src, clean, src);
    expect(ink).not.toBe(src);
    const expected = raster(src.width, src.height);
    mark(expected, 70, 45, 62, 31);
    expect(ink.data.equals(expected.data)).toBe(true);
    const steer = soundClearance(ink, clean, src);
    assert(steer);
    const glyph = layer(),
      result = layer();
    mark(glyph, 59, 25, 94, 70);
    mark(result, 39, 25, 94, 70);
    expect(steer(glyph).data.equals(result.data)).toBe(true);
    expect(steer(glyph, "retouch").data.equals(result.data)).toBe(true);
    // The new brush tip extends beyond its guide. Protect the frame again.
    const overrun = layer();
    mark(overrun, 57, 25, 94, 70);
    expect(steer(overrun, "retouch").data.equals(result.data)).toBe(true);
    const solid = layer();
    mark(solid, 10, 32, 162, 24);
    const spare = steer(solid);
    const safe = layer();
    mark(safe, 5, 32, 128, 24);
    expect(spare.data.equals(safe.data)).toBe(true);
    expect(src.data.equals(orig)).toBe(true);
  },
);
it.each([
  "unbroken",
  "short",
  "two",
  "crossing",
  "broad",
  "no gap",
  "dark outer",
  "thin",
  "dots",
  "distant",
  "no ink",
] as const)(
  "does not assume every straight stripe is a repaired panel (%s)",
  (kind) => {
    const { src, clean, mark } = panel();
    if (kind === "unbroken") mark(src, 140, 0, 12, 192);
    if (kind === "short") mark(clean, 140, 0, 12, 54, 255);
    if (kind === "two") mark(clean, 42, 0, 11, 192);
    if (kind === "crossing") mark(src, 155, 15, 32, 141);
    if (kind === "broad") mark(clean, 140, 0, 40, 192);
    if (kind === "no gap") mark(clean, 133, 0, 3, 165, 60);
    if (kind === "thin") mark(clean, 140, 0, 11, 192, 255);
    if (kind === "dark outer") mark(clean, 154, 0, 5, 192, 120);
    if (kind === "dots")
      for (let y = 0; y < 192; y += 2) mark(clean, 140, y, 12, 1, 255);
    if (kind === "distant") {
      mark(src, 70, 45, 62, 31, 255);
      mark(src, 40, 60, 36, 52);
    }
    if (kind === "no ink") mark(src, 70, 45, 62, 31, 255);
    expect(soundClearance(src, clean, src)).toBeUndefined();
  },
);
it("ignores empty templates and never crops a sound wider than the available space", () => {
  const { src, clean, layer, mark } = panel();
  const steer = soundClearance(src, clean, src);
  assert(steer);
  const a = layer();
  expect(steer(a).data.some(Boolean)).toBe(false);
  mark(a, 2, 8, 188, 45);
  const before = Buffer.from(a.data);
  expect(steer(a).data.equals(before)).toBe(true);
});
it("keeps the original strokes if the reference and background do not share a pixel grid", () => {
  const { src, clean } = panel();
  const padded = raster(clean.width, clean.height + 1);
  clean.data.copy(padded.data);
  expect(separateSoundInk(src, padded, src)).toBe(src);
});

import { backgroundLineScene } from "./fixtures/backgroundSoundLines";
import { assert, expect, it } from "vitest";
import { backgroundSoundInk } from "../src/main/inpainting/backgroundSoundInk";
import { backgroundSoundScene } from "./fixtures/backgroundSoundInk";

function size(mask: Uint8Array) {
  return mask.reduce((n, p) => n + p, 0);
}
function overlap(a: Uint8Array, b: Uint8Array) {
  let n = 0;
  for (let i = 0; i < a.length; i++) n += a[i] & b[i];
  return n;
}

it("keeps interior lettering out of the thin outline measurement when recovering attached brush ink", () => {
  const { raw, frame, expected, art } = backgroundSoundScene({
    scale: 2,
    thinBalloon: true,
    dialogue: "side",
  });
  const result = backgroundSoundInk(raw, frame);
  assert.isDefined(result);
  // Restrict recall to the ink within five pixels of the front layer. The
  // thousands of unoccluded pixels would otherwise hide a stubborn dark seam.
  const offsets = [5, -5, 5 * frame.w, -5 * frame.w];
  const nearby = expected.map((v, i) =>
    Number(v && offsets.some((step) => art[i + step])),
  );
  expect(overlap(result.ink, nearby) / size(nearby)).toBeGreaterThan(0.4);
  expect(overlap(result.open, art)).toBe(0);
  expect(overlap(result.ink, result.open)).toBe(size(result.ink));
});

it.each([
  { scale: 1, mirror: false, dialogue: false },
  { scale: 1, mirror: true, dialogue: true },
  { scale: 2, mirror: false, dialogue: true },
] as const)(
  "keeps the lettering behind the balloon and character at $scale× (mirror $mirror)",
  (opts) => {
    const { raw, frame, expected, art } = backgroundSoundScene(opts);
    const before = Buffer.from(raw.data);
    const result = backgroundSoundInk(raw, frame);
    assert.isDefined(result);
    const { ink, open, glyphs } = result;
    expect(raw.data.equals(before)).toBe(true);
    expect(ink).toHaveLength(frame.w * frame.h);
    expect(open).toHaveLength(ink.length);
    expect(overlap(ink, open)).toBe(size(ink));
    expect(overlap(art, open)).toBe(0);
    const hit = overlap(ink, expected);
    expect(hit / size(expected)).toBeGreaterThan(0.95);
    expect(hit / size(ink)).toBeGreaterThan(0.8);
    expect(glyphs).toHaveLength(5);
    const first = glyphs[0];
    const x = opts.mirror ? frame.w / opts.scale - 103 : 103;
    expect(Math.abs((first.x + first.w / 2) / opts.scale - x)).toBeLessThan(15);
    expect(Math.abs((first.y + 0.4 * first.h) / opts.scale - 41)).toBeLessThan(
      3,
    );
    expect(first.slant).toBeCloseTo(opts.mirror ? 0.24 : -0.24, 1);
    expect(first.angle).toBeCloseTo(opts.mirror ? 0.075 : -0.075, 1);
    expect(first.stroke / opts.scale).toBeCloseTo(12, 0);
    expect(first.paper).toBeGreaterThan(190);
    expect(first.paper).toBeLessThan(238);
    expect(glyphs[1].visible).toBeLessThan(first.visible);
  },
);

it("clips fractional page guards before measuring or painting frame-local strokes", () => {
  const { raw, frame } = backgroundSoundScene({ dialogue: true });
  const rect = { x: frame.x + 61.5, y: frame.y + 28.5, w: 69, h: 19 };
  const result = backgroundSoundInk(raw, frame, [
    rect,
    { x: 0, y: 0, w: 1, h: 1 },
  ]);
  assert.isDefined(result);
  const { ink, open } = result;
  for (let y = 28; y < 48; y++) {
    const i = y * frame.w + 61;
    expect(size(ink.subarray(i, i + 70))).toBe(0);
    expect(size(open.subarray(i, i + 70))).toBe(0);
  }
  expect(ink[194 * frame.w + 194]).toBe(1);
  expect(open[125 * frame.w + 138]).toBe(0);
});

it.each([
  { white: true },
  { flat: true },
  { count: 0 },
  { count: 1 },
  { noBars: true },
  { noDiagonal: true },
])("declines incomplete, flat or foreground-only patterns %j", (options) => {
  const { raw, frame } = backgroundSoundScene(options);
  expect(backgroundSoundInk(raw, frame)).toBeUndefined();
});

it("does not use the background brush path for transparent or coloured artwork", () => {
  const { raw, frame } = backgroundSoundScene();
  const a = 4 * (raw.width * frame.y + frame.x) + 3;
  raw.data[a] = 145;
  expect(backgroundSoundInk(raw, frame)).toBeUndefined();
  raw.data[a] = 255;
  for (let p = 0; p < raw.data.length; p += 4) raw.data[p] = 14;
  expect(backgroundSoundInk(raw, frame)).toBeUndefined();
});

it("rejects invalid frames and mismatched native rasters", () => {
  const { raw, frame } = backgroundSoundScene();
  for (const bad of [
    { x: -1 },
    { x: 1.25 },
    { y: -1 },
    { y: 40 },
    { w: 38 },
    { w: raw.width },
    { h: 60 },
    { h: raw.height },
  ]) {
    expect(backgroundSoundInk(raw, { ...frame, ...bad })).toBeUndefined();
  }
  expect(
    backgroundSoundInk({ ...raw, data: raw.data.subarray(1) }, frame),
  ).toBeUndefined();
});

it.each([false, true])(
  "reads a horizontal sequence without clipping the vertical speed lines (mirror %s)",
  (mirror) => {
    const { raw, frame, art, expected, paper } = backgroundLineScene({
      mirror,
    });
    const result = backgroundSoundInk(raw, frame);
    assert.isDefined(result);
    const { ink, open, glyphs } = result;
    expect(result.speedLines).toBe(true);
    expect(glyphs).toHaveLength(6);
    expect(glyphs.every((g, i) => i === 0 || g.x > glyphs[i - 1].x)).toBe(true);
    expect(glyphs[0].angle).toBeCloseTo(mirror ? 0.19 : -0.19, 1);
    expect(overlap(art, open)).toBe(0);
    expect(overlap(ink, open)).toBe(size(ink));
    expect(overlap(ink, expected) / size(expected)).toBeGreaterThan(0.99);
    const vertical = paper.map((v) => Number(v === 78));
    expect(overlap(open, vertical) / size(vertical)).toBeGreaterThan(0.93);
    expect(overlap(ink, vertical)).toBeLessThan(size(vertical) * 0.25);
  },
);

it("does not infer a speed-line backdrop for a short row, flat page or protected field", () => {
  for (const opts of [{ count: 3 }, { lines: false }]) {
    const { raw, frame } = backgroundLineScene(opts);
    expect(backgroundSoundInk(raw, frame)).toBeUndefined();
  }
  const { raw, frame } = backgroundLineScene();
  expect(backgroundSoundInk(raw, frame, [frame])).toBeUndefined();
});

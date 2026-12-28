import { assert, expect, it } from "vitest";
import { PNG } from "pngjs";
import {
  hatchFill,
  measureHatching,
} from "../src/main/pipeline/ideogramLetteringHatching";
import { dryPrint } from "../src/main/pipeline/ideogramLetteringSoundGrain";
import { texturedSound } from "../src/main/pipeline/ideogramLetteringSoundSurface";
import { makeBlock } from "./unifiedInpaintingUiFixtures";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
function page() {
  const canvas = new PNG({ width: 210, height: 244 });
  canvas.data.fill(255);
  return canvas;
}
function paint(
  image: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  v: number,
) {
  for (let j = y; j < y + h; j++)
    image.data.fill(
      Buffer.from([v, v, v, 255]),
      4 * (j * image.width + x),
      4 * (j * image.width + x + w),
    );
}
function run(src: PNG, clean: PNG, t = "쾅") {
  const block = toPlainSoundEffectBlock({
    ...makeBlock(),
    sourceText: "ダッ",
    translatedText: t,
    textColor: "#111111",
  });
  return texturedSound(block, src, src, t, src, clean);
}
function sample(dots: [number, number, number][], clear = true) {
  const src = page();
  paint(src, 22, 19, 164, 205, 3);
  paint(src, 28, 25, 152, 193, 255);
  for (const [x, y, r] of dots) paint(src, x - r, y - r, r * 2, r * 2, 0);
  const clean = clear ? page() : src;
  const measure = measureHatching(src, clean);
  const points = [];
  for (let y = 25; y < 218; y++)
    for (let x = 28; x < 180; x++)
      if (src.data[4 * (y * 210 + x)] === 255) points.push(y * 210 + x);
  measure.observe(Uint32Array.from(points), points.length);
  return { src, clean, pattern: measure.result() };
}
function grid(step = 18): [number, number, number][] {
  return Array.from({ length: 42 }, (_, i) => [
    39 + (i % 6) * step,
    40 + Math.floor(i / 6) * step,
    3,
  ]);
}
it("carries the exact pitch of a sparse dot fill into larger Korean strokes", () => {
  const { pattern, src, clean } = sample(grid());
  assert(pattern?.dots);
  expect(pattern.pitch).toBeCloseTo(18);
  const fill = hatchFill(pattern, 420, 2);
  expect(fill(36 * 420 + 36)).toBe(0);
  expect(fill(36 * 420 + 48)).toBe(255);
  const plan = run(src, clean, "힐끔");
  assert(plan);
  expect(plan.keepText).toBe(true);
  expect(plan.fontFamily).toBe("dohyeon");
  expect(plan.cells).toHaveLength(2);
  expect(plan.cells[0].angle).not.toBeUndefined();
  const mask = page();
  mask.data.fill(0);
  paint(mask, 19, 16, 168, 210, 0);
  const layer = plan.display(mask);
  expect(layer.data[(90 * 210 + 90) * 4]).toBeLessThan(50);
  expect(layer.data[(99 * 210 + 99) * 4]).toBeGreaterThan(240);
});
it("rejects unchanged background dots, clusters too close together and inconsistent printing", () => {
  expect(sample(grid(), false).pattern).toBeUndefined();
  expect(sample(grid(9)).pattern).toBeUndefined();
  expect(sample(grid().slice(0, 12)).pattern).toBeUndefined();
  const mixed = grid();
  for (let i = 0; i < 18; i++) mixed[i][2] = 2;
  expect(sample(mixed).pattern).toBeUndefined();
  const irregular = grid();
  for (let i = 1; i < irregular.length; i += 3) irregular[i][0] += 6;
  expect(sample(irregular).pattern).toBeUndefined();
});
it("requires a single angle shared by the dot lattice", () => {
  const dots: [number, number, number][] = [];
  for (let i = 0; i < 12; i++) {
    const x = 43 + Math.floor(i % 3) * 46,
      y = 48 + Math.floor(i / 3) * 44;
    dots.push([x, y, 3], i % 2 ? [x + 12, y + 12, 3] : [x + 17, y, 3]);
  }
  expect(sample(dots).pattern).toBeUndefined();
});
it("rejects a false relief whose closed region is part of the balloon wall", () => {
  const src = page(),
    clean = page();
  for (const a of [src, clean]) {
    paint(a, 22, 28, 156, 185, 3);
    paint(a, 28, 35, 144, 175, 255);
    paint(a, 31, 184, 129, 43, 255);
  }
  paint(src, 27, 83, 148, 29, 0);
  for (let j = 0; j < 105; j++)
    paint(src, 95 + Math.floor(j * 0.35), 90 + j, 18, 1, 0);
  const plan = run(src, clean);
  assert(plan?.hand);
  expect(plan.hand.hollow).toBe(false);
});
it("does not assign an alternating screen to rows of mixed-size square holes", () => {
  const src = page(),
    probe = measureHatching(src);
  for (let i = 0; i < 24; i++) {
    const x = 14 + (i % 6) * 25,
      y = 17 + Math.floor(i / 6) * 32;
    const side = i < 12 ? 9 : 16;
    const a = Uint32Array.from(
      { length: side * side },
      (_, j) => (y + Math.floor(j / side)) * src.width + x + (j % side),
    );
    probe.observe(a, a.length);
  }
  expect(probe.result()).toBeUndefined();
});

it.each([180, 255])(
  "does not infer a deep shadow from one heavy edge with a %i interior",
  (tone) => {
    const src = page(),
      clean = page();
    paint(src, 14, 34, 172, 115, 0);
    paint(src, 83, 43, 91, 95, tone);
    const plan = run(src, clean);
    expect(plan?.fontFamily).not.toBe("dohyeon");
  },
);
it("keeps a dry brush's stripes together with its angled strokes", () => {
  const src = page(),
    clean = page();
  for (let x = 47; x < 145; x += 2) paint(src, x, 21, 1, 100, 0);
  for (let i = 0; i < 93; i++)
    paint(src, 30 + Math.floor(i * 0.81), 131 + i, 19, 1, 0);
  const plan = run(src, clean);
  assert(plan?.hand);
  const mask = page();
  mask.data.fill(0);
  paint(mask, 18, 19, 171, 192, 0);
  const layer = plan.display(mask);
  const middle = (x: number) => layer.data[(210 * 71 + x) * 4];
  expect(Math.abs(middle(80) - middle(81))).toBeGreaterThan(20);
});

it("retains the screened fill and uses the measured angle of its outline", () => {
  const src = page(),
    clean = page();
  for (const top of [17, 128]) {
    for (let i = 0; i < 94; i++) {
      const y = top + i,
        x0 = 28 + Math.round(i * 0.29);
      paint(src, x0, y, 115, 1, 16);
      if (i < 6 || i >= 88) continue;
      for (let x = x0 + 6; x < x0 + 109; x++) {
        const phase = 0.226 * Math.PI * 2;
        const v =
          Math.cos(phase * (x + y)) + Math.cos(phase * (x - y)) > 0.4
            ? 149
            : 248;
        src.data.set([v, v, v, 255], 4 * (y * 210 + x));
      }
    }
  }
  const brush = run(src, clean, "폴짝");
  assert(brush?.hand?.hollow);
  expect(Math.abs(brush.hand.stem)).toBeGreaterThan(6);
  const mask = page();
  mask.data.fill(0);
  paint(mask, 35, 25, 133, 183, 0);
  const layer = brush.display(mask);
  const row = Array.from(
    { length: 99 },
    (_, i) => layer.data[(210 * 100 + 50 + i) * 4],
  );
  expect(Math.min(...row)).toBeLessThan(180);
  expect(Math.max(...row)).toBeGreaterThan(245);
});

it.each([true, false])(
  "transfers the spacing of displaced brush fibres onto the Korean ink, vertical=%s",
  (vertical) => {
    const mask = page(),
      layer = page();
    mask.data.fill(0);
    layer.data.fill(0);
    const length = vertical ? mask.width : mask.height;
    const strip = new Float32Array(length * 24);
    for (let i = 0; i < 24; i++)
      for (let x = 40; x < 98; x += 3) strip[i * length + x] = 0.88;
    if (vertical) paint(mask, 111, 33, 49, 165, 0);
    else paint(mask, 44, 111, 136, 48, 0);
    mask.data.copy(layer.data);
    dryPrint(layer, mask, { length, strip, vertical });
    const row = Array.from(
      { length: 44 },
      (_, i) =>
        layer.data[4 * (vertical ? 210 * 92 + 111 + i : (111 + i) * 210 + 90)],
    );
    expect(row.filter((value) => value > 80).length).toBeGreaterThan(8);
    const hits = row.flatMap((v, i) => (v > 0 ? [i] : []));
    expect(hits.length).toBeGreaterThan(8);
    expect(hits.slice(1).every((x, i) => x - hits[i] === 3)).toBe(true);
    expect(layer.data[3]).toBe(0);
  },
);

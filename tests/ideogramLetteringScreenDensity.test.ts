import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { screenFrequency } from "../src/main/pipeline/ideogramLetteringScreen";
import { printedScreenRun } from "../src/main/pipeline/ideogramLetteringScreenDensity";
import { planSample } from "../src/main/pipeline/ideogramLetteringSoundPlan";
import type { SoundCell } from "../src/main/pipeline/ideogramLetteringSoundLayout";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

function paper(width = 224, height = 416) {
  const img = new PNG({ width, height });
  img.data.fill(255);
  return img;
}
function shade(img: PNG, x: number, y: number, v: number) {
  const k = (y * img.width + x) * 4;
  img.data.fill(v, k, k + 3);
}
function gapInStroke(gap: string | undefined, f: number) {
  return (
    (gap === "top" && f > 0.04 && f < 0.25) ||
    (gap === "end" && f > 0.74 && f < 0.96)
  );
}
function screened(
  options: {
    flat?: boolean;
    reverse?: boolean;
    gap?: "top" | "end";
    hatch?: boolean;
  } = {},
) {
  const { flat, gap, reverse, hatch } = options;
  const src = flat ? paper(416, 224) : paper();
  const { width: w, height: h } = src;
  const clean = paper(w, h);
  for (let y = 27; y < h - 27; y++) {
    const f = (y - 27) / (h - 54);
    const interrupted = gapInStroke(gap, f);
    const lean = Math.round(22 * (f - 0.5));
    for (let x = 32 + lean; x < w - 32 + lean; x++) {
      if (interrupted && x >= 39 + lean && y > 34 && y < h - 34) continue;
      const k = Math.PI * 2 * (flat ? 0.16 : 0.054);
      const phase =
        Math.cos((x + y) * k + 0.22) +
        (hatch ? 0 : Math.cos((x + h - y) * k - 0.37));
      const threshold = flat ? -0.94 : (reverse ? -1 : 1) * (f - 0.5) * 2.58;
      const frame =
        x < 39 + lean || x >= w - 39 + lean || y < 34 || y >= h - 34;
      shade(src, x, y, frame || phase < threshold ? 0 : 255);
    }
  }
  return { src, clean };
}

function strokes(src: PNG, cells: SoundCell[]) {
  const { width, height } = src;
  const layer = new PNG({ width, height });
  for (const { x, y, w, h } of cells)
    for (let j = Math.floor(y); j < y + h; j++)
      for (let i = Math.floor(x); i < x + w; i++)
        layer.data[4 * (j * width + i) + 3] = 255;
  return layer;
}

function mean(layer: PNG, { x, y, w, h }: SoundCell) {
  let n = 0,
    total = 0;
  for (let j = Math.floor(y) + 10; j < y + h - 10; j++)
    for (let i = Math.floor(x) + 10; i < x + w - 10; i++) {
      total += layer.data[4 * (j * layer.width + i)];
      n++;
    }
  return total / n;
}

it.each([0.054, 0.161, 0.319])(
  "keeps both phase projections at %s without admitting a single hatch",
  (rate) => {
    const row = (phase: number) =>
      Float64Array.from({ length: 1000 }, (_, i) =>
        Math.cos(i * rate * Math.PI * 2 - phase),
      );
    const a = row(0.76),
      b = row(-1.3);
    const got = screenFrequency(a, b, 1700, 333, 31);
    assert(got);
    expect(got.rate).toBe(rate);
    expect(got.ph1).toBeCloseTo(0.76, 9);
    expect(got.ph2).toBeCloseTo(-1.3, 9);
    expect(got.strength).toBeCloseTo(1000 / 1700, 9);
    expect(
      screenFrequency(a, new Float64Array(1000), 1700, 333, 31),
    ).toBeUndefined();
    expect(!!screenFrequency(a, b, 1700)).toBe(rate >= 0.08 && rate <= 0.2);
  },
);

it.each([false, true])(
  "continues density across the whole word even if Ideogram draws hollow glyphs, reverse=%s",
  (reverse) => {
    const { src, clean } = screened({ reverse });
    const block = {
      ...makeBlock(),
      translatedText: "와하하",
      sourceText: "どっ",
      textRole: "sound" as const,
    };
    const { width, height } = src;
    const work = {
      page: makePage(),
      block,
      item: {
        blockId: block.id,
        sourceText: block.sourceText,
        translatedText: block.translatedText,
      },
      reviewed: true,
      dimensions: { width, height, target: { width, height } },
    };
    const plan = planSample(
      work,
      src,
      block.translatedText,
      false,
      { background: clean },
      false,
    );
    const p = plan.style;
    assert(p);
    expect(plan.proof).toBe("와하하");
    expect(p.keepText).toBe(true);
    expect(p.cells).toHaveLength(3);
    expect(p.cells[0].angle).toBeLessThan(0);
    const alpha = strokes(src, p.cells);
    const initial = Buffer.from(alpha.data);
    const guide = p.display(alpha);
    const final = p.display(alpha, paper(112, 208));
    expect(alpha.data.equals(initial)).toBe(true);
    expect(guide.data.equals(final.data)).toBe(false);
    expect(final.data[3]).toBe(0);
    const levels = p.cells.map((cell) => mean(final, cell));
    if (reverse) levels.reverse();
    expect(levels[0] - levels[1]).toBeGreaterThan(38);
    expect(levels[1] - levels[2]).toBeGreaterThan(38);
    const doubled = strokes(
      paper(width * 2, height * 2),
      p.cells.map(({ x, y, w, h }) => ({
        x: x * 2,
        y: y * 2,
        w: w * 2,
        h: h * 2,
      })),
    );
    const large = p.display(doubled);
    let compared = 0,
      wrong = 0;
    for (const { x, y, w, h } of p.cells)
      for (let j = Math.ceil(y) + 16; j < y + h - 16; j++)
        for (let i = Math.ceil(x) + 16; i < x + w - 16; i++) {
          const original = guide.data[4 * (j * width + i)];
          const enlarged = large.data[8 * (j * width * 2 + i)];
          if (original >= 128 !== enlarged >= 128) wrong++;
          compared++;
        }
    expect(compared).toBeGreaterThan(10000);
    expect(wrong).toBeLessThan(compared * 0.01);
  },
);

it("uses the local frame with a printed style sample, keeping the panel line clear", () => {
  const { src, clean } = screened({ flat: true });
  const local = paper(416, 224),
    background = paper(416, 224);
  for (let x = 0; x < 416; x++) {
    shade(local, x, 24, 0);
    shade(background, x, 24, 0);
  }
  for (let y = 65; y < 145; y++)
    for (let x = 25; x < 117; x++) shade(local, x, y, 0);
  const run = printedScreenRun(src, "쭈우욱", local, clean, local, background);
  assert(run);
  expect(run.arrangement).toContain("left to right");
  expect(run.cells.every((cell) => cell.y > 24)).toBe(true);
  const layer = run.display(strokes(local, run.cells));
  const levels = run.cells.map((c) => mean(layer, c));
  expect(Math.min(...levels)).toBeGreaterThan(165);
  expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(3);
  for (let x = 0; x < 416; x += 8)
    expect(layer.data[4 * (24 * 416 + x) + 3]).toBe(0);
  const one = printedScreenRun(src, "쾅", local, clean, local);
  expect(one?.cells).toHaveLength(1);
});

it.each(["top", "end"] as const)(
  "continues the screen through a narrow %s stroke",
  (gap) => {
    const { src, clean } = screened({ gap });
    const p = printedScreenRun(src, "번쩍", src, clean);
    assert(p);
    const layer = p.display(strokes(src, p.cells));
    expect(mean(layer, p.cells[0])).toBeGreaterThan(mean(layer, p.cells[1]));
  },
);

it("rejects colour, uncertain ownership, unchanged artwork, a single hatching direction, and explicit punctuation", () => {
  const { src, clean } = screened();
  const read = (image: PNG, background?: PNG, text = "콰앙") =>
    printedScreenRun(image, text, src, background);
  expect(read(src)).toBeUndefined();
  expect(read(src, paper(72, 105))).toBeUndefined();
  expect(read(src, src)).toBeUndefined();
  expect(read(src, clean, "콰앙!")).toBeUndefined();
  expect(read(screened({ hatch: true }).src, clean)).toBeUndefined();
  const incomplete = paper();
  src.data.copy(incomplete.data, 0, 0, 4 * src.width * 194);
  expect(read(src, incomplete)).toBeUndefined();
  src.data.copy(incomplete.data, 0, 0, 4 * src.width * 328);
  expect(read(src, incomplete)).toBeUndefined();
  const lines = paper();
  for (let y = 20; y < 395; y += 20)
    for (let x = 10; x < 214; x++) {
      shade(lines, x, y, 0);
      shade(lines, x, y + 1, 0);
    }
  expect(read(lines, clean)).toBeUndefined();
  src.data[0] = 8;
  expect(read(src, clean)).toBeUndefined();
});

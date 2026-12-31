import { separateSoundInk } from "../src/main/pipeline/ideogramLetteringSeparation";
import { PNG } from "pngjs";
import { soundPhrase } from "../src/main/pipeline/ideogramLetteringSoundPhrase";
import { planSoundComposition } from "../src/main/pipeline/ideogramLetteringSoundPlan";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import { generatedScreen } from "../src/main/pipeline/ideogramLetteringScreen";
import { interiorScreen } from "../src/main/pipeline/ideogramLetteringScreenPaper";
import { assert, expect, it } from "vitest";
import { screenedEffect } from "../src/main/pipeline/ideogramLetteringHalftone";
import { solidBrushInk } from "../src/main/pipeline/ideogramLetteringSoundInk";

function screen(vertical = false, rates = [0.22, 0.22], side = 96) {
  const src = new PNG({
    width: vertical ? 256 : 384,
    height: vertical ? 384 : 256,
  });
  src.data.fill(255);
  rates.forEach((rate, i) => {
    const first = 32 + i * 172,
      start = 42 + i * 65;
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++) {
        const offset = vertical
          ? (first + x) * src.width + start + y
          : (start + y) * src.width + first + x;
        const t = rate * Math.PI * 2;
        const wave = Math.round(
          66 + 30 * (Math.cos(t * (x + y)) + Math.cos(t * (x - y))),
        );
        const v = wave > 80 ? 126 : 14;
        src.data.set([v, v, v, 255], 4 * offset);
      }
  });
  return src;
}
it.each([false, true])(
  "keeps source positions, tone, a separate bevel and a transparent margin, vertical=%s",
  (vertical) => {
    const src = screen(vertical);
    const plan = screenedEffect(src, "찌릿");
    assert(plan);
    expect(plan.arrangement).toContain(
      vertical ? "top to bottom" : "left to right",
    );
    expect(plan.cells).toHaveLength(2);
    const layer = new PNG({ width: src.width, height: src.height });
    for (const cell of plan.cells) {
      const x0 = Math.round(cell.x),
        y0 = Math.round(cell.y);
      for (let y = y0; y < y0 + cell.h; y++)
        for (let x = x0; x < x0 + cell.w; x++)
          layer.data[4 * (y * layer.width + x) + 3] = 255;
    }
    const mask = Buffer.from(layer.data);
    const result = plan.display(layer);
    let white = 0,
      dark = 0,
      rim = 0;
    for (let k = 0; k < result.data.length; k += 4) {
      if (!result.data[k + 3]) continue;
      if (!mask[k + 3]) rim++;
      else if (result.data[k] > 205) white++;
      else if (result.data[k] < 50) dark++;
    }
    expect(rim).toBeGreaterThan(300);
    expect(white).toBeGreaterThan(200);
    expect(dark).toBeGreaterThan(900);
    expect(result.data[3]).toBe(0);
    expect(plan.cells[1].x).toBeGreaterThan(plan.cells[0].x);
    expect(plan.cells[1].y).toBeGreaterThan(plan.cells[0].y);
    expect(screenedEffect(src, "빠지직")?.cells.length).toBe(3);
  },
);
it("leaves unrelated tone fragments, uncorrelated periods and a solid stroke untouched", () => {
  expect(screenedEffect(screen(false, [0.18, 0.28]), "쿵쾅")).toBeUndefined();
  expect(screenedEffect(screen(false, [0.22], 55), "쿵쾅")).toBeUndefined();
  expect(screenedEffect(screen(false, [0, 0]), "쿵쾅")).toBeUndefined();
  expect(screenedEffect(screen(), "쾅!")).toBeUndefined();
  const color = screen();
  color.data[0] = 12;
  expect(screenedEffect(color, "쿵쾅")).toBeUndefined();
});
it("does not turn a solid black original into white lettering picked up from the background", () => {
  const source = screen();
  source.data.fill(255);
  expect(solidBrushInk(source)).toBe(false);
  for (let i = 0; i < source.data.length; i += 8)
    source.data.set([15, 15, 15, 255], i);
  expect(solidBrushInk(source)).toBe(true);
});

it("takes the whole ink stroke across a dark patch while ignoring unchanged screen and keeping closed tone", () => {
  const art = screen(),
    src = PNG.sync.read(PNG.sync.write(art));
  const mark = (
    img: PNG,
    x0: number,
    y0: number,
    w: number,
    h: number,
    v: number,
  ) => {
    for (let y = y0; y < y0 + h; y++)
      for (let x = x0; x < x0 + w; x++)
        img.data.set([v, v, v, 255], 4 * (img.width * y + x));
  };
  mark(src, 190, 18, 105, 83, 18);
  mark(art, 232, 18, 18, 83, 12);
  mark(src, 200, 36, 22, 32, 209);
  const before = Buffer.from(src.data);
  const ink = separateSoundInk(src, art);
  expect(ink).not.toBe(src);
  expect(ink.data[(src.width * 24 + 238) * 4]).toBe(18);
  expect(ink.data[(src.width * 47 + 212) * 4]).toBe(209);
  expect(ink.data[(src.width * 65 + 68) * 4]).toBe(255);
  expect(screenedEffect(ink, "팍")).toBeUndefined();
  expect(src.data.equals(before)).toBe(true);
  expect(separateSoundInk(src, src)).toBe(src);
  expect(separateSoundInk(art, src)).toBe(art);
  const blank = PNG.sync.read(PNG.sync.write(art));
  blank.data.fill(255);
  expect(separateSoundInk(art, blank)).toBe(art);
  src.data[44] = 128;
  expect(separateSoundInk(src, art)).toBe(src);
});
it("uses the selected screen for one region without copying the anchor's placement", () => {
  const a = screen(),
    b = screen(true);
  const match = screenedEffect(a, "후욱", b);
  expect(match?.cells).toEqual(screenedEffect(b, "후욱")?.cells);
  b.data.fill(255);
  expect(screenedEffect(a, "후욱", b)?.cells).toHaveLength(2);
});

it("keeps a well-printed light model screen once, rejects paper, a wash and color, and tolerates subpixel fringes", () => {
  const guide = screen(),
    raw = screen();
  for (let i = 0; i < guide.data.length; i += 4) {
    if (guide.data[i] === 255) continue;
    const v = raw.data[i] === 14 ? 240 : 60;
    raw.data.set([v, v, v, 255], i);
    guide.data.set([0, 0, 0, 255], i);
  }
  const flat = PNG.sync.read(PNG.sync.write(guide));
  flat.data.fill(255);
  expect(generatedScreen(flat, raw)).toBeUndefined();
  expect(generatedScreen(guide, flat)).toBeUndefined();
  expect(generatedScreen(guide, guide)).toBeUndefined();
  raw.data[0] = 0;
  const sample = generatedScreen(guide, raw);
  assert(sample);
  expect(raw.data[0]).toBe(255);
  expect(sample.data[0]).toBe(0);
  for (let i = 0; i < raw.data.length; i += 4) raw.data[i] = 238;
  expect(generatedScreen(guide, raw)).toBeUndefined();
  const wash = PNG.sync.read(PNG.sync.write(flat));
  for (let y = 55; y < 90; y++)
    for (let x = 32; x < 128; x++)
      wash.data.set([33, 33, 33, 255], 4 * (y * wash.width + x));
  expect(generatedScreen(guide, wash)).toBeUndefined();
  const close = PNG.sync.read(PNG.sync.write(flat));
  for (let i = 0; i < close.data.length; i += 4)
    close.data.set([240, 240, 240, 255], i);
  expect(generatedScreen(guide, close)).toBeUndefined();
});

it("does not print a background screen through a large open brush stroke", () => {
  const src = screen(false, [0.22], 170);
  // A three-sided stroke, with separated dots on the paper between its arms.
  for (let y = 42; y < 212; y++)
    for (let x = 32; x < 202; x++) {
      const solid = x < 47 || y < 57 || y >= 197;
      const k = 4 * (y * src.width + x);
      const v = solid ? 0 : src.data[k] === 126 ? 168 : 255;
      src.data.set([v, v, v, 255], k);
    }
  expect(screenedEffect(src, "두둥")).toBeUndefined();
});

it("keeps screened lettering across a medial extension and a pair of punctuation marks", () => {
  const src = screen(),
    clean = new PNG({ width: src.width, height: src.height });
  clean.data.fill(255);
  const run = soundPhrase(makeBlock(), src, src, "쿠ー웅!!", src, clean);
  assert(run);
  expect(run.keepText).toBe(true);
  expect(run.cells).toHaveLength(5);
  expect(run.cells[1].w).toBeLessThan(run.cells[0].w);
  expect(run.cells[3].h).toBeLessThan(run.cells[2].h);
  expect(run.cells[4].x).toBeGreaterThan(run.cells[3].x);
  const layer = new PNG({ width: src.width, height: src.height });
  for (let x = 40; x < 120; x++)
    for (let y = 60; y < 150; y++)
      layer.data[4 * (y * layer.width + x) + 3] = 255;
  expect(
    run.display(layer, src).data[4 * (80 * layer.width + 77) + 3],
  ).toBeGreaterThan(190);
  expect(
    soundPhrase(makeBlock(), src, src, "쾅ー!", src, clean),
  ).toBeUndefined();
});

it("isolates sparse erased glyphs inside a stationary outline without using a faint difference as evidence", () => {
  const bg = new PNG({ width: 256, height: 256 });
  bg.data.fill(255);
  function fill(page: PNG, x: number, y: number, w: number, h: number, v = 0) {
    for (let i = y; i < y + h; i++)
      page.data.fill(
        Buffer.from([v, v, v, 255]),
        4 * (i * page.width + x),
        4 * (i * page.width + x + w),
      );
  }
  fill(bg, 30, 30, 196, 196);
  fill(bg, 38, 38, 180, 180, 255);
  const src = PNG.sync.read(PNG.sync.write(bg));
  for (const y of [61, 111, 161]) fill(src, 97, y, 62, 8);
  const result = separateSoundInk(src, bg);
  expect(result.data[4 * (256 * 34 + 100)]).toBe(255);
  expect(result.data[4 * (256 * 62 + 104)]).toBe(0);
  fill(bg, 97, 61, 22, 8);
  fill(bg, 97, 111, 22, 8);
  fill(bg, 97, 161, 22, 8);
  expect(separateSoundInk(src, bg)).toBe(src);
});

it("retains the screen alignment for the reviewed word before considering ordinary handwriting", () => {
  const src = screen(),
    page = makePage(),
    block = {
      ...makeBlock(),
      textRole: "sound" as const,
      sourceText: "ギロッ",
      translatedText: "째릿",
    };
  const { width, height } = src;
  const work = {
    page,
    block,
    item: {
      blockId: block.id,
      sourceText: block.sourceText,
      translatedText: block.translatedText,
    },
    reviewed: true,
    dimensions: { width, height, target: { width, height } },
  };
  const typed = planSoundComposition(
    work,
    src,
    block.translatedText,
    false,
    src,
  );
  const screenPlan = screenedEffect(src, block.translatedText);
  assert(typed && screenPlan);
  expect(typed.cells).toEqual(screenPlan.cells);
  expect(typed.arrangement).toBe(screenPlan.arrangement);
  expect(typed.hand).toBeUndefined();
});

it("keeps the measured black, grey and paper values of an interior screen at the stroke edge", () => {
  const src = screen();
  const interior = interiorScreen(src);
  for (let i = 0; i < 2; i++) {
    const box = Uint32Array.from(
      { length: 96 * 96 },
      (_, n) =>
        (42 + i * 65 + Math.floor(n / 96)) * src.width +
        32 +
        i * 172 +
        (n % 96),
    );
    interior.add(box, box.length);
  }
  const shade = interior.measure();
  assert(shade);
  expect(
    [0, 6, 7, 11, 14, 15, 17, 21].map((x) =>
      shade(47 * src.width + x + 32, 10, 4),
    ),
  ).toEqual([255, 201, 0, 0, 255, 181, 171, 0]);
  expect(shade(47 * src.width + 39, 0, 4)).toBe(255);
});

function imprint(
  opts: {
    side?: number;
    edge?: number;
    period?: number;
    dark?: number;
    count?: number;
    connected?: boolean;
    vertical?: boolean;
    first?: number;
  } = {},
) {
  const { side, edge, period, dark, count, connected, vertical } = {
    side: 95,
    edge: 5,
    period: 5.5,
    dark: 0.93,
    count: 2,
    connected: true,
    vertical: false,
    ...opts,
  };
  const src = new PNG({
    width: vertical ? 256 : 384,
    height: vertical ? 384 : 256,
  });
  src.data.fill(255);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 384; x++) {
      const i = vertical ? x * src.width + y : y * src.width + x;
      let c = 255;
      for (let j = 0; j < count; j++) {
        const x0 = j ? 200 : 55,
          y0 = 40;
        const d = Math.min(x - x0, x0 + side - x, y - y0, y0 + 170 - y);
        const t = (2 * Math.PI) / period;
        const r = Math.cos(t * (x + y)) + Math.cos(t * (x - y));
        if (d >= 0 && d < edge) c = 0;
        if (d >= edge + 2) c = r < -(j ? dark : (opts.first ?? dark)) ? 7 : 255;
      }
      if (connected && x >= 60 && x < 210 && y >= 40 && y < 44) c = 0;
      src.data.set([c, c, c, 255], i * 4);
    }
  }
  return src;
}
it.each([
  { connected: true, vertical: false, period: 5.5 },
  { connected: false, vertical: true, period: 6.8 },
])(
  "transfers the pitch and measured density inside closed outlines, %o",
  (options) => {
    const src = imprint(options);
    const print = screenedEffect(src, "콰앙");
    assert(print);
    const { width, height } = src;
    const layer = new PNG({ width, height });
    const model = new PNG({ width, height });
    for (let y = 28; y < height - 28; y++)
      for (let x = 28; x < width - 28; x++)
        layer.data[(y * width + x) * 4 + 3] = 255;
    const result = print.display(layer, model);
    let count = 0,
      dots = 0,
      atDot = 0,
      atPaper = 0;
    const t = (2 * Math.PI) / options.period;
    for (let y = 48; y < height - 48; y++)
      for (let x = 48; x < width - 48; x++) {
        const v = result.data[4 * (y * width + x)];
        const phase = Math.cos((x + y) * t) + Math.cos((x - y) * t);
        if (v < 128) dots++;
        if (phase < -1.5 && v < 85) atDot++;
        if (phase > 0 && v > 225) atPaper++;
        count++;
      }
    expect(dots / count).toBeGreaterThan(0.14);
    expect(dots / count).toBeLessThan(0.26);
    expect(atDot / count).toBeGreaterThan(0.05);
    expect(atPaper / count).toBeGreaterThan(0.45);
    const at = (x: number, c = 0) =>
      result.data[4 * ((height >> 1) * width + x) + c];
    expect(at(28)).toBe(0);
    expect(at(12, 3)).toBe(0);
    expect(at(width - 12, 3)).toBe(0);
  },
);
it("keeps the existing model path for a mixed fill or a single isolated screen", () => {
  for (const options of [
    { first: -0.1 },
    { count: 1, connected: false },
    { first: 2 },
  ]) {
    const print = screenedEffect(imprint(options), "쾅");
    assert(print);
    expect(print.sample).toBe(generatedScreen);
  }
});
it("leaves a persistent halftone on the page when the brush covering it is removed", () => {
  const ink = screen(),
    paper = screen(),
    plain = screen();
  plain.data.fill(255);
  for (let i = 0; i < paper.data.length; i += 4) {
    const v = Math.min(255, paper.data[i] + 65);
    paper.data.fill(v, i, i + 3);
  }
  expect(screenedEffect(ink, "와앙", ink, paper)).toBeUndefined();
  expect(screenedEffect(ink, "와앙", ink, plain)).toBeDefined();
  expect(screenedEffect(ink, "와앙", ink, ink)).toBeDefined();
  expect(screenedEffect(ink, "와앙", ink, screen(true))).toBeDefined();
});

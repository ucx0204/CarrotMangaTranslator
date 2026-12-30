import { createIdeogramLetteringGuide } from "../src/main/pipeline/ideogramLetteringGuide";
import { reviewedSoundInk } from "../src/main/pipeline/ideogramLetteringSoundInk";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
import { makeBlock } from "./unifiedInpaintingUiFixtures";
import { PNG } from "pngjs";
import { assert, it, expect } from "vitest";
import { columnSamples } from "../src/main/pipeline/ideogramLetteringTitlePanels";
import { titleColumns } from "../src/main/pipeline/ideogramLetteringColumns";
import {
  printedRows,
  splitTitle,
  trackedSoundCells,
  letteringReferenceFrame,
  mapPrintedRows,
} from "../src/main/pipeline/ideogramLetteringTitleEvidence";
import {
  measureColumnInk,
  printColumnInk,
} from "../src/main/pipeline/ideogramLetteringColumnInk";
import {
  runBrush,
  soundPressure,
} from "../src/main/pipeline/ideogramLetteringSoundPen";

it("keeps closing punctuation with the phrase on a long title and honors interior spaces", () => {
  const groups = splitTitle("모험의 끝?! 그 후의 이야기", [
    { capacity: 4 },
    { capacity: 6 },
  ]);
  expect(groups.map((row) => row.map((g) => g.c).join(""))).toEqual([
    "모험의끝?!",
    "그후의이야기",
  ]);
  expect(groups[1].filter((g) => g.space).map((g) => g.c)).toEqual([
    "후",
    "이",
  ]);
});

// Four runs over noisy stock. Individual crosses contain many disconnected
// Japanese-style ink measurements. No page pixels are stored in the tests.
function sheet(tilt = 0.18, color = false) {
  const w = 416,
    h = 512,
    s = new PNG({ width: w, height: h });
  s.data.fill(255);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const shade = ((x * 7 + y * 13) % 105) + 85;
      if (Math.min(x, y, w - 1 - x, h - 1 - y) >= 12)
        s.data.set([shade, shade, shade, 255], (y * w + x) * 4);
      const x0 = x - 68,
        y0 = y - 85,
        col = Math.round(x0 / 92),
        row = Math.round(y0 / 112);
      const u = x0 - 92 * col,
        v = y0 - 112 * row + tilt * u;
      if (col < 0 || col >= 4 || row < 0 || row >= 4) continue;
      const ink =
        (Math.abs(v) < 9 && Math.abs(u) < 36) ||
        (Math.abs(u + tilt * v) < 8 && Math.abs(v) < 36);
      if (Math.abs(u) < 42 && Math.abs(v) < 44)
        s.data.set([255, 255, 255, 255], (y * w + x) * 4);
      if (ink)
        s.data.set(
          color && row !== 2 ? [215, 45, 126, 255] : [12, 12, 12, 255],
          (y * w + x) * 4,
        );
    }
  return s;
}

function blank() {
  const bg = new PNG({ width: 416, height: 512 });
  bg.data.fill(255);
  return bg;
}
it("removes unchanged artwork from color votes and finds the printed rows even on noisy stock", () => {
  const src = sheet(0.18, true),
    bg = blank(),
    samples = columnSamples(src, false);
  expect(printedRows(src, src, samples, false, 20)).toBeUndefined();
  expect(printedRows(src, bg, samples, false, 6)).toBeUndefined();
  const rows = printedRows(src, bg, samples, false, 20);
  assert(rows);
  expect(rows.lines).toHaveLength(4);
  expect(rows.lines.map((v) => Math.round(v.y + v.h / 2))).toEqual(
    [85, 197, 309, 421].map((v) => expect.closeTo(v, -1)),
  );
  const columns = printedRows(src, bg, samples, true, 20);
  assert(columns);
  expect(columns.lines[0].x).toBeGreaterThan(columns.lines[1].x);
  const text = "어느 봄날의 오후 바람이 불어오는 곳에서";
  const plan = titleColumns(
    src,
    text,
    "春",
    { width: 418, height: 426 },
    src,
    bg,
  );
  assert(plan);
  expect(plan.cells).toHaveLength(text.replaceAll(" ", "").length);
  const image = new PNG({ width: 416, height: 512 });
  image.data.fill(255);
  const layer = plan.display(image, src);
  expect(
    layer.data.some((v, i) => !(i % 4) && v > 160 && layer.data[i + 1] < 90),
  ).toBe(true);
  expect(layer.data[3]).toBe(0);
  const other = titleColumns(
    src,
    text,
    "春",
    { width: 418, height: 426 },
    sheet(),
    bg,
  );
  expect(other?.cells.length).toBe(plan.cells.length);
});
it("retains the measured hue and detects reversed text on a colored strip", () => {
  const source = sheet(0.18, true),
    bg = blank();
  const samples = columnSamples(source, false).filter(
    (p) => p.hue >= 0 && p.y < 268,
  );
  for (let y = 380; y < 415; y++)
    for (let x = 100; x < 370; x++) {
      const k = (y * bg.width + x) * 4;
      bg.data.set([220, 55, 121, 255], k);
      source.data.set(
        x % 35 < 19 ? [245, 245, 245, 255] : [220, 55, 121, 255],
        k,
      );
    }
  const plan = printedRows(source, bg, samples, false, 24);
  assert(plan);
  expect(plan.lines[0].ink?.[0]).toBeGreaterThan(175);
  expect(plan.lines.at(-1)?.light).toBe(true);
  expect(plan.lines.at(-1)?.ink).toEqual([255, 255, 255]);
  expect(plan.lines.at(-1)?.w).toBeLessThan(270);
  const white = printColumnInk(new PNG({ width: 416, height: 512 }), [
    { ...plan.lines[0], ink: [255, 255, 255], glow: 0 },
  ]);
  expect(white.data.every((v) => !v)).toBe(true);
});
it("undoes reference padding exactly once and leaves native grids unchanged", () => {
  const target = { width: 160, height: 640 },
    grid = { width: 256, height: 512 };
  const frame = letteringReferenceFrame(grid, target);
  expect(letteringReferenceFrame(grid, grid)).toEqual({
    x: 0,
    y: 0,
    w: 256,
    h: 512,
  });
  const box = {
    x: frame.x + frame.w / 4,
    y: frame.y + frame.h / 4,
    w: frame.w / 2,
    h: frame.h / 2,
  };
  mapPrintedRows([box], grid, target);
  expect(box.x).toBeCloseTo(64);
  expect(box.w).toBeCloseTo(128);
  expect(box.y).toBeCloseTo(128);
  expect(box.h).toBeCloseTo(256);
});
it("separates silver, white, fine ink and colored accents inside a single region", () => {
  const vote = (hue: number, g: number, width: number) =>
    measureColumnInk(
      [{ x: 55, y: 27, width, weight: 1, hue, rgb: [g, g, g] }],
      55,
      27,
      21,
      21,
      true,
    );
  expect(vote(-3, 175, 9).ink).toEqual([175, 175, 175]);
  expect(vote(-1, 253, 34).scale).toBeGreaterThan(1.25);
  expect(vote(-2, 0, 5).scale).toBeLessThan(1);
  expect(vote(-3, 74, 5).ink).toEqual([74, 74, 74]);
  expect(vote(3, 181, 5).scale).toBe(1);
});
it("applies only a legible brush to every cell and preserves the original sheet if a glyph cannot be drawn", () => {
  const sample = sheet();
  expect(runBrush(sample, "해!")).toBeUndefined();
  expect(runBrush(sheet(0), "소리")).toBeUndefined();
  expect(runBrush(sheet(0.18, true), "소리")).toBeUndefined();
  const draw = runBrush(sample, "소리 소리");
  assert(draw);
  const out = blank(),
    before = Buffer.from(out.data);
  const boxes = Array.from({ length: 4 }, (_, i) => ({
    x: 36 + 168 * (i % 2),
    y: 36 + 168 * Math.floor(i / 2),
    w: 124,
    h: 124,
  }));
  draw(
    out,
    boxes.map((p, i) => (i === 1 ? { ...p, w: 5 } : p)),
  );
  expect(out.data.equals(before)).toBe(true);
  draw(out, boxes);
  expect(out.data.equals(before)).toBe(false);
  expect(out.data[3]).toBe(255);
  const preview = soundPressure(out);
  expect(preview.data.equals(out.data)).toBe(true);
  const pressure = soundPressure(out, sample);
  expect(pressure.data.equals(preview.data)).toBe(false);
  expect(
    pressure.data.every((v, i) => i % 4 !== 3 || !v || out.data[i] > 0),
  ).toBe(true);
});

it("uses the original pen only on solid black lettering with a legible source", () => {
  const block = toPlainSoundEffectBlock({
    ...makeBlock(),
    textColor: "#111111",
    sourceText: "どん",
    translatedText: "파박",
  });
  const src = sheet(),
    template = new PNG({ width: 416, height: 512 });
  for (let y = 184; y < 328; y++)
    for (let x = 62; x < 354; x++)
      if (x < 196 || x >= 220) template.data[4 * (y * 416 + x) + 3] = 255;
  const sound = reviewedSoundInk(block, src, src);
  assert(sound);
  const layout = { title: true, vertical: false, text: block.translatedText };
  const face = { plain: false, sound };
  const guide = createIdeogramLetteringGuide(
    src,
    template,
    true,
    layout,
    undefined,
    face,
  );
  expect(guide.paint?.brush).toBeDefined();
  const plain = createIdeogramLetteringGuide(
    blank(),
    template,
    true,
    { ...layout, brush: { auto: true } },
    undefined,
    face,
  );
  expect(plain.paint).toBeUndefined();
});

function tracks(lanes: number[], tilt = -0.26, width = 62, spread = 330) {
  const image = blank();
  for (const [i, left] of lanes.entries()) {
    const first = 46 + i * 72;
    for (let y = first; y < first + spread; y++)
      for (let x = 0; x < width; x++) {
        const p = Math.round(left + x + (y - first) * tilt);
        if (p < 0 || p >= image.width) continue;
        image.data.set([0, 0, 0, 255], 4 * (image.width * y + p));
      }
  }
  return image;
}
it("follows the distinct ends of sloped parallel sounds and leaves space for each ellipsis", () => {
  const spoken = ["소곤…", "소곤…"];
  const src = tracks([300, 130]),
    bg = blank();
  const cells = trackedSoundCells(src, bg, spoken, true);
  assert(cells);
  expect(cells).toHaveLength(6);
  expect(cells[2].angle).toBeCloseTo(Math.PI / 2);
  expect(cells[2].y).toBeLessThan(cells[5].y - 42);
  expect(cells[0].x).toBeGreaterThan(cells[1].x);
  expect(cells[1].x).toBeGreaterThan(cells[3].x + cells[3].w);
  expect(cells[2].h).toBeLessThan(cells[1].h);
  expect(trackedSoundCells(src, bg, ["톡"], true)).toBeUndefined();
  expect(trackedSoundCells(bg, bg, spoken, true)).toBeUndefined();
  expect(trackedSoundCells(src, bg, spoken, false)).toBeUndefined();
  expect(trackedSoundCells(src, undefined, spoken, true)).toBeUndefined();
  expect(trackedSoundCells(src, bg, ["no"], false)).toBeUndefined();
  expect(
    trackedSoundCells(tracks([167], 0), bg, ["쩌적"], false),
  ).toBeUndefined();
  expect(
    trackedSoundCells(tracks([167], 0), bg, ["쩌적…"], false),
  ).toHaveLength(3);
  expect(
    trackedSoundCells(tracks([10], 0, 365, 260), bg, ["쩌적…"], false),
  ).toBeUndefined();
});
it("reserves only the affected beat at a neighboring dialogue box and never stretches a glyph across it", () => {
  const src = tracks([205], -0.32, 96, 415);
  const bg = blank(),
    frame = { x: 0, y: 0, w: bg.width, h: bg.height };
  const safe = (left: number, right: number) =>
    trackedSoundCells(src, bg, ["찌지직"], false, {
      boxes: [{ left, right, top: 200, bottom: 311 }],
      frame,
    });
  const left = safe(0, 178),
    right = safe(198, 416),
    plain = safe(0, 22);
  assert(left && right && plain);
  expect(left[1].x).toBeGreaterThan(178);
  expect(right[1].x + right[1].w).toBeLessThan(198);
  expect(left[1].y).toBe(plain[1].y);
  expect(safe(0, 400)).toEqual(plain);
  expect(safe(396, 412)).toEqual(plain);
});

it("keeps the entire white caption over the supported span of a notched ribbon", () => {
  const source = sheet(0.18, true),
    bg = blank();
  const samples = columnSamples(source, false).filter(
    (p) => p.hue >= 0 && p.y < 268,
  );
  for (let y = 380; y < 415; y++)
    for (let x = 80; x < 370; x++) {
      if (x < 128 && Math.abs(y - 397) < 11) continue;
      const k = (y * bg.width + x) * 4;
      bg.data.set([220, 55, 121, 255], k);
      source.data.set(
        x % 35 < 19 ? [245, 245, 245, 255] : [220, 55, 121, 255],
        k,
      );
    }
  const plan = printedRows(source, bg, samples, false, 24);
  const ribbon = plan?.lines.at(-1);
  assert(ribbon?.light);
  expect(ribbon.x).toBeGreaterThanOrEqual(128);
  expect(ribbon.x + ribbon.w).toBeLessThan(370);
  expect(ribbon.w).toBeGreaterThan(190);
  // If the support is interrupted at the center, a short color island
  // must not collapse the line or steal its words.
  for (let y = 380; y < 415; y++)
    bg.data.fill(255, 4 * (y * bg.width + 215), 4 * (y * bg.width + 233));
  const broken = printedRows(source, bg, samples, false, 24)?.lines.at(-1);
  assert(broken?.light);
  expect(broken.w).toBeGreaterThan(200);
});

it("does not invent a reverse subtitle on a plain background below two erased lines", () => {
  const src = sheet(0.18, true),
    bg = blank();
  const strokes = columnSamples(src, false).filter(
    (p) => p.hue >= 0 && p.y < 245,
  );
  src.data.fill(255, 4 * src.width * 245);
  const measured = printedRows(src, bg, strokes, false, 12);
  expect(measured?.lines).toHaveLength(2);
  expect(measured?.lines.some((line) => line.light)).toBe(false);
});

it("does not compare ink to a missing or differently sampled cleared frame", () => {
  const src = sheet();
  for (const bg of [
    undefined,
    new PNG({ width: 417, height: 512 }),
    new PNG({ width: 416, height: 511 }),
  ])
    expect(
      printedRows(src, bg, columnSamples(src, false), false, 23),
    ).toBeUndefined();
});

it("prints the tips of rotated title strokes and stays within the layer for edge cells", () => {
  const layer = new PNG({ width: 100, height: 80 });
  const at = (x: number, y: number) => (y * layer.width + x) * 4;
  layer.data[at(34, 14) + 3] = 255;
  layer.data[at(4, 1) + 3] = 255;
  const base = {
    ink: [48, 75, 120] as [number, number, number],
    x: 20,
    y: 20,
    w: 56,
    h: 28,
    glow: 0,
  };
  const render = printColumnInk(layer, [
    { ...base, angle: -0.34 },
    { ...base, x: 0, y: 0, w: 10, h: 8, angle: 0.21 },
  ]);
  expect(Array.from(render.data.subarray(at(34, 14), at(34, 14) + 4))).toEqual([
    ...base.ink,
    255,
  ]);
  expect(render.data[at(4, 1) + 3]).toBe(255);
  const straight = printColumnInk(layer, [{ ...base, angle: Math.PI / 2 }]);
  expect(straight.data[at(34, 14) + 3]).toBe(0);
});

it("backs a fine Hangul stroke on patterned stock without changing the ink or flattening distant paper", () => {
  const mask = new PNG({ width: 36, height: 42 });
  const at = (x: number, y: number) => (y * mask.width + x) * 4;
  for (let y = 10; y < 32; y++) mask.data[at(17, y) + 3] = 255;
  const cell = {
    x: 4,
    y: 4,
    w: 28,
    h: 34,
    ink: [6, 9, 15] as [number, number, number],
    glow: 0.085,
  };
  const soft = printColumnInk(mask, [cell]);
  const rim = printColumnInk(mask, [{ ...cell, paperEdge: true }]);
  expect(rim.data[at(17, 17) + 1]).toBe(9);
  expect(rim.data[at(18, 17) + 3]).toBe(255);
  expect(rim.data[at(19, 17) + 3]).toBeGreaterThan(soft.data[at(19, 17) + 3]);
  expect(rim.data[at(20, 17) + 3]).toBe(255);
  expect(rim.data[at(24, 17) + 3]).toBe(0);
});

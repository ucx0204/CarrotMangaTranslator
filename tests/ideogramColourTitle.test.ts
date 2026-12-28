import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { colourTitleBands } from "../src/main/ideogramTitleBands";
import { colourTitle } from "../src/main/pipeline/ideogramLetteringColourTitle";
import { planSoundComposition } from "../src/main/pipeline/ideogramLetteringSoundPlan";
import { selectedLetteringBlocks } from "../src/main/pipeline/ideogramLetteringTemplate";
import type { ColumnCell } from "../src/main/pipeline/ideogramLetteringColumnInk";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import {
  cover,
  frame,
  putInk,
  titleText,
  translated,
} from "./ideogramTitleBands.fixture";

const size = { width: frame.w, height: frame.h };
const blank = () => new PNG(size);

it("measures chroma in frame coordinates on either native or model pixels without consuming furigana", () => {
  const src = cover();
  const m = colourTitleBands(src, frame, titleText);
  assert.isDefined(m);
  expect(m.rows.map((r) => [r.plate, r.headline])).toEqual([
    [true, false],
    [false, true],
    [false, false],
  ]);
  expect(m.ink[66 * frame.w + 72]).toBe(1);
  const other = new PNG({ width: frame.w + 100, height: frame.h + 100 });
  PNG.bitblt(src, other, 0, 0, src.width, src.height, 39, 57);
  for (let k = 0; k < other.data.length; k += 4) {
    const red = other.data[k];
    other.data[k] = other.data[k + 2];
    other.data[k + 2] = red;
  }
  const offset = colourTitleBands(other, { ...frame, x: 39, y: 57 }, titleText);
  expect(offset?.rows).toEqual(m.rows);
  expect(Buffer.from(offset?.ink ?? []).equals(Buffer.from(m.ink))).toBe(true);
  expect(
    colourTitleBands(src, frame, titleText + "\nふりがな")?.rows.length,
  ).toBe(4);
});

it("retains syllable order, measured colour changes, label contrast and the dominant row", () => {
  const src = cover(),
    work = colourTitle(src, size, translated, titleText);
  assert.isDefined(work);
  const cells = work.cells as ColumnCell[];
  expect(cells).toHaveLength(translated.replace(/\s/gu, "").length);
  const label = cells.slice(0, 6),
    headline = cells.slice(6, 9),
    small = cells.slice(9);
  expect(label.every((c) => c.y < 45)).toBe(true);
  expect(headline.every((c) => c.h > 145 && c.y > 88 && c.y < 108)).toBe(true);
  expect(small.every((c) => c.y > 300 && c.h < 40)).toBe(true);
  expect(headline[0].ink[0]).toBeGreaterThan(headline[2].ink[0] + 60);
  expect(headline[2].ink[2]).toBeGreaterThan(headline[0].ink[2] + 60);
  for (const line of [label, headline, small]) {
    for (let i = 1; i < line.length; i++)
      expect(line[i].x).toBeGreaterThan(line[i - 1].x + line[i - 1].w);
  }
  const empty = work.display(blank());
  const at = (img: PNG, x: number, y: number) => [
    ...img.data.subarray(4 * (img.width * y + x), 4 * (img.width * y + x + 1)),
  ];
  expect(at(empty, 43, 23)).toEqual([250, 202, 64, 255]);
  expect(at(empty, 48, 160)[3]).toBe(0);
  const mask = blank();
  for (const c of cells)
    putInk(
      mask,
      {
        x: Math.ceil(c.x + 1),
        y: Math.ceil(c.y + 1),
        w: 6,
        h: Math.floor(c.h) - 2,
      },
      [0, 0, 0],
    );
  const result = work.display(mask, src);
  expect(at(result, Math.ceil(cells[0].x) + 3, 26)[0]).toBeLessThan(200);
  expect(at(result, Math.ceil(cells[6].x) + 11, 150)[3]).toBeGreaterThan(100);
  expect(at(result, 0, 0)[3]).toBe(0);
});

it("reads neutral type from a coloured strip without confusing it with the trim", () => {
  for (const [stock, letter] of [
    [[34, 45, 136], 255],
    [[235, 149, 72], 0],
  ] as const) {
    for (const printed of [true, false]) {
      const src = cover();
      putInk(src, { x: 20, y: 8, w: 246, h: 39 }, [...stock]);
      if (printed)
        for (let i = 0; i < 7; i++)
          putInk(src, { x: 42 + 30 * i, y: 15, w: 7, h: 24 }, [
            letter,
            letter,
            letter,
          ]);
      const composition = colourTitle(src, size, translated, titleText);
      assert.isDefined(composition);
      const [first] = composition.cells as ColumnCell[];
      expect(Math.abs(first.ink[0] - letter)).toBeLessThan(20);
    }
  }
});

it("samples disjoint lettering over dark artwork without adding a white wash", () => {
  const src = cover();
  for (let i = 0; i < src.data.length; i += 4)
    if (src.data[i] === 255) src.data.fill(22, i, i + 3);
  putInk(src, { x: 139, y: 94, w: 100, h: 166 }, [22, 22, 22]);
  const work = colourTitle(src, size, translated, titleText);
  assert.isDefined(work);
  const mask = blank();
  const c = work.cells[6];
  const x = Math.ceil(c.x) + 4,
    y = Math.ceil(c.y) + 15;
  putInk(mask, { x, y, w: 5, h: 51 }, [0, 0, 0]);
  expect(work.display(mask).data[4 * ((y + 25) * frame.w + x + 9) + 3]).toBe(0);
});

it("adjusts strong vertical-to-horizontal contrast without losing a thin, disconnected stroke", () => {
  const composition = colourTitle(cover(), size, translated, titleText);
  assert.isDefined(composition?.shape);
  const boxes = composition.cells.map((_, i) => ({
    x: 12 + i * 111,
    y: 10,
    w: 95,
    h: 120,
  }));
  const sheet = new PNG({ width: boxes.length * 111, height: 146 });
  for (const { x, y } of boxes) {
    putInk(sheet, { x: x + 8, y, w: 10, h: 120 }, [0, 0, 0]);
    putInk(sheet, { x, y: y + 25, w: 90, h: 11 }, [0, 0, 0]);
  }
  putInk(sheet, { x: boxes[7].x + 44, y: 103, w: 40, h: 1 }, [0, 0, 0]);
  const before = Buffer.from(sheet.data);
  composition.shape(sheet, boxes);
  expect(sheet.data.equals(before)).toBe(false);
  for (const { x, y } of boxes)
    expect(sheet.data[4 * ((y + 29) * sheet.width + x - 1) + 3]).toBe(0);
  expect(sheet.data[4 * (103 * sheet.width + boxes[7].x + 59) + 3]).toBe(255);
  const regular = colourTitle(cover(true, false), size, translated, titleText);
  expect(regular?.fineSerifs).toBe(false);
});

it("handles two nonuniform rows with no plate, optional clean background and no forced wrapping", () => {
  const src = cover(false);
  const sourceText = titleText.split("\n").slice(1).join("\n");
  const text = translated.split("\n").slice(1).join("\n");
  const block = {
    ...makeBlock(),
    sourceText,
    translatedText: text,
    textRole: "sound" as const,
    bbox: { x: 0, y: 0, w: 1000, h: 1000 },
  };
  const page = { ...makePage(), ...size, blocks: [block] };
  const [work] = selectedLetteringBlocks(page, [block.id], true);
  for (const background of [blank(), undefined]) {
    const plan = planSoundComposition(work, src, text, false, src, background);
    expect(plan?.cells.length).toBe(text.replace(/\s/gu, "").length);
    expect(plan?.cells[0].h).toBeGreaterThan(140);
  }
  const flatText = text.replace("\n", " ");
  expect(colourTitle(src, size, flatText, sourceText)?.cells.length).toBe(
    flatText.replace(/\s/gu, "").length,
  );
  expect(colourTitle(src, size, translated, sourceText)).toBeUndefined();
  expect(
    colourTitle(src, size, text + "\n\n다음 줄", sourceText),
  ).toBeUndefined();
  const explicit = planSoundComposition(work, src, text, true, src, blank());
  expect(explicit).toBeUndefined();
});

it("rejects competing titles, body stripes, and sparse or overloaded colour fields", () => {
  const competitor = cover();
  putInk(competitor, { x: 64, y: 278, w: 6, h: 109 }, [220, 69, 45]);
  const stripe = cover();
  putInk(stripe, { x: 40, y: 132, w: 520, h: 29 }, [196, 94, 17]);
  const sparse = blank();
  for (const y of [34, 251])
    for (const x of [94, 470])
      putInk(sparse, { x, y, w: 6, h: y === 34 ? 166 : 40 }, [97, 158, 24]);
  const heavy = cover();
  putInk(heavy, { x: 20, y: 8, w: 556, h: 39 }, [198, 91, 67]);
  for (let i = 0; i < 16; i++)
    putInk(heavy, { x: 40 + i * 32, y: 94, w: 13, h: 166 }, [160, 79, 11]);
  putInk(heavy, { x: 62, y: 309, w: 460, h: 34 }, [154, 79, 41]);
  for (const src of [competitor, stripe, sparse, heavy])
    expect(colourTitleBands(src, frame, "長い表紙の見出し")).toBeUndefined();
});

it("keeps ordinary text, photos, unsupported size and mismatched rows on the existing path", () => {
  const almost = cover();
  putInk(almost, { x: 0, y: 48, w: 608, h: 342 }, [172, 123, 83]);
  const plain = blank();
  plain.data.fill(220);
  const inconsistent = cover();
  putInk(inconsistent, { x: 7, y: 215, w: 590, h: 60 }, [203, 100, 87]);
  for (const src of [plain, almost, inconsistent])
    expect(colourTitleBands(src, frame, titleText)).toBeUndefined();
  expect(colourTitleBands(cover(), frame, "短い")).toBeUndefined();
  expect(
    colourTitleBands(cover(), { ...frame, w: 208 }, titleText),
  ).toBeUndefined();
  expect(
    colourTitleBands(cover(), frame, "第一話\n単独の見出し"),
  ).toBeUndefined();
  expect(colourTitle(plain, size, translated, titleText)).toBeUndefined();
});

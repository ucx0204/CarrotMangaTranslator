import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { makeBlock } from "./unifiedInpaintingUiFixtures";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
import { clearedPoints } from "../src/main/pipeline/ideogramLetteringSoundClusters";
import { phrasePen } from "../src/main/pipeline/ideogramLetteringSoundMotion";
import {
  measureSoundTrail,
  anchoredBeats,
  sustainedSound,
  soundFrames,
} from "../src/main/pipeline/ideogramLetteringSoundTrail";

function paper(width = 320, height = 300) {
  const page = new PNG({ width, height });
  page.data.fill(255);
  return page;
}
function box(s: PNG, x: number, y: number, w = 10, h = w) {
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++)
      s.data.fill(0, (i + j * s.width) * 4, (i + j * s.width) * 4 + 3);
}
function word(src: PNG, x = 238, y = 244, dx = 29, dy = 5) {
  for (let k = 0; k < 3; k++) box(src, x + k * dx, y + k * dy);
  return src;
}
function strokes() {
  const src = paper();
  for (let j = 0; j < 90; j++) {
    box(src, 45 + Math.floor(j * 0.23), 26 + j, 13, 1);
    box(src, 118 - Math.floor(j * 0.42), 36 + j, 13, 1);
    box(src, 109 + Math.floor(j * 0.34), 151 + j, 11, 1);
    box(src, 207 - Math.floor(j * 0.27), 157 + j, 15, 1);
  }
  return src;
}
function plan(src: PNG, clean = paper(), original = "ポツ…", text = "멈칫…") {
  const field = clearedPoints(src, clean, src);
  assert(field);
  return measureSoundTrail(src, clean, src, text, original, field.points);
}
it("lets a diagonal word descend in a wide selection while the three dots run across the foot", () => {
  const src = word(strokes()),
    clean = paper();
  const move = plan(src);
  assert(move?.vertical);
  expect(move.mark.x).toBeCloseTo(272);
  expect(move.mark.y).toBeCloseTo(254);
  expect(move.mark.angle).toBeCloseTo(Math.atan2(5, 29));
  expect(move.points.every((p) => p.x < 227)).toBe(true);
  const block = toPlainSoundEffectBlock({
    ...makeBlock(),
    sourceText: "ガタ…",
    translatedText: "덜컹…",
  });
  const cells = [30, 131, 232].map((x) => ({ x, y: 119, w: 67, h: 81 }));
  const run = {
    cells,
    keepText: true,
    arrangement: "horizontal",
    fontFamily: block.fontFamily,
    display: (img: PNG) => img,
  };
  const input = Buffer.from(src.data);
  const arranged = phrasePen(run, block, src, src, "덜컹…", src, clean);
  assert(arranged?.hand);
  const [first, last, end] = arranged.cells;
  expect(first.y + first.h).toBeLessThan(last.y + 10);
  expect(last.x).toBeGreaterThan(first.x + 25);
  expect(end.x + end.w / 2).toBeGreaterThan(259);
  expect(end.y + end.h / 2).toBeGreaterThan(240);
  expect(src.data.equals(input)).toBe(true);
  expect(cells.map((c) => c.y)).toEqual([119, 119, 119]);
  expect(
    phrasePen(
      run,
      { ...block, sourceText: "ガタ" },
      src,
      src,
      "덜컹…",
      src,
      clean,
    )?.cells,
  ).toBe(cells);
});
it("recognizes both a vertical terminal and a shallow run without changing the source wording", () => {
  const tall = word(paper(172, 340), 118, 243, 3, 31);
  box(tall, 21, 30, 27, 130);
  box(tall, 63, 165, 42, 47);
  expect(plan(tall, paper(172, 340), "トト・・・", "터벅⋯")?.vertical).toBe(
    true,
  );
  const across = word(paper(), 232, 130);
  box(across, 20, 102, 86, 32);
  box(across, 131, 94, 71, 83);
  expect(plan(across, paper(), "カサ...")?.vertical).toBe(false);
});
it("leaves the established rhythm alone when the marks are on the paper, incomplete or ambiguous", () => {
  const src = word(strokes()),
    clean = paper();
  expect(plan(src, clean, "ズキ…", "흠!")).toBeUndefined();
  expect(plan(src, clean, "ズキ！")).toBeUndefined();
  expect(
    measureSoundTrail(src, clean, src, "터벅…", "と…", [{ x: 42, y: 69 }]),
  ).toBeUndefined();
  box(clean, 267, 249);
  expect(plan(src, clean)).toBeUndefined();
  expect(plan(word(src, 230, 164, 29, 4))).toBeUndefined();
  const screen = strokes();
  for (let j = 0; j < 6; j++)
    for (let i = 0; i < 6; i++) box(screen, 212 + 16 * i, 98 + 16 * j, 7);
  expect(plan(screen)).toBeUndefined();
  expect(plan(word(strokes(), 50, 159, 24, 3))).toBeUndefined();
});
it("keeps a panel border from dragging the final syllable into the gutter", () => {
  const a = { x: 32, y: 73, w: 41, h: 57 };
  const cells = [a, { ...a, angle: 0.1 }, a];
  const points = [
    { x: 0, y: 13 },
    { x: 161, y: 126 },
  ];
  expect(anchoredBeats(points, paper(), false, cells)).toBeUndefined();
  expect(anchoredBeats(points, paper(), true, cells)).toEqual([
    { x: 52.5, y: 101.5, w: 41, h: 57, angle: 0 },
    { x: 52.5, y: 101.5, w: 41, h: 57, angle: 0.1 },
  ]);
  expect(soundFrames(paper(), points, 2, false)).toBeUndefined();
  expect(soundFrames(paper(), points, 1, true)).toHaveLength(1);
  expect(soundFrames(paper(), points.slice(0, 1), 1, true)).toBeUndefined();
});

it("uses the body height, and the dash length, when Korean replaces a sustained horizontal vowel", () => {
  const src = paper(576, 180),
    clean = paper(576, 180);
  box(src, 48, 34, 90, 113);
  box(src, 190, 53, 76, 94);
  box(src, 311, 98, 219, 9);
  const field = clearedPoints(src, clean, src);
  assert(field);
  const first = { x: 48, y: 34, w: 90, h: 113 },
    second = { x: 190, y: 53, w: 76, h: 94 },
    bar = { x: 311, y: 98, w: 219, h: 9 };
  const cells = sustainedSound(src, field.points, "으아악!", [
    first,
    first,
    second,
    bar,
  ]);
  expect(cells).toHaveLength(4);
  expect(cells[2].h).toBeGreaterThan(68);
  expect(cells[2].w).toBeGreaterThan(100);
  expect(cells[2].x).toBeGreaterThan(cells[1].x + cells[1].w);
  expect(cells[3].x).toBeGreaterThan(cells[2].x + cells[2].w);
  const plain = sustainedSound(src, field.points, "주우욱", [
    first,
    second,
    bar,
  ]);
  expect(plain).toHaveLength(3);
  expect(plain[2].w).toBe(bar.w);
  expect(plain[2].h).toBeCloseTo(cells[2].h);
  const upright = [first, second, { ...bar, y: 1 }];
  expect(sustainedSound(src, field.points, "쭈우욱", upright)).toBe(upright);
  const short = [first, bar];
  expect(sustainedSound(src, field.points, "악!", short)).toBe(short);
  const unmarked = [first, second, bar];
  expect(sustainedSound(src, [], "쭈우욱", unmarked)).toBe(unmarked);
  expect(
    sustainedSound(
      src,
      field.points.filter((p) => p.x < 99),
      "쭈우욱",
      unmarked,
    ),
  ).toBe(unmarked);
  expect(sustainedSound(src, field.points, "으악", [first, second])[1]).toBe(
    second,
  );
});

it("recognizes a continuous dash even when a closing mark raises its bounds", () => {
  const src = paper(576, 180),
    clean = paper(576, 180);
  box(src, 48, 34, 90, 113);
  box(src, 190, 53, 76, 94);
  box(src, 311, 98, 219, 9);
  box(src, 501, 118, 9, 21);
  const field = clearedPoints(src, clean, src);
  assert(field);
  const beat = { x: 48, y: 34, w: 90, h: 113 };
  const bar = { x: 311, y: 98, w: 219, h: 41 };
  const cells = [beat, beat, { x: 190, y: 53, w: 76, h: 94 }, bar];
  const result = sustainedSound(src, field.points, "끄아악!", cells);
  expect(result[2].h).toBeGreaterThan(69);
  expect(result[3].x).toBeGreaterThan(result[2].x + result[2].w);
  expect(sustainedSound(src, field.points, "끄아아악", cells)).toBe(cells);
  const fragmented = field.points.filter((p) => p.x < 386 || p.x > 454);
  expect(sustainedSound(src, fragmented, "끄아악?", cells)).toBe(cells);
  expect(
    sustainedSound(
      src,
      field.points.filter((p) => p.x < 350),
      "끄아악!",
      cells,
    ),
  ).toBe(cells);
  expect(
    sustainedSound(
      src,
      field.points.filter((p) => p.x < 300),
      "끄아악!",
      cells,
    ),
  ).toBe(cells);
  expect(sustainedSound(src, field.points, "", [])).toEqual([]);
});

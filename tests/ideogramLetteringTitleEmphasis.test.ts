import { assert, expect, it } from "vitest";
import type { RGB } from "../src/main/pipeline/ideogramLetteringPixels";
import {
  emphasizedRow,
  ruledTitleRow,
} from "../src/main/pipeline/ideogramLetteringTitleEmphasis";
import {
  splitTitle,
  type InkLine,
} from "../src/main/pipeline/ideogramLetteringTitleEvidence";

type Marks = Parameters<typeof emphasizedRow>[1];
const line: InkLine = { x: 0, y: 0, w: 360, h: 80, capacity: 10, slope: 0 };
const black: RGB = [21, 20, 18];
const red: RGB = [198, 29, 54];
const blue: RGB = [56, 90, 183];

// Stroke centers sampled along a run of small or large print.
function run(x: number, y: number, w: number, h: number, ink: RGB, weight = 1) {
  const points: Marks = [];
  for (let u = x; u <= x + w; u += 4)
    for (let v = y; v <= y + h; v += 4)
      points.push({
        x: u,
        y: v,
        width: 4 * weight,
        weight,
        hue: ink === black ? -2 : 1,
        rgb: ink,
      });
  return points;
}

function word(text: string) {
  return splitTitle(text, [line])[0];
}

it("keeps the rotated outer row inside the mapped lettering frame", () => {
  const frame = { x: 16, y: 28, w: 360, h: 220 };
  const projection = { frame, sx: 1.1, sy: 1.3 };
  const row = { ...line, x: 34, y: 20, h: 64, slope: -0.21 };
  const cells = ruledTitleRow(row, [], word("밤하늘의 별빛!"), 0, projection);
  assert(cells);
  const angle = Math.atan((row.slope * projection.sy) / projection.sx);
  for (const c of cells) {
    expect(c.angle).toBeCloseTo(angle);
    const extent =
      (Math.abs(Math.sin(angle)) * c.w * projection.sx +
        Math.cos(angle) * c.h * projection.sy) /
      2;
    const center = (c.y + c.h / 2 - frame.y) * projection.sy;
    expect(center - extent).toBeGreaterThan(0.99);
    expect(c.x).toBeGreaterThanOrEqual(frame.x);
    expect(c.x + c.w).toBeLessThanOrEqual(frame.x + frame.w);
  }
  expect(cells[6].w).toBeLessThan(cells[5].w);
  expect(cells[6].h).toBe(cells[5].h);
  expect(cells[4].x - cells[3].x).toBeGreaterThan(cells[3].x - cells[2].x);
});

it("declines text too long to keep height and lines wider than the crop", () => {
  const frame = { x: 0, y: 0, w: 360, h: 220 };
  const projection = { frame, sx: 1, sy: 1 };
  const row = { ...line, slope: undefined };
  const short = word("우리 우주로");
  expect(ruledTitleRow(row, [], short, 1, projection)?.[0].angle).toBe(0);
  expect(
    ruledTitleRow({ ...row, w: 402 }, [], short, 1, projection),
  ).toBeUndefined();
  expect(
    ruledTitleRow(
      row,
      [],
      word("한 줄에 다 들어가지 않을 만큼 너무 긴 제목"),
      1,
      projection,
    ),
  ).toBeUndefined();
});

const twoColors = [
  ...run(8, 20, 160, 40, blue, 0.8),
  ...run(170, 6, 180, 68, red, 2),
];

it("fits two short black rows beside one tall accented word, in reading order", () => {
  const samples = [
    ...run(8, 6, 148, 24, black),
    ...run(50, 46, 108, 28, black),
    ...run(178, 8, 172, 64, red, 2),
  ];
  const cells = emphasizedRow(line, samples, word("어느 늦은 오후의 편지"));
  assert(cells);
  expect(cells).toHaveLength(9);
  const top = cells.slice(0, 4);
  const bottom = cells.slice(4, 7);
  const accent = cells.slice(7);
  expect(Math.max(...top.map((c) => c.y + c.h))).toBeLessThan(
    Math.min(...bottom.map((c) => c.y)),
  );
  expect(bottom[0].x).toBeGreaterThan(top[0].x);
  for (const row of [top, bottom, accent]) {
    for (const [i, cell] of row.entries()) {
      expect(cell.ink).toEqual(row === accent ? red : black);
      if (i) expect(row[i - 1].x + row[i - 1].w).toBeLessThanOrEqual(cell.x);
    }
  }
  for (const small of [...top, ...bottom]) {
    expect(small.x + small.w).toBeLessThan(accent[0].x);
    expect(small.h).toBeLessThan(accent[0].h);
  }
  expect(accent[0].y).toBeLessThan(top[0].y + top[0].h);
  expect(accent[0].y + accent[0].h).toBeGreaterThan(bottom[0].y);
});

it("preserves the space and low comma before a heavier color change", () => {
  const cells = emphasizedRow(line, twoColors, word("오늘 밤, 첫눈"));
  assert(cells);
  expect(cells.map((cell) => cell.ink)).toEqual([
    blue,
    blue,
    blue,
    blue,
    red,
    red,
  ]);
  const [first, second, night, comma, accent] = cells;
  expect(night.x - (second.x + second.w)).toBeGreaterThan(
    second.x - (first.x + first.w),
  );
  expect(comma.w).toBeLessThan(night.w);
  expect(comma.h).toBeLessThan(night.h);
  expect(comma.y).toBeGreaterThan(night.y);
  expect(comma.x + comma.w).toBeLessThanOrEqual(accent.x);
  expect(accent.h).toBeGreaterThan(night.h);
});

it("assigns a small contrasting particle to the syllable before a word break", () => {
  const samples = [
    ...run(8, 6, 145, 68, black, 2),
    ...run(160, 27, 28, 28, blue),
    ...run(198, 6, 148, 64, red, 2),
  ];
  const cells = emphasizedRow(line, samples, word("황혼의 우체부"));
  assert(cells);
  expect(cells.map((c) => c.ink)).toEqual([black, black, blue, red, red, red]);
  expect(cells[2].h).toBeLessThan(cells[1].h);
  expect(cells[2].h).toBeLessThan(cells[3].h);
  expect(cells[2].x + cells[2].w).toBeLessThanOrEqual(cells[3].x);
});

it("does not turn an inset seal between matching tall strokes into a syllable", () => {
  const left = run(8, 6, 148, 68, black, 2);
  const inset = run(164, 6, 32, 28, blue);
  const title = word("황혼의 우체부");
  const cells = (ink: RGB) =>
    emphasizedRow(
      line,
      [...left, ...inset, ...run(204, 6, 144, 68, ink, 2)],
      title,
    );
  expect(cells(black)).toBeUndefined();
  expect(cells(red)?.map((c) => c.ink)).toEqual([
    black,
    black,
    blue,
    red,
    red,
    red,
  ]);
});

it("follows a gentle baseline without letting faint overlapping strokes recolor the title", () => {
  const slope = 0.05;
  const samples = [...twoColors, ...run(10, 24, 130, 24, red, 0.1)].map(
    (p) => ({
      ...p,
      y: p.y + slope * (p.x - line.w / 2),
    }),
  );
  const cells = emphasizedRow(
    { ...line, slope },
    samples.reverse(),
    word("작은 빛 큰 꿈"),
  );
  assert(cells);
  expect(cells.map((c) => c.ink)).toEqual([blue, blue, blue, red, red]);
  expect(cells[0].y).toBeLessThan(cells[2].y);
  expect(cells[3].y).toBeLessThan(cells[4].y);
});

it("does not read matching counters, a faint underline or a short mark as a second baseline", () => {
  const upper = run(10, 5, 144, 24, black);
  const accent = run(170, 6, 180, 68, red, 2);
  for (const lower of [
    run(10, 54, 144, 20, black),
    run(50, 68, 104, 4, black, 0.1),
    run(60, 54, 25, 20, black, 3),
  ]) {
    const cells = emphasizedRow(
      line,
      [...upper, ...lower, ...accent],
      word("마지막 기회"),
    );
    assert(cells);
    expect(cells.map((c) => c.ink)).toEqual([black, black, black, red, red]);
    expect(cells[0].y).toBeCloseTo(cells[2].y);
    expect(cells[0].x).toBeLessThan(cells[2].x);
  }
});

it("ignores isolated foil and paper specks outside the supported lettering", () => {
  const marks = run(5, 10, 290, 60, black);
  for (const stray of [
    run(312, 35, 20, 12, red),
    run(325, 24, 4, 40, red),
    run(330, 40, 4, 0, blue),
    run(370, 5, 100, 70, blue),
  ])
    expect(
      emphasizedRow(line, [...marks, ...stray], word("사라진 그림자")),
    ).toBeUndefined();
});

it("leaves unsupported rows and translations that cannot fit to the continuous layout", () => {
  const title = word("바다를 달리는 기차");
  for (const invalid of [{ light: true }, { h: 10 }, { slope: 0.18 }])
    expect(
      emphasizedRow({ ...line, ...invalid }, twoColors, title),
    ).toBeUndefined();
  for (const text of [
    "",
    "막차",
    "여름의 비밀은 오래된 두 개의 약속을 기억하는 것",
  ])
    expect(emphasizedRow(line, twoColors, word(text))).toBeUndefined();
  for (const samples of [
    [],
    run(10, 8, 334, 60, black),
    [...run(8, 12, 75, 48, red), ...run(92, 12, 95, 48, black)],
    [...run(8, 4, 24, 72, blue), ...run(52, 12, 284, 48, red)],
  ])
    expect(emphasizedRow(line, samples, title)).toBeUndefined();
});

it("does not invent a new word and baseline around a single bright fleck inside dark lettering", () => {
  const samples = [
    ...run(4, 10, 156, 60, black),
    ...run(168, 24, 16, 12, red, 2),
    ...run(196, 10, 156, 60, black),
  ];
  expect(
    emphasizedRow(line, samples, word("달빛처럼 반짝이는")),
  ).toBeUndefined();
});

it("keeps an inset colored seal between two tall runs from taking the place of a syllable", () => {
  const seal: RGB = [164, 123, 27];
  const samples = [
    ...run(6, 4, 121, 72, red),
    ...run(128, 49, 36, 26, seal, 1.3),
    ...run(166, 3, 120, 72, red),
    ...run(300, 20, 48, 48, black),
  ];
  const cells = emphasizedRow(line, samples, word("새벽 바다로"));
  assert(cells);
  expect(cells.map((c) => c.ink)).toEqual([red, red, red, red, black]);
  expect(Math.min(...cells.slice(0, 4).map((c) => c.h))).toBeGreaterThan(
    cells[4].h,
  );
  expect(cells[1].x + cells[1].w).toBeLessThan(136);
  expect(cells[2].x).toBeGreaterThan(158);
});

it("counts both sides of a small dark letter once when the counter has a colored reflection", () => {
  const marks = [
    ...run(4, 4, 268, 72, red),
    ...run(281, 14, 45, 48, black),
    ...run(300, 36, 6, 4, blue, 20),
  ];
  const cells = emphasizedRow(line, marks, word("여름의 바다로"));
  assert(cells);
  expect(cells.map((c) => c.ink)).toEqual([red, red, red, red, red, black]);
  expect(cells[5].w).toBeGreaterThan(40);
});

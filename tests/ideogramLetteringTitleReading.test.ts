import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { titleColumns } from "../src/main/pipeline/ideogramLetteringColumns";
import {
  fitTitleStacks,
  isVerticalTitle,
  measuredTitleBreaks,
  regularTitleLines,
  ruledTitleWords,
  titleGroups,
  titleLength,
} from "../src/main/pipeline/ideogramLetteringTitleReading";

const original = "明日の夢は\n魔法少年で\n叶います";

it("keeps the original automatic text when neither printed rows nor erasures are visible", () => {
  const blank = new PNG({ width: 400, height: 220 });
  blank.data.fill(255);
  expect(
    measuredTitleBreaks(
      blank,
      blank,
      blank,
      "내일의 꿈은 마법 소년으로 이뤄진다",
      original,
    ),
  ).toBeUndefined();
});

function ruled(source = original, body = "마법 소년으로", top = "내일의 꿈은") {
  const rows = [top, body, "이뤄진다!"];
  const authored = rows.join("\n");
  const groups = titleGroups(
    authored,
    source,
    rows.map(() => ({ capacity: 1 })),
    true,
  );
  assert(groups);
  const text = rows.join(" ");
  const fit = (value = text, capacity = 5.7) =>
    ruledTitleWords(source, value, groups, capacity);
  return { fit, groups, text, authored };
}

it("moves a whole word only across an automatic break to protect the emphasized body", () => {
  const { fit, groups, authored, text } = ruled(
    original,
    "역할은 마법 소년으로",
  );
  const before = JSON.stringify(groups);
  const result = fit();
  assert(result);
  expect(result.tail).toBe(2);
  const rows = result.words.map((row) =>
    row.map(({ c, space }) => (space ? " " : "") + c).join(""),
  );
  expect(rows).toEqual(["내일의 꿈은 역할은", "마법 소년으로", "이뤄진다!"]);
  expect(rows.join(" ")).toBe(text);
  expect(JSON.stringify(groups)).toBe(before);
  expect(fit(authored)).toBeUndefined();
  expect(fit(text.replace("꿈은 역할은", "꿈은역할은"))).toBeUndefined();
  expect(fit(authored, 10)?.words).toBe(groups);
});

it.each([
  ["王国へ", "왕의 나라로", 1],
  ["王国に", "어린 왕에게", 2],
  ["王国は", "그 왕국은", 1],
  ["王国が", "그 왕국이", 1],
  ["王国を", "작은 왕국을", 1],
  ["王国の", "작은 왕국의", 1],
  ["王国と", "작은 왕국과", 1],
  ["王国も", "작은 왕국도", 1],
  ["王国で", "작은 왕국에서", 2],
] as const)(
  "pairs the terminal of %s with the attached ending in %s",
  (source, ko, count) => {
    const f = ruled("一行目\r\n" + source + "\r\n三行目", ko);
    expect(f.fit()?.tail).toBe(count);
    expect(f.fit(f.authored)?.words).toBe(f.groups);
  },
);

it("rejects ambiguous endings, non-Korean bodies and unbreakable overflows", () => {
  expect(ruled("見出し").fit()).toBeUndefined();
  expect(ruled("上\nひらがなで\n下").fit()).toBeUndefined();
  expect(ruled("上\n王国だ\n下").fit()).toBeUndefined();
  expect(ruled(original, "마법 소년은").fit()).toBeUndefined();
  expect(ruled(original, "마법 소년  으로").fit()).toBeUndefined();
  expect(ruled(original, "꿈으로").fit()).toBeUndefined();
  expect(ruled(original, "영어 ABC로").fit()).toBeUndefined();
  expect(ruled(original, "별과달과꿈나라왕국으로").fit()).toBeUndefined();
  expect(ruled(original, "대단히기나긴 꿈으로").fit()).toBeUndefined();
  expect(ruled(original, "마법 소년으로", "꿈").fit()).toBeUndefined();
  const { groups, text } = ruled();
  expect(ruledTitleWords(original, text, groups.slice(1), 6)).toBeUndefined();
});

function readRows(
  text: string,
  source: string,
  capacities: number[],
  measured = true,
) {
  const lanes = capacities.map((capacity) => ({ capacity }));
  return titleGroups(text, source, lanes, measured)?.map((row) =>
    row.map(({ c, space }) => (space ? " " : "") + c).join(""),
  );
}

it("keeps every Hangul syllable, call sign and digit in a long automatic title", () => {
  const text = "별빛 FM 107 밤을 걷는 우체부와 우리 동네 작은 라디오 극장";
  const src = new PNG({ width: 360, height: 170 });
  const paper = new PNG({ width: src.width, height: src.height });
  src.data.fill(255);
  paper.data.fill(255);
  const source = "星空ラジオ劇場";
  expect(titleLength(text, true)).toBe(26);
  const plan = titleColumns(src, text, source, src, src, paper);
  assert(plan);
  expect(plan.keepText).toBe(true);
  expect(plan.arrangement).toMatch(/left to right, top to bottom/);
  expect(plan.cells).toHaveLength(26);
  expect(plan.cells[0].y).toBeLessThan(plan.cells[25].y);
  for (const cell of plan.cells) {
    expect(cell.x).toBeGreaterThanOrEqual(0);
    expect(cell.y).toBeGreaterThanOrEqual(0);
    expect(cell.w).toBeGreaterThan(0);
    expect(cell.h).toBeGreaterThan(0);
    expect(cell.x + cell.w).toBeLessThanOrEqual(src.width);
    expect(cell.y + cell.h).toBeLessThanOrEqual(src.height);
  }
  expect(
    titleColumns(src, text, source, src, src, paper, false),
  ).toBeUndefined();
  expect(titleColumns(src, text, source, src)).toBeUndefined();
});

it("counts symbols once and keeps unsupported, empty and oversized titles on the existing path", () => {
  expect(titleLength("첫차 🎧 2호선", true)).toBe(6);
  expect(titleLength("비와 별", false)).toBe(3);
  for (const text of ["", "  \n", "AM 100.7", "SUNNY FIELD 여름", "밤の여행"])
    expect(titleLength(text, true)).toBeUndefined();
  expect(titleLength("별".repeat(96), false)).toBe(96);
  expect(titleLength("별".repeat(97), false)).toBeUndefined();
  expect(titleLength("별".repeat(160), true)).toBe(160);
  expect(titleLength("별".repeat(161), true)).toBeUndefined();
});

it("anchors a shorter translated clause to its original comma only on measured rows", () => {
  const text = "산길 2km, 별빛을 따라 걷는 밤";
  const original = "山道二キロ、星を追って歩く夜";
  expect(readRows(text, original, [9, 6])).toEqual([
    "산길 2km,",
    "별빛을 따라 걷는 밤",
  ]);
  expect(readRows(text, original, [9, 6], false)).toEqual([
    "산길 2km, 별빛을",
    "따라 걷는 밤",
  ]);
});

it("keeps paired marks, full-width pauses and internal spaces with the correct clause", () => {
  expect(
    readRows("비상구!? 여긴 어디지", "非常口！？ここはどこ", [5, 4]),
  ).toEqual(["비상구!?", "여긴 어디지"]);
  expect(
    readRows(
      "마지막 버스? 12번 출구! 새벽의 약속",
      "最終バス？ １２番出口！ 夜明けの約束",
      [5, 6, 6],
    ),
  ).toEqual(["마지막 버스?", "12번 출구!", "새벽의 약속"]);
});

it("uses the source line break near a shared reading without copying the source characters", () => {
  expect(
    readRows("도쿄역 옛 교문 마지막 여름", " 東京駅 旧校門\n最後の夏 ", [6, 5]),
  ).toEqual(["도쿄역 옛 교문", "마지막 여름"]);
  expect(
    readRows("3번 버스의 마지막 정거장", " 三番バス\n最後の停留所 ", [6, 4]),
  ).toEqual(["3번 버스의", "마지막 정거장"]);
});

it("preserves authored CRLF breaks even when the source and row widths disagree", () => {
  const text = "제2막\r\n한밤의 DJ와 막차";
  expect(readRows(text, "深夜の放送\n最終列車", [10, 2])).toEqual([
    "제2막",
    "한밤의 DJ와 막차",
  ]);
  expect(readRows(text, "", [12])).toBeUndefined();
  expect(readRows("한밤의 DJ\n  \n막차", "", [3, 2, 2])).toBeUndefined();
});

it("falls back to word spacing when the source is unavailable or unsuitable for alignment", () => {
  for (const original of ["", "月", "注".repeat(257), "ラジオドラマ"])
    expect(readRows("한밤의 작은 극장", original, [3, 4])).toEqual([
      "한밤의",
      "작은 극장",
    ]);
});

it("balances rows before a late pause and ignores source gaps absent from the translation", () => {
  expect(
    readRows(
      "새벽 버스가 도착하기 전, 일어난 일",
      "夜明けのバスが来る前、事件があった",
      [4, 6, 5],
    ),
  ).toEqual(["새벽 버스가", "도착하기 전,", "일어난 일"]);
  expect(readRows("어느겨울밤우리는", "ある冬の夜 私たちは", [5, 3])).toEqual([
    "어느겨울밤",
    "우리는",
  ]);
});

it("reads tall Japanese titles from the right while keeping wide or ambiguous titles horizontal", () => {
  const tall = { width: 180, height: 400 };
  const wide = { width: 400, height: 180 };
  expect(isVerticalTitle(tall, "雨の降る学校")).toBe(true);
  expect(isVerticalTitle(tall, "FM 107")).toBe(false);
  expect(isVerticalTitle(wide, "雨の降る学校")).toBe(false);
  const columns = regularTitleLines(tall, 24, true, tall.width / tall.height);
  const rows = regularTitleLines(wide, 24, false, wide.height / wide.width);
  expect(columns[0].x).toBeGreaterThan(columns[1].x);
  expect(rows[0].y).toBeLessThan(rows[1].y);
  for (const lanes of [columns, rows])
    expect(lanes.reduce((sum, lane) => sum + lane.capacity, 0)).toBeCloseTo(24);
});

it("preserves a translated word boundary when the next matched kanji anchors a new phrase", () => {
  expect(readRows("봄날 축제의 약속", "春の祭り の約束", [3, 2, 2])).toEqual([
    "봄날",
    "축제의",
    "약속",
  ]);
});

const columns = [
  { x: 300, w: 180, h: 350, capacity: 8, flank: true, extra: 30 },
  { x: 205, w: 80, h: 175, capacity: 4, panels: true },
  { x: 128, w: 66, h: 160, capacity: 3, panels: true },
  { x: 128, w: 70, h: 180, capacity: 5 },
  { x: 4, w: 100, h: 350, capacity: 7, flank: true, extra: 20 },
];
it("splits broad outer columns right to left while retaining both reversed strips and the short continuation", () => {
  const tracks = fitTitleStacks(columns, 109, 27);
  assert(tracks);
  expect(tracks.filter((l) => l.panels)).toEqual(columns.slice(1, 3));
  expect(tracks.map((l) => l.x)).toEqual([420, 360, 300, 205, 128, 128, 54, 4]);
  expect(tracks.filter((l) => l.flank).every((l) => l.extra === 0)).toBe(true);
  expect(tracks.reduce((n, l) => n + l.capacity, 0)).toBeCloseTo(109);
  expect(tracks[5].capacity / tracks[0].capacity).toBeCloseTo(180 / 350);
  expect(columns[0].extra).toBe(30);
});

it("leaves normal columns alone and refuses to force too much text into small or unconfirmed reversed columns", () => {
  expect(fitTitleStacks(columns, 28, 27)).toBe(columns);
  expect(fitTitleStacks(columns.slice(2), 88, 15)).toBeUndefined();
  expect(
    fitTitleStacks(
      columns.map((l) => ({ ...l, w: 2 })),
      101,
      27,
    ),
  ).toBeUndefined();
});

it("recovers room under a short stack only when an oversized flank is actually being split", () => {
  const frame = [
    { x: 248, y: 42, w: 94, h: 451, flank: true, capacity: 7 },
    { x: 202, y: 76, w: 35, h: 162, panels: true, capacity: 4 },
    { x: 196, y: 245, w: 50, h: 373, capacity: 7 },
    { x: 151, y: 56, w: 36, h: 118, panels: true, capacity: 3 },
    { x: 49, y: 54, w: 95, h: 598, extra: 53, flank: true, capacity: 6 },
  ];
  const lanes = fitTitleStacks(frame, 109, 27);
  assert(lanes);
  const second = lanes.findIndex((l) => l.x === 151 && l.panels);
  const under = lanes[second + 1];
  expect(under).toMatchObject({ x: 151, w: 36, flank: false, extra: 0 });
  expect(under.y).toBeGreaterThan(174);
  expect(under.y + under.h).toBe(652);
  expect(under.capacity).toBeGreaterThan(10);
  expect(lanes.reduce((n, l) => n + l.capacity, 0)).toBeCloseTo(109);
  expect(lanes.filter((l) => l.panels).map((l) => l.capacity)).toEqual([4, 3]);
  expect(fitTitleStacks(frame, 28, 27)).toBe(frame);
  for (const edit of [{ extra: 18 }, { x: 71 }, { h: 208 }]) {
    const test = frame.map((l, i) => (i === 4 ? { ...l, ...edit } : l));
    expect(
      fitTitleStacks(test, 109, 27)?.filter((l) => l.x === 151),
    ).toHaveLength(1);
  }
});

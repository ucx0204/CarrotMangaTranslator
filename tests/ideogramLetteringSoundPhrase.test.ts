import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { soundPhrase } from "../src/main/pipeline/ideogramLetteringSoundPhrase";
import {
  clearedPoints,
  measuredLeader,
  shadowLetters,
  soundClusters,
} from "../src/main/pipeline/ideogramLetteringSoundClusters";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
import { makeBlock } from "./unifiedInpaintingUiFixtures";

function sheet(width = 120, height = 240) {
  const page = new PNG({ width, height });
  page.data.fill(255);
  return page;
}
function mark(src: PNG, x: number, y: number, w: number, h: number, v = 12) {
  for (let row = y; row < y + h; row++)
    src.data.fill(
      Buffer.from([v, v, v, 255]),
      4 * (row * src.width + x),
      4 * (row * src.width + x + w),
    );
}
function plan(
  text: string,
  src: PNG,
  style = src,
  clean = sheet(src.width, src.height),
) {
  const block = toPlainSoundEffectBlock({
    ...makeBlock(),
    sourceText: "トントン",
    translatedText: text,
    textColor: "#111111",
    fontFamily: "nanum-myeongjo",
    fontSizeIntent: "manual",
    outlineWidthPx: 5,
  });
  return soundPhrase(block, src, style, text, src, clean);
}
function required(...args: Parameters<typeof plan>) {
  const result = plan(...args);
  if (!result) throw Error("Expected measured phrase for " + args[0]);
  return result;
}
function descending() {
  const src = sheet();
  for (let i = 0; i < 5; i++) {
    mark(src, 15 + 12 * i, 12 + 43 * i, 33, 9);
    mark(src, 25 + 12 * i, 17 + 43 * i, 5, 24);
  }
  return src;
}

it("separates erased strokes from color, page margins and unchanged background", () => {
  const src = descending(),
    white = sheet();
  expect(clearedPoints(src, white, src)?.density).toBeGreaterThan(0.03);
  expect(clearedPoints(src, src, src)).toBeUndefined();
  expect(clearedPoints(src, sheet(122), src)).toBeUndefined();
  expect(clearedPoints(src, sheet(120, 200), src)).toBeUndefined();
  for (let i = 0; i < src.data.length; i += 4) src.data[i] = 255;
  expect(clearedPoints(src, white, src)).toBeUndefined();
  expect(shadowLetters(src)).toBe(false);
  mark(white, 5, 2, 100, 200);
  expect(clearedPoints(white, sheet(), white)).toBeUndefined();
  expect(soundClusters([], 3, true, src)).toBeUndefined();
});

it("does not force ordinary titles or unobstructed short effects into word groups", () => {
  const src = descending();
  for (const text of [
    "한 여름의 하루",
    "한글 두글 단어 세트",
    "가나",
    "쿠쿵 쿠쿵 쿠쿵",
    "톡\n톡",
    "가나다라마바사아자차카타파하가나다라마바사아자차카타파하",
  ])
    expect(plan(text, src)).toBeUndefined();
  expect(plan("주르륵 흘러", src, src, src)).toBeUndefined();
  expect(plan("톡—", sheet())).toBeUndefined();
});
it("preserves the vertical path across an internal space and turns a trailing dash", () => {
  const src = descending();
  for (const text of ["주르륵 흘러", "조심스럽게"]) {
    const run = required(text, src);
    expect(run?.keepText).toBe(true);
    expect(run?.cells).toHaveLength(5);
    const first = run.cells[0],
      last = run.cells[4];
    expect(last.y - first.y).toBeGreaterThan(src.height * 0.55);
    expect(first.x).toBeLessThan(last.x);
  }
  const dash = required("스윽—", src);
  expect(dash.cells.at(-1)?.angle).toBe(Math.PI / 2);
  expect(dash.cells[0].angle).toBe(0);
  expect(required("빤히ー", src).cells).toEqual(dash.cells);
  const joined = required("두ー둥", src);
  expect(joined.cells[1].angle).toBe(Math.PI / 2);
  expect(joined.cells).toEqual(required("두—둥", src).cells);
  const wide = sheet(240, 100);
  mark(wide, 10, 40, 212, 9);
  const row = required("띵—", wide);
  expect(row.cells[1].x).toBeGreaterThan(row.cells[0].x);
  expect(row.cells[1].angle).toBe(0);
  expect(row.display(wide).width).toBe(240);
});

it("uses a complete fallback axis when only a small part of the reference was erased", () => {
  const src = sheet();
  mark(src, 35, 105, 45, 14);
  const run = required("또르르—", src);
  expect(run.cells[0].y).toBeLessThan(40);
  expect(run.cells.at(-1)?.y).toBeGreaterThan(160);
  const wide = sheet(240, 90);
  mark(wide, 109, 40, 18, 17);
  const line = required("딩—", wide);
  expect(line.cells[0].x).toBeLessThan(40);
  expect(line.cells.at(-1)?.x).toBeGreaterThan(110);
});

function outlinedBeats(second = 154) {
  const src = sheet(),
    clean = sheet();
  for (const page of [src, clean])
    for (let x = 0; x < page.width; x += 2)
      mark(page, x, 0, 2, page.height, x % 4 ? 100 : 155);
  for (const y of [32, second]) {
    mark(src, 4, y - 12, 105, 79, 255);
    mark(src, 16, y, 81, 11);
    mark(src, 54, y, 11, 55);
  }
  const shared = sheet();
  src.data.copy(shared.data);
  expect(clearedPoints(src, clean, src)?.outlined).toBe(true);
  return { src, clean, shared };
}
it("gives the syllables room when the erased lower glyph is wider than a dash", () => {
  const { src, clean, shared } = outlinedBeats();
  const run = required("후우—", src, src, clean);
  const ordinary = required("후우—", src, shared, clean);
  const [first, second, last] = run.cells;
  expect(first.h).toBeGreaterThan(ordinary.cells[0].h * 1.2);
  expect(first.y + first.h).toBeLessThan(second.y);
  expect(second.y + second.h).toBeLessThan(last.y);
  expect(last.angle).toBe(Math.PI / 2);
  expect(last.h).toBeLessThan(second.h * 0.7);
  const mask = new PNG({ width: src.width, height: src.height });
  mark(mask, 50, 40, 10, 40, 0);
  const center = (60 * src.width + 55) * 4;
  const edge = center - 10 * 4;
  expect(ordinary.display(mask).data[edge + 3]).toBe(0);
  for (const print of [run.display(mask), run.display(mask, mask)]) {
    expect(print.data[center]).toBeLessThan(45);
    expect(print.data[edge]).toBe(255);
    expect(print.data[edge + 3]).toBe(255);
    expect(print.data[edge - 10 * 4 + 3]).toBe(0);
  }
});
it("retains the measured spacing for a real long stroke, a wave and a partial erasure", () => {
  const { src, clean, shared } = outlinedBeats();
  expect(required("사르륵~", src, src, clean).cells).toEqual(
    required("사르륵~", src, shared, clean).cells,
  );
  mark(src, 108, 137, 6, 81);
  for (const text of ["사악—", "쉭—"])
    expect(required(text, src, src, clean).cells).toEqual(
      required(text, src, shared, clean).cells,
    );
  const small = outlinedBeats(90);
  expect(required("후우—", small.src, small.src, small.clean).cells).toEqual(
    required("후우—", small.src, small.shared, small.clean).cells,
  );
});

function halo() {
  const src = sheet();
  for (let x = 0; x < src.width; x++)
    mark(src, x, 0, 1, src.height, 40 + (x % 56) * 3);
  mark(src, 24, 62, 71, 32, 255);
  mark(src, 24, 102, 71, 18, 255);
  return src;
}
it("distinguishes light lettering on diffuse shadows from dark strokes on white paper", () => {
  const src = halo();
  expect(shadowLetters(src)).toBe(true);
  const flat = sheet();
  mark(flat, 24, 62, 71, 86);
  mark(flat, 33, 70, 51, 52, 255);
  expect(shadowLetters(flat)).toBe(false);
  const bright = required("쓱,", src, src, src);
  expect(bright.cells[1].w).toBeLessThan(bright.cells[0].w / 2);
  const layer = new PNG({ width: src.width, height: src.height });
  mark(layer, 48, 48, 28, 64, 0);
  const printed = bright.display(layer, src);
  const center = 4 * (80 * src.width + 58);
  expect(printed.data[center]).toBeGreaterThan(240);
  expect(printed.data[center + 3]).toBe(255);
  expect(printed.data[center - 4 * 16 + 3]).toBeGreaterThan(30);
  const shared = plan("반짝", descending(), src);
  expect(shared?.fontFamily).toBe(bright.fontFamily);
  expect(shared?.cells).toHaveLength(2);
});
function beat(src: PNG, x: number, y: number, w: number, h: number) {
  mark(src, x, y, w, 5);
  mark(src, x, y + h - 5, w, 5);
  mark(src, x, y, 5, h);
  mark(src, x + w - 5, y, 5, h);
}
it("retains a missing corner across three separate sound groups", () => {
  const src = sheet(320, 240);
  beat(src, 20, 16, 117, 60);
  beat(src, 16, 155, 117, 60);
  beat(src, 183, 155, 115, 60);
  const words = required("와글 와글 와글", src);
  expect(words.cells).toHaveLength(6);
  for (const cell of words.cells.slice(0, 2)) {
    expect(cell.x + cell.w).toBeLessThan(160);
    expect(cell.y + cell.h).toBeLessThan(100);
  }
  expect(words.cells.slice(2).every((c) => c.y > 130)).toBe(true);
  expect(words.cells[4].x).toBeGreaterThan(160);
  const leader = sheet(320, 240);
  beat(leader, 25, 65, 189, 105);
  expect(plan("둥둥 두둥 둥둥", src, leader)?.fontFamily).toBe(
    "black-han-sans",
  );
});

it("fits multiple vertical tracks in right to left reading order", () => {
  const src = sheet(220, 380);
  for (const x of [12, 126, 176]) {
    mark(src, x, 45, 8, 270);
    for (let i = 0; i < 3; i++) mark(src, x, 56 + i * 100, 33, 12);
  }
  const run = required("달각 철컥 달각", src);
  expect(run.cells).toHaveLength(6);
  expect(run.cells[0].x).toBeGreaterThan(run.cells[2].x);
  expect(run.cells[2].x).toBeGreaterThan(run.cells[4].x);
  expect(run.cells[0].y).toBeLessThan(run.cells[1].y);
});

it("uses measured size changes for a diminishing sound instead of repeating a fixed cell", () => {
  const src = sheet(150, 330);
  beat(src, 58, 12, 83, 79);
  beat(src, 36, 132, 59, 56);
  beat(src, 12, 232, 38, 36);
  const run = required("두두두…", src);
  expect(run.keepText).toBe(true);
  expect(run.cells[0].w).toBeGreaterThan(run.cells[1].w);
  expect(run.cells[1].w).toBeGreaterThan(run.cells[2].w);
  expect(run.cells[3].angle).toBe(Math.PI / 2);
  const even = sheet();
  for (let i = 0; i < 3; i++) beat(even, 35, 15 + i * 70, 50, 50);
  expect(plan("두두두", even)).toBeUndefined();
});

it("keeps heavy receding beats bold and refuses to treat two thin rules as words", () => {
  const src = sheet(150, 330);
  mark(src, 26, 12, 82, 78);
  mark(src, 38, 128, 62, 55);
  mark(src, 49, 234, 43, 41);
  const run = required("쿵쿵쿵", src);
  expect(run.fontFamily).toBe("black-han-sans");
  expect(run.cells[2].w).toBeLessThan(run.cells[0].w);
  const rules = sheet(240, 110);
  for (const x of [25, 210]) mark(rules, x, 20, 8, 68);
  expect(plan("쿵쿵 쿵쿵", rules)).toBeUndefined();
});

function printedBar(y = 89, tail = true, flanks = true, texture = true) {
  const src = sheet(360, 240);
  function stroke(cx: number, cy: number, w: number, h: number, slant: number) {
    for (let row = -h / 2; row < h / 2; row++) {
      const x0 = cx - w / 2 + Math.round(row * slant);
      mark(src, x0, row + cy, w, 1, 0);
      if (Math.abs(row) >= h / 2 - 2) continue;
      for (let x = 2; x < w - 2; x++) {
        const v =
          texture && (Math.floor(x / 2) + Math.floor(row / 2)) % 2 === 0
            ? 127
            : 255;
        mark(src, x0 + x, row + cy, 1, 1, v);
      }
    }
  }
  stroke(177, y, 112, 20, 0);
  if (flanks) {
    stroke(58, 123, 32, 128, -0.2);
    stroke(298, 82, 90, 30, 0);
  }
  if (tail) stroke(278, 183, 20, 52, -0.4);
  return src;
}
it("measures a closed printed lengthener and an angled bang independently of neighboring strokes", () => {
  const local = printedBar();
  const a = measuredLeader(local, "쿠ー웅!");
  if (!a) throw Error("Missing printed stroke");
  expect(a).toHaveLength(4);
  expect(a[0].angle).toBeGreaterThan(0.08);
  expect(a[1].stretch).toBe(true);
  expect(a[1].w).toBeGreaterThan(99);
  expect(a[1].h).toBeLessThan(26);
  expect(a[1].y + a[1].h / 2).toBeCloseTo(89, 0);
  expect(a[2].x).toBeGreaterThan(a[1].x + a[1].w);
  expect(a[3].angle).toBeGreaterThan(0.2);
  expect(a[3].y).toBeGreaterThan(a[2].y + a[2].h);
  const two = measuredLeader(printedBar(95, false), "우르—릉");
  expect(two).toHaveLength(4);
  expect(two?.[2].stretch).toBe(true);
});
it("requires the actual letters, screen, margin and punctuation count before stretching a glyph", () => {
  expect(measuredLeader(printedBar(), "쿠웅!!")).toBeUndefined();
  expect(measuredLeader(printedBar(), "쿠ー웅!!")).toBeUndefined();
  expect(
    measuredLeader(printedBar(89, true, false), "쿠ー웅!"),
  ).toBeUndefined();
  expect(
    measuredLeader(printedBar(89, true, true, false), "쿠ー웅!"),
  ).toBeUndefined();
  expect(measuredLeader(printedBar(12), "쿠ー웅!")).toBeUndefined();
  expect(measuredLeader(printedBar(228), "쿠ー웅!")).toBeUndefined();
});

it("retains the original gaps for a narrow vertical beat and a wide pair of identical words", () => {
  const narrow = sheet(160, 400);
  for (let i = 0; i < 3; i++) {
    const x = 52 + 10 * i,
      y = 51 + i * 120;
    mark(narrow, x, y, 34, 6);
    mark(narrow, x + 26, y + 6, 7, 60);
    mark(narrow, x, y + 60, 32, 6);
  }
  const beats = required("탁탁탁", narrow).cells;
  expect(beats).toHaveLength(3);
  expect(beats[0].y).toBeGreaterThan(35);
  expect(beats[2].y + beats[2].h).toBeLessThan(369);
  expect(beats[2].x).toBeGreaterThan(beats[0].x);
  const wide = sheet(360, 110);
  for (const x of [25, 215]) {
    mark(wide, x, 20, 108, 7);
    mark(wide, x, 20, 7, 64);
    mark(wide, x, 79, 107, 7);
  }
  const row = required("살짝 살짝", wide);
  expect(row.keepText).toBe(true);
  expect(row.cells).toHaveLength(4);
  expect(row.cells[2].x - row.cells[1].x - row.cells[1].w).toBeGreaterThan(60);
  expect(plan("다른 말", wide)).toBeUndefined();
});

it("keeps the last punctuation in a vertical run without giving it a full syllable slot", () => {
  const src = descending();
  for (const text of ["긴장…!", "앗!", "덜컥덜컥쿵"]) {
    const run = required(text, src);
    expect(run.cells).toHaveLength(text.length);
    if (text.endsWith("!"))
      expect(run.cells.at(-1)?.h).toBeLessThan(run.cells[0].h);
  }
  const strip = sheet(264, 102);
  mark(strip, 32, 24, 160, 19);
  expect(plan("콰—앙!!", strip)).toBeUndefined();
});

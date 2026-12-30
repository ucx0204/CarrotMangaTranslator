import { expect, it } from "vitest";
import { PNG } from "pngjs";
import { titleCredits } from "../src/main/pipeline/ideogramLetteringTitleCredits";
import { titleColumns } from "../src/main/pipeline/ideogramLetteringColumns";
import type { BBox } from "../src/shared/textTypes";

function print(w = 400, h = 300) {
  const src = new PNG({ width: w, height: h }),
    paper = new PNG({ width: w, height: h });
  src.data.fill(255);
  paper.data.fill(255);
  function row(
    y: number,
    height: number,
    width: number,
    stroke = 3,
    x = 20,
    mix = false,
  ) {
    for (let j = 0; j < height; j++)
      for (let i = 0; i < width; i++) {
        if (i % (stroke * 2) >= stroke && j > 2 && j < height - 3) continue;
        const k = 4 * ((y + j) * w + x + i);
        src.data.fill(mix && i < width * 0.32 ? 112 : 15, k, k + 3);
      }
    return { x, y, w: width, h: height };
  }
  const read = (source: string, text: string, lanes: BBox[]) =>
    titleCredits(src, paper, source, text, lanes);
  return { src, paper, row, read };
}
const size = (s: string) => Array.from(s.replace(/\s/gu, "")).length;
const source = "第10話 雨上がり 原作:ゆき 漫画:ハル キャラクター原案:そら";
const episode = "제10화 비 갠 뒤 · 원작: 유키 · 만화: 하루 · 캐릭터 원안: sora";
it("fits the episode number, role/name pairs and their punctuation to separate heavy rows", () => {
  const { row, read, src, paper } = print();
  const lanes = [
    row(24, 38, 245, 8, 125),
    row(128, 32, 362, 8),
    row(206, 30, 296, 8),
  ];
  const out = read(source, episode, lanes);
  expect(out.text).toBe("");
  expect(out.cells).toHaveLength(size(episode));
  expect(out.fontFamily).toBe("black-han-sans");
  expect(out.lanes).toEqual([]);
  const at = (s: string) =>
    out.cells[size(episode.slice(0, episode.indexOf(s)))];
  expect(at("·").h).toBeLessThan(at("화").h * 0.35);
  expect(at(":").w).toBeLessThan(at("원작").w * 0.45);
  expect(at("하루").y).toBeCloseTo(at("원작").y, 3);
  expect(at("캐릭터").y).toBeGreaterThan(200);
  expect(at("sora").h).toBeLessThan(at("캐릭터").h);
  const actual = titleColumns(src, episode, source, src, src, paper);
  expect(actual?.cells).toHaveLength(size(episode));
  expect(actual?.fontFamily).toBe("black-han-sans");
});
it("keeps an explicit line break between roles even if the last printed row holds two names", () => {
  const { row, read } = print();
  const lanes = [
    row(30, 45, 300, 6),
    row(132, 29, 215, 6),
    row(210, 28, 340, 6),
  ];
  const text = "제10화 비 갠 뒤\n원작: 유키\n만화: 하루 캐릭터 원안: 소라";
  const { cells } = read(source, text, lanes);
  expect(cells).toHaveLength(size(text));
  const start = size("제10화 비 갠 뒤 원작: 유키");
  expect(cells[start].y).toBeGreaterThan(200);
  expect(cells[start - 1].y).toBeLessThan(160);
});

it("pairs short bracketed roles above wider names without splitting either", () => {
  const { row, read } = print();
  row(22, 24, 88);
  const a = row(58, 39, 283);
  row(144, 25, 90);
  const b = row(185, 42, 256);
  const output = read(
    "[作画]なつ[原作]夏野ひかり",
    "[작화] 나츠 [원작] 나츠노 히카리",
    [a, b],
  );
  expect(output.cells).toHaveLength(size("[작화] 나츠 [원작] 나츠노 히카리"));
  expect(output.cells[0].w).toBeLessThan(output.cells[1].w * 0.5);
  expect(output.cells[4].y).toBeGreaterThan(output.cells[0].y + 24);
  const centers = output.cells.map((c) => c.y + c.h / 2);
  expect(centers[6]).toBeGreaterThan(144);
  expect(centers[6]).toBeLessThan(169);
  expect(centers.at(-1)).toBeGreaterThan(b.y);
  expect(centers.at(-1)).toBeLessThan(b.y + b.h);
  expect(output.fontFamily).toBe("nanum-myeongjo");
});
it("recovers measured bylines below a coloured heading and keeps the heading for the normal title planner", () => {
  const { row, read } = print();
  const main = [row(47, 120, 260)];
  row(199, 24, 270, 3, 85, true);
  row(248, 27, 265, 3, 90, true);
  const title = "오래된 작은 숲으로";
  const tail = "원작 유키 만화 하루 캐릭터 원안 소라";
  const out = read(
    "古い森へ\n原作 ゆき 漫画 春\nキャラクター原案 空",
    title + "\n" + tail,
    main,
  );
  expect(out.text).toBe(title);
  expect(out.original).toBe("古い森へ");
  expect(out.lanes).toEqual(main);
  expect(out.cells).toHaveLength(size(tail));
  expect(out.cells[0].ink).not.toEqual(out.cells[2].ink);
  expect(
    out.cells.every((c) => c.y > 180 && c.x >= 75 && c.x + c.w < 375),
  ).toBe(true);
});

it("leaves manual and ambiguous titles alone when the source or layout cannot prove the split", () => {
  const { row, read, paper, src } = print();
  const lanes = [row(20, 25, 205), row(81, 22, 315), row(201, 20, 285)];
  for (const [jp, ko] of [
    [source, "제10화 비 갠 뒤 원작: 유키"],
    [source, episode + " 작화: 하루"],
    [source, episode + " ©Author"],
    [source, episode.replace("하루", "하\n루")],
    [source, episode.replace("sora", "")],
    [source, "비 갠\n" + episode],
    ["原作 ゆき 漫画 はる", "이야기 원작 유키 만화 하루"],
    ["タイトル 原作 作者 漫画", episode],
  ]) {
    expect(read(jp, ko, lanes)).toMatchObject({
      text: ko,
      original: jp,
      lanes,
      cells: [],
    });
  }
  expect(titleCredits(src, undefined, source, episode, lanes).cells).toEqual(
    [],
  );
  expect(titleCredits(src, src, source, episode, lanes).cells).toEqual([]);
  expect(titleCredits(paper, paper, source, episode, lanes).cells).toEqual([]);
  expect(read(source, episode, lanes.slice(0, 2)).cells).toEqual([]);
});

it("captures the smaller profession to the left of a measured name while leaving a distant picture alone", () => {
  const { read, row } = print();
  const a = row(44, 30, 190, 6, 145);
  const b = row(155, 30, 180, 6, 190);
  row(49, 20, 65, 6, 44);
  row(162, 18, 40, 6, 8);
  const text = "〈원작〉 호수 〈만화〉 우주";
  const { cells } = read("〈原作〉夏〈漫画〉春", text, [a, b]);
  expect(cells).toHaveLength(size(text));
  expect(cells[0].x).toBeLessThan(100);
  expect(cells[6].x).toBeGreaterThan(180);
  expect(cells[0].h).toBeLessThan(cells[4].h);
  expect(cells.at(-1)?.y).toBeGreaterThan(150);
});

it("declines a shifted role/name pair, a missing episode label, and names below the legibility limit", () => {
  const { row, read } = print();
  row(18, 23, 80, 3, 250);
  row(63, 35, 266);
  row(156, 18, 72);
  row(202, 36, 218);
  expect(
    read("[作画]なつ[原作]夏野ひかり", "[작화] 나츠 [원작] 나츠노 히카리", [])
      .cells,
  ).toEqual([]);
  const tiny = print();
  const lines = [
    { x: 70, y: 16, w: 202, h: 46 },
    tiny.row(139, 25, 157, 6),
    tiny.row(212, 23, 119, 6),
  ];
  expect(tiny.read(source, episode, lines).cells).toEqual([]);
  tiny.row(16, 46, 202, 6, 70);
  const long =
    "제10화 비 갠 뒤 원작: 유키 만화: 하루 캐릭터 원안: " + "이".repeat(24);
  expect(tiny.read(source, long, lines).cells).toEqual([]);
});

it.each(["7", "18"])(
  "preserves a large chapter %s beside a column of role labels and names",
  (number) => {
    const { src, paper, row } = print(620, 300);
    row(66, 46, 46, 4, 20);
    for (let j = 0; j < number.length; j++) row(26, 122, 55, 4, 88 + j * 66);
    row(66, 46, 46, 4, 94 + number.length * 66);
    for (const y of [23, 122, 223]) {
      row(y, 17, 88, 3, 344);
      row(y + 34, 29, 199, 3, 348);
    }
    const who = "[작화] 별빛 하나 [원작] 설원 [캐릭터 원안] 꽃잎 둘";
    const cue =
      "[作画]第" + number + "話あかり[原作]雪[キャラクター原案]花びら";
    const text = "제" + number + "화 " + who;
    const proof = (jp: string, ko: string) =>
      titleCredits(src, paper, jp, ko, [], false);
    const out = proof(cue, text);
    expect(out.cells).toHaveLength(size(text));
    expect(out.cells[1].h).toBeGreaterThan(out.cells[0].h * 2);
    expect(out.cells[1].x).toBe(88);
    expect(out.cells.slice(number.length + 2).every((c) => c.x > 316)).toBe(
      true,
    );
    expect(
      proof(
        cue.replace("[作画]第" + number + "話", "第" + number + "話[作画]"),
        text,
      ).cells,
    ).toEqual(out.cells);
    expect(proof(cue, text.replace(number, "66")).cells).toEqual([]);
    // A hand-adjusted chapter number or a still visible headline is not safe to overlay.
    src.data.copy(paper.data);
    expect(proof(cue, text)).toMatchObject({ original: cue, text, cells: [] });
  },
);

it("keeps the original order if a detached chapter cue lacks an oversized numeral or independent names", () => {
  const { paper, src, row } = print(540, 265);
  const test = (id: string) =>
    titleCredits(
      src,
      paper,
      "[漫画]第" + id + "話花子[原作]一郎",
      "제" + id + "화 [만화] 하나코 [원작] 이치로",
      [],
    );
  expect(test("2").cells).toEqual([]);
  row(52, 48, 45, 3, 24);
  row(32, 48, 48, 3, 99);
  row(52, 46, 45, 3, 178);
  row(135, 27, 121, 3, 305);
  expect(test("2").cells).toEqual([]);
  expect(test("21").cells).toEqual([]);
});

function jacket() {
  const { src, paper, row } = print(360, 280);
  const top = row(22, 44, 209, 6, 64);
  const band = row(74, 24, 95, 14, 123);
  const bottom = row(110, 45, 291, 5, 31);
  const authors = [row(191, 19, 133, 3, 27), row(235, 15, 296, 3, 27)];
  function color(line: BBox, rgb: number[]) {
    for (let i = line.y; i < line.y + line.h; i++)
      for (let j = line.x; j < line.x + line.w; j++) {
        const k = (i * src.width + j) * 4;
        if (src.data[k] < 156) src.data.set(rgb, k);
      }
  }
  color(top, [36, 70, 190]);
  color(bottom, [186, 128, 41]);
  return { src, paper, top, band, bottom, authors, color };
}
const story = "月明かりの森に映る湖 漫画:石 原作:氷 挿絵:茜";
const book = "달빛 숲에 가득한 마법 이야기 만화: 돌 원작: 얼음 삽화: 주홍빛";
it("fits a title and an inverted stripe above the separate credit rows without trusting the OCR line count", () => {
  const { src, paper, top, band, bottom, authors } = jacket();
  const { cells, text } = titleCredits(src, paper, story, book, [], false);
  expect(cells).toHaveLength(size(book));
  expect(text).toBe("");
  const byText = (phrase: string) =>
    cells[size(book.slice(0, book.indexOf(phrase)))];
  expect(cells[0]).toMatchObject({ ink: [255, 255, 255], halo: [36, 70, 190] });
  expect(cells[0].y).toBeGreaterThanOrEqual(top.y);
  const labels = cells.filter((c) => c.panel);
  expect(labels.length).toBeGreaterThan(1);
  for (const c of labels) {
    expect(c.ink).toEqual([255, 255, 255]);
    expect(c.panel).toMatchObject({ y: band.y, h: band.h });
  }
  expect([byText("이야기").ink, byText("이야기").halo]).toContainEqual([
    186, 128, 41,
  ]);
  expect(byText("이야기").y).toBeGreaterThanOrEqual(bottom.y);
  expect(byText("만화").y).toBeGreaterThanOrEqual(authors[0].y);
  expect(byText("얼음").y).toBeGreaterThanOrEqual(authors[1].y);
  expect(byText("주홍빛").y).toBeCloseTo(byText("얼음").y, 3);
  const result = titleColumns(
    src,
    book,
    story,
    { width: 284, height: 220 },
    src,
    paper,
  );
  expect(result?.cells).toHaveLength(size(book));
  if (!result) throw Error("no printed title");
  const letter = result.cells[cells.indexOf(labels[0])];
  const layer = result.display(
    new PNG({ width: src.width, height: src.height }),
  );
  // Check the displayed plate behind its mapped cell, not a guide-only field.
  const offset = (x: number, y: number) =>
    (Math.floor(y) * src.width + Math.floor(x)) * 4;
  const i = offset(letter.x + letter.w / 2, letter.y - 1);
  expect([...layer.data.subarray(i, i + 4)]).toEqual([0, 0, 0, 255]);
  expect(
    layer.data[offset(letter.x + letter.w / 2, letter.y + letter.h + 1) + 3],
  ).toBe(255);
});

it("keeps a light keyline on a dark background and follows an explicit author break", () => {
  const { src, paper, band, bottom, color } = jacket();
  color(band, [31, 187, 55]);
  color(bottom, [68, 22, 8]);
  paper.data.fill(0);
  for (let k = 0; k < paper.data.length; k += 4) paper.data[k + 3] = 255;
  const ko = book.replace(
    "만화: 돌 원작: 얼음 삽화:",
    "만화: 돌 원작: 얼음\n삽화:",
  );
  const { cells, fontFamily } = titleCredits(src, paper, story, ko, []);
  expect(cells).toHaveLength(size(ko));
  expect(fontFamily).toBe("jua");
  expect(cells.every((c) => c.paperEdge && !c.panel)).toBe(true);
  expect(cells.at(-1)?.y).toBeGreaterThan(230);
  expect(cells[size(ko.split("\n")[0]) - 1].y).toBeLessThan(213);
});
it("requires distinct rows, consistent names, a plain footer and readable heading cells", () => {
  const { src, paper, authors, top, band, bottom, color } = jacket();
  function fail(ko = book) {
    const result = titleCredits(src, paper, story, ko, [], false);
    expect(result).toMatchObject({ text: ko, cells: [] });
  }
  fail(book.replace("달빛 숲에 가득한 마법 이야기", "달빛"));
  fail(book.replace("달빛", "글자".repeat(115)));
  fail(book.replace("돌 원작: 얼음 삽화:", "돌\n원작: 얼음\n삽화:"));
  color(authors[0], [247, 245, 250]);
  fail();
  color(authors[1], [26, 190, 120]);
  fail();
  color(top, [18, 18, 18]);
  color(band, [18, 18, 18]);
  color(bottom, [18, 18, 18]);
  fail();
});

it("leaves a shifted badge without its own nearby name unpaired", () => {
  const { row, read } = print();
  row(22, 24, 88, 3, 120);
  const first = row(58, 39, 283);
  row(144, 25, 90);
  row(185, 42, 256);
  const source = "[作画]なつ[原作]夏野ひかり";
  const text = "[작화] 나츠 [원작] 나츠노 히카리";
  const output = read(source, text, [first]);
  expect(output).toMatchObject({
    original: source,
    text,
    lanes: [first],
    cells: [],
  });
});

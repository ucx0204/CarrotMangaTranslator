import { expect, it, assert } from "vitest";
import { PNG } from "pngjs";
import { soundCaption } from "../src/main/pipeline/ideogramLetteringSoundCaption";
import { titleColumns } from "../src/main/pipeline/ideogramLetteringColumns";
function paper(w = 400, h = 86) {
  const img = new PNG({ width: w, height: h });
  img.data.fill(255);
  return img;
}
function draw(img: PNG, x: number, y: number, w: number, h: number, v = 0) {
  const pixel = Buffer.from([v, v, v, 255]);
  for (let j = y; j < y + h; j++)
    img.data.fill(pixel, 4 * (j * img.width + x), 4 * (j * img.width + x + w));
}
function headline(cast: boolean) {
  const img = paper();
  for (let x = 16; x < 370; x += 43) {
    draw(img, x, 19, 22, 35);
    draw(img, x + 24, 24, 8, 26);
  }
  if (cast) {
    draw(img, 58, 53, 26, 6);
    draw(img, 18, 59, 370, 9);
  }
  return img;
}
it("keeps the rim and detached drop distinct from the main ink, including in the page preview", () => {
  const src = headline(true);
  const caption = titleColumns(
    src,
    "제8장 긴 여행의 끝",
    "第八章",
    src,
    src,
    paper(),
  );
  assert(caption);
  expect(caption.fontFamily).toBe("dohyeon");
  expect(caption.cells).toHaveLength(8);
  expect(caption.keepText).toBe(true);
  const b = caption.cells[0];
  expect(b.h).toBeLessThan(42);
  expect(b.w).toBeGreaterThan(caption.cells[1].w);
  expect(caption.cells[3].x - caption.cells[2].x).toBeGreaterThan(
    caption.cells[2].x - caption.cells[1].x,
  );
  const layer = new PNG({ width: src.width, height: src.height });
  draw(layer, 20, 20, 23, 26);
  const paint = caption.display(layer, paper());
  const sample = (y: number) =>
    Array.from(
      paint.data.slice((y * src.width + 30) * 4, (y * src.width + 31) * 4),
    );
  expect(sample(36)[0]).toBeLessThan(40);
  expect(sample(47)[0]).toBeGreaterThan(210);
  expect(sample(55)).toEqual([0, 0, 0, 255]);
  expect(sample(70)[3]).toBe(0);
  expect(layer.data[(47 * src.width + 30) * 4 + 3]).toBe(0);
});
it("keeps an ordinary announcement in one row with narrower punctuation and spacing for numerals", () => {
  const src = headline(false);
  const caption = soundCaption(src, paper(), "새 단행본 15일(금) 발매!", src);
  assert(caption);
  expect(caption.cells).toHaveLength(13);
  expect(caption.fontFamily).toBe("black-han-sans");
  expect(caption.cells[4].w).toBeLessThan(caption.cells[3].w);
  expect(caption.cells.at(-1)?.w).toBeLessThan(caption.cells[4].w);
  const blank = new PNG({ width: src.width, height: src.height });
  expect(caption.display(blank).data.every((x) => !x)).toBe(true);
});
it("measures emphasis around an internal pause without hollowing the strokes or using a stretched full-size comma", () => {
  const ink = paper();
  draw(ink, 38, 23, 49, 39);
  draw(ink, 265, 8, 92, 42);
  for (const text of ["쾅…쿵…", "쾅, 쿵!", "타앗!", "살짝~…"]) {
    const phrase = soundCaption(ink, paper(), text, ink);
    assert(phrase);
    const cells = phrase.cells;
    expect(cells).toHaveLength(text.replaceAll(" ", "").length);
    if (text.includes("쿵")) {
      expect(cells[1].h).toBeLessThan(cells[0].h / 2);
      expect(cells[2].y).toBeLessThan(cells[0].y);
    }
    expect(phrase.fontFamily).toBe("jua");
    const atlas = paper(800, 170);
    const before = Buffer.from(atlas.data);
    phrase.shape?.(
      atlas,
      cells.map((_c, i) => ({ x: 200 * i + 17, y: 24, w: 141, h: 119 })),
    );
    for (let y = 0; y < atlas.height; y++) {
      const start = 4 * (y * atlas.width + 200);
      if (text.includes("쿵"))
        expect(
          atlas.data
            .subarray(start, start + 800)
            .equals(before.subarray(start, start + 800)),
        ).toBe(true);
    }
    const layer = new PNG({ width: ink.width, height: ink.height });
    draw(layer, 100, 24, 38, 48);
    const paint = phrase.display(layer);
    const center = 4 * (ink.width * 45 + 117);
    expect(paint.data[center]).toBeLessThan(25);
    expect(paint.data[center + 3]).toBe(255);
  }
});
it("defers to the regular layout without broad, single-line erasure evidence or on a manual layout", () => {
  const src = headline(false);
  const text = "봄 소풍과 친구들";
  expect(
    titleColumns(src, text, "遠足", src, src, paper(), false),
  ).toBeUndefined();
  expect(
    titleColumns(src, text, "遠足", src, headline(true), paper()),
  ).toBeUndefined();
  expect(soundCaption(src, src, text, src)).toBeUndefined();
  expect(soundCaption(src, paper(), "문장\n변경", src)).toBeUndefined();
  expect(
    soundCaption(src, paper(), "타앗!", { width: 100, height: 77 }),
  ).toBeUndefined();
  const small = paper();
  draw(small, 140, 20, 66, 59);
  expect(soundCaption(small, paper(), "달…빛", small)).toBeUndefined();
  const thin = paper();
  draw(thin, 20, 26, 343, 13);
  expect(soundCaption(thin, paper(), text, thin)).toBeUndefined();
  const double = paper();
  draw(double, 24, 15, 344, 11);
  draw(double, 21, 53, 350, 11);
  expect(soundCaption(double, paper(), text, double)).toBeUndefined();
  expect(soundCaption(src, paper(), text.repeat(6), src)).toBeUndefined();
});

import { PNG } from "pngjs";
import { expect, it } from "vitest";
import {
  createIdeogramLetteringGuide,
  letteringLayout,
  soundSpecimen,
} from "../src/main/pipeline/ideogramLetteringGuide";
import {
  drawSoundInk,
  restoreSoundInk,
  stackedSound,
  reviewedSoundInk,
} from "../src/main/pipeline/ideogramLetteringSoundInk";
import { estimateLetteringStyle } from "../src/main/pipeline/ideogramLetteringStyle";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
import type { TranslationBlock } from "../src/shared/textTypes";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const column = { width: 80, height: 180 };
const row = { width: 180, height: 80 };

function reviewed(translatedText = "묵직") {
  return toPlainSoundEffectBlock({
    ...makeBlock(),
    sourceText: "ずしっ",
    translatedText,
    textColor: "#111111",
    fontFamily: "nanum-myeongjo",
    fontSizeIntent: "manual",
    outlineWidthPx: 5,
  });
}

// A 100 × 100 crop lets the boundary cases below differ by exactly one pixel.
function paper(tone = 255, width = 100, height = 100) {
  const image = new PNG({ width, height });
  image.data.fill(Buffer.from([tone, tone, tone, 255]));
  return image;
}
function box(
  image: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  gray = 24,
  opacity = 255,
) {
  const pixel = Buffer.from([gray, gray, gray, opacity]);
  for (let j = y; j < y + h; j++) {
    const i = 4 * (j * image.width + x);
    image.data.fill(pixel, i, i + 4 * w);
  }
  return image;
}
function sample(image: PNG, x: number, y = 50) {
  const i = 4 * (image.width * y + x);
  return [...image.data.subarray(i, i + 4)];
}
function solid(tone = 24) {
  return box(paper(), 20, 20, 60, 60, tone);
}
function measure(src: PNG, text = "묵직", target = column) {
  const result = reviewedSoundInk(reviewed(text), src, target);
  if (!result) throw new Error("Expected reviewed monochrome lettering");
  return result;
}

it("uses the automatic source style only for reviewed lettering and preserves the stored fallback", () => {
  const block = reviewed(),
    page = { ...makePage(), blocks: [block] };
  const source = solid();
  const before = structuredClone(block);
  const bytes = Buffer.from(source.data);
  expect(soundSpecimen(page, block, source, column, false)).toEqual({
    base: block,
  });
  expect(soundSpecimen(page, block, source, column, true, true)).toEqual({
    base: block,
  });
  const { base, sound } = soundSpecimen(
    page,
    block,
    source,
    column,
    false,
    true,
  );
  expect(base).toBe(sound?.specimen);
  expect(base).toEqual({
    ...block,
    renderDirection: "vertical",
    fontFamily: "jua",
    outlineWidthPx: undefined,
  });
  expect(sound).toMatchObject({
    unit: 50,
    tone: 24,
    hollow: false,
    stats: { ink: [[24, 24, 24]], chroma: false },
  });
  expect(source.data.equals(bytes)).toBe(true);
  expect(block).toEqual(before);
});

it.each<Partial<TranslationBlock>>([
  { textRole: "ordinary" },
  { translatedText: "BOOM!" },
  { rotationDeg: 10 },
  { bold: true },
  { italic: true },
  { underline: true },
  { strikethrough: true },
  { fontFamily: "registered-user-face" },
  { fontWeight: 700 },
  { letterSpacing: 2 },
  { fontWidthScale: 1.1 },
  { outlineColor: "#882244" },
  { autoFitText: false },
])("preserves an explicit edit or unrelated block %o", (edit) => {
  const block = { ...reviewed(), ...edit };
  const source = solid();
  expect(reviewedSoundInk(block, source, column)).toBeUndefined();
  expect(
    soundSpecimen(makePage(), block, source, column, false, true).sound,
  ).toBeUndefined();
});

it.each([
  ["쿵", "dohyeon"],
  ["쿵쿵", "jua"],
  ["쿵쿵!", "jua"],
  ["쿵쿵…", "nanum-brush-script"],
  ["도도도〜", "nanum-brush-script"],
])(
  "keeps syllable count and face consistent for NFC and NFD %s",
  (text, face) => {
    const src = box(paper(255, 120, 160), 25, 20, 70, 120);
    const decomposed = text.normalize("NFD");
    const nfc = measure(src, text);
    const nfd = measure(src, decomposed);
    expect(nfc.specimen.fontFamily).toBe(face);
    expect(nfd).toEqual({
      ...nfc,
      specimen: { ...nfc.specimen, translatedText: decomposed },
    });
  },
);

it("uses the approved axis and measured canvas size while ignoring punctuation", () => {
  const source = box(paper(255, 120, 160), 25, 20, 70, 120);
  expect(measure(source, "쿵쿵…", column)).toMatchObject({
    unit: 80,
    specimen: { renderDirection: "vertical" },
  });
  expect(measure(source, "쿵쿵…", row)).toMatchObject({
    unit: 60,
    specimen: { renderDirection: "horizontal" },
  });
  expect(measure(source, "쾅", column)).toMatchObject({
    unit: 120,
    specimen: { renderDirection: "horizontal" },
  });
});

it("rejects colored sources beyond the tiny speck allowance without changing the source", () => {
  const source = solid();
  for (let i = 0; i < 20; i++) source.data[4 * (1000 + i)] = 0;
  expect(measure(source).hollow).toBe(false);
  source.data[4 * 1020] = 214;
  const bytes = Buffer.from(source.data);
  expect(reviewedSoundInk(reviewed(), source, column)).toBeUndefined();
  expect(source.data.equals(bytes)).toBe(true);
});

it("applies the ink density limits and chooses a brush for sparse lettering", () => {
  const min = box(paper(), 10, 40, 79, 1);
  expect(reviewedSoundInk(reviewed(), min, column)).toBeUndefined();
  expect(measure(box(min, 89, 40, 1, 1)).specimen.fontFamily).toBe(
    "nanum-brush-script",
  );
  const middle = box(paper(), 25, 30, 50, 22);
  expect(measure(middle).specimen.fontFamily).toBe("jua");
  expect(measure(box(middle, 25, 30, 1, 1, 255)).specimen.fontFamily).toBe(
    "nanum-brush-script",
  );
  const max = box(paper(), 25, 4, 50, 92);
  expect(measure(max).hollow).toBe(false);
  expect(
    reviewedSoundInk(reviewed(), box(max, 25, 96, 1, 1), column),
  ).toBeUndefined();
});

it("keeps unclear sources and reversed paper on the existing rendering path", () => {
  const unclear = box(paper(130), 20, 20, 60, 60, 120);
  const reversed = box(paper(0), 10, 10, 80, 80, 255);
  expect(estimateLetteringStyle(unclear).stats.clear).toBe(false);
  expect(estimateLetteringStyle(reversed).stats).toMatchObject({
    clear: true,
    invert: true,
  });
  expect(reviewedSoundInk(reviewed(), unclear, column)).toBeUndefined();
  expect(reviewedSoundInk(reviewed(), reversed, column)).toBeUndefined();
});

it("retains a broad reliable fit and expands a partial fit on either axis", () => {
  for (const ink of [
    box(paper(), 14, 12, 70, 12),
    box(paper(), 17, 12, 12, 70),
  ]) {
    expect(measure(ink).stats).toMatchObject({
      area: { x: 10, y: 10, w: 80, h: 80 },
      bw: 80,
      bh: 80,
    });
  }
  expect(measure(solid(90))).toMatchObject({
    tone: 44,
    stats: { area: { x: 20, y: 20, w: 60, h: 60 }, ink: [[44, 44, 44]] },
  });
  expect(measure(box(paper(), 27, 21, 42, 50)).stats.area).toEqual({
    x: 27,
    y: 21,
    w: 42,
    h: 50,
  });
});

it("requires substantial enclosed paper and ignores tiny counters or shaded interiors", () => {
  const counters = box(solid(), 24, 25, 25, 12, 255);
  box(counters, 56, 50, 10, 6, 255);
  expect(measure(counters).hollow).toBe(true);
  expect(measure(box(counters, 56, 50, 1, 1)).hollow).toBe(false);
  const interior = box(solid(), 30, 30, 20, 20, 236);
  box(interior, 30, 30, 20, 5, 235);
  expect(measure(interior).hollow).toBe(true);
  expect(measure(box(interior, 30, 35, 1, 1, 235)).hollow).toBe(false);
  const threshold = box(solid(), 25, 25, 33, 10, 255);
  expect(measure(threshold).hollow).toBe(false);
  expect(measure(box(threshold, 25, 35, 1, 1, 255)).hollow).toBe(true);
});

it("reads repeated fine outlines without turning counters or hatching into white strokes", () => {
  function strokes(length: number, count = 3, white = length) {
    const p = paper();
    for (let j = 0; j < count; j++) {
      const x = 18 + j * 24;
      box(p, x, 10, 5, length + 4);
      box(p, x + 2, 12, 1, length, 174);
      box(p, x + 2, 12, 1, white, 255);
    }
    return p;
  }
  expect(measure(strokes(48, 3, 16)).hollow).toBe(true);
  expect(measure(strokes(48, 3, 12)).hollow).toBe(false);
  expect(measure(strokes(72, 2)).hollow).toBe(false);
  expect(measure(strokes(14)).hollow).toBe(false);
  expect(measure(strokes(40)).hollow).toBe(false);
  expect(measure(box(strokes(48), 12, 66, 75, 10)).hollow).toBe(false);
  expect(measure(box(strokes(48), 12, 66, 75, 22)).hollow).toBe(false);
  const ignored = reviewedSoundInk(
    reviewed(),
    strokes(48),
    column,
    () => false,
  );
  expect(ignored?.hollow).toBe(false);
});

it.each([false, true])(
  "prints only the generated alpha and a thin antialiased keyline, hollow=%s",
  (hollow) => {
    const original = hollow ? box(solid(), 30, 30, 40, 40, 255) : solid();
    const ink = measure(original, "쾅");
    expect(ink.specimen.fontFamily).toBe(hollow ? "black-han-sans" : "dohyeon");
    const template = new PNG({ width: 100, height: 100 });
    const placed = solid(0);
    const before = Buffer.from(placed.data);
    const { guide, layer, display } = drawSoundInk(
      template,
      ink,
      (raw, stats, follow) => {
        expect(raw).toBe(template);
        expect(stats).toBe(ink.stats);
        expect(follow).toBe(true);
        return placed;
      },
    );
    expect(guide.data.equals(before)).toBe(true);
    expect(sample(layer, 17)).toEqual([0, 0, 0, 0]);
    expect(sample(layer, 18)).toEqual([255, 255, 255, 204]);
    expect(sample(layer, 19)).toEqual([255, 255, 255, 255]);
    expect(sample(layer, 20)).toEqual([24, 24, 24, 255]);
    expect(sample(layer, 21)).toEqual([24, 24, 24, 255]);
    expect(sample(layer, 23)).toEqual(
      hollow ? [186, 186, 186, 255] : [24, 24, 24, 255],
    );
    expect(sample(layer, 50)).toEqual(
      hollow ? [255, 255, 255, 255] : [24, 24, 24, 255],
    );
    const drawn = box(
      new PNG({ width: 100, height: 100 }),
      20,
      20,
      60,
      60,
      171,
    );
    expect(display(drawn).data.equals(layer.data)).toBe(true);
    const shifted = box(
      new PNG({ width: 100, height: 100 }),
      54,
      20,
      22,
      60,
      120,
    );
    const final = display(shifted);
    expect(sample(final, 20)).toEqual([0, 0, 0, 0]);
    expect(sample(final, 54)).toEqual([24, 24, 24, 255]);
    expect(guide.data.equals(before)).toBe(true);
  },
);

it("preserves faint isolated ink and blends a half-covered stroke into its white rim", () => {
  const ink = measure(solid(), "쾅");
  const guide = solid(0);
  const { display } = drawSoundInk(guide, ink, (raw) => raw);
  const candidate = new PNG({ width: 100, height: 100 });
  box(candidate, 20, 50, 1, 1, 200, 32);
  box(candidate, 50, 50, 1, 1, 200, 128);
  const printed = display(candidate);
  expect(sample(printed, 20)).toEqual([24, 24, 24, 32]);
  expect(sample(printed, 21)).toEqual([0, 0, 0, 0]);
  expect(sample(printed, 50)).toEqual([139, 139, 139, 255]);
  expect(sample(printed, 51)).toEqual([255, 255, 255, 255]);
});

it("caps the outside rim at ten pixels on a large display glyph", () => {
  const source = box(paper(255, 480, 480), 120, 120, 240, 240);
  const ink = measure(source, "쾅");
  const guide = box(paper(255, 480, 480), 120, 120, 240, 240, 0);
  const { layer } = drawSoundInk(guide, ink, (raw) => raw);
  expect(sample(layer, 109, 240)).toEqual([0, 0, 0, 0]);
  expect(sample(layer, 110, 240)).toEqual([255, 255, 255, 128]);
  expect(sample(layer, 111, 240)).toEqual([255, 255, 255, 255]);
  expect(sample(layer, 120, 240)).toEqual([24, 24, 24, 255]);
});

it("uses a solid model guide even when the display gets a paper center", () => {
  const block = reviewed("쾅");
  const page = { ...makePage(), blocks: [block] };
  const src = box(solid(), 30, 30, 40, 40, 255);
  const { base, sound } = soundSpecimen(page, block, src, column, false, true);
  const template = box(new PNG({ width: 100, height: 100 }), 20, 20, 60, 60, 0);
  const layout = letteringLayout(page, block, base, block.translatedText);
  const drawing = createIdeogramLetteringGuide(
    src,
    template,
    true,
    layout,
    undefined,
    { plain: false, sound },
  );
  expect(drawing.display).toBeDefined();
  expect(drawing.paint).toBeUndefined();
  expect(sample(drawing.guide, 50)).toEqual([0, 0, 0, 255]);
  expect(sample(drawing.layer, 50)).toEqual([255, 255, 255, 255]);
  expect(sample(drawing.layer, 0)).toEqual([0, 0, 0, 0]);
});

it("keeps paper holes distinct from the inside of a hollow model stroke", () => {
  const outline = box(solid(), 25, 25, 50, 50, 255);
  const lightbox = box(paper(242), 4, 4, 92, 92, 255);
  const raw = box(box(lightbox, 20, 20, 60, 60), 25, 25, 50, 50, 255);
  const plain = PNG.sync.read(PNG.sync.write(raw));
  const full = solid();
  const before = Buffer.from(full.data);
  restoreSoundInk(full, raw);
  expect(sample(raw, 0)).toEqual([255, 255, 255, 255]);
  expect(sample(raw, 50)).toEqual([0, 0, 0, 255]);
  expect(before.equals(full.data)).toBe(true);
  restoreSoundInk(outline, plain);
  expect(sample(plain, 50)).toEqual([255, 255, 255, 255]);
});

it("never fills a gap connected to the paper or replaces a colored model output", () => {
  const gap = box(box(solid(), 25, 25, 50, 50, 255), 19, 36, 10, 2, 255);
  const colored = box(solid(), 25, 25, 50, 50, 255);
  colored.data[4 * 5050] = 42;
  for (const raw of [
    gap,
    colored,
    paper(225),
    box(paper(245), 0, 0, 100, 2, 208),
  ]) {
    const before = Buffer.from(raw.data);
    restoreSoundInk(solid(), raw);
    expect(raw.data.equals(before)).toBe(true);
  }
});

it("matches an angular keyline even if the source leaves little white area", () => {
  const raw = box(box(solid(), 26, 26, 5, 24, 255), 31, 45, 22, 5, 255);
  const ink = measure(raw, "쿵");
  expect(ink.hollow).toBe(true);
  expect(ink.pen).toBeCloseTo(3.8);
  const small = measure(box(solid(), 22, 22, 56, 56, 255), "쿵");
  expect(small.pen).toBeLessThan(ink.pen);
});

it("stacks confirmed marks and repeated sounds while retaining the spelling of each repeated word", () => {
  const style = solid();
  const repeated = stackedSound(reviewed(), "졸졸… 졸졸…", style, style, {
    width: 100,
    height: 126,
  });
  expect(repeated?.arrangement).toContain("columns");
  expect(repeated?.keepText).toBe(true);
  expect(repeated?.cells).toHaveLength(6);
  const mask = box(new PNG({ width: 100, height: 100 }), 20, 20, 60, 60, 0);
  expect(repeated?.display(mask, style).data[3]).toBe(0);
  const row = stackedSound(
    { ...reviewed(), sourceText: "あ？" },
    "진짜?",
    style,
    style,
    column,
  );
  expect(row?.cells).toHaveLength(3);
  expect(row?.keepText).toBe(false);
  expect(row?.display(mask).data[3]).toBe(0);
  expect(
    stackedSound(reviewed(), "진짜?", style, style, column),
  ).toBeUndefined();
  expect(
    stackedSound(reviewed(), "또 또", style, paper(), column),
  ).toBeUndefined();
  expect(
    stackedSound(reviewed(), "또 또", style, style, style),
  ).toBeUndefined();
  expect(
    stackedSound(reviewed(), "문자".repeat(15), style, style, column),
  ).toBeUndefined();
  expect(
    stackedSound(reviewed(), "철썩 철썩", style, style, column)?.cells,
  ).toHaveLength(4);
  expect(
    stackedSound(reviewed(), "하 나 둘 셋 넷 다", style, style, column),
  ).toBeUndefined();
});
it("restores a sampled screened fill only inside opaque strokes and keeps the true counters clear", () => {
  const raw = solid(),
    guide = solid();
  for (let y = 30; y <= 70; y += 10)
    for (let x = 30; x <= 70; x += 10) box(raw, x, y, 2, 2, 197);
  const restore = restoreSoundInk(guide, raw);
  expect(restore).toBeDefined();
  expect(sample(raw, 40, 40)[0]).toBe(0);
  const out = box(solid(), 30, 30, 2, 2, 0, 0);
  restore?.(out);
  expect(sample(out, 40, 40)).toEqual([197, 197, 197, 255]);
  expect(sample(out, 30, 30)).toEqual([0, 0, 0, 0]);
  expect(sample(out, 36, 36)).toEqual([24, 24, 24, 255]);
  const bright = solid();
  for (let y = 30; y <= 70; y += 10)
    for (let x = 30; x <= 70; x += 10) box(bright, x, y, 2, 2, 254);
  expect(restoreSoundInk(guide, bright)).toBeUndefined();
});
it("shares the reference finish while taking visible geometry from the local region", () => {
  const block = reviewed("짝짝"),
    page = { ...makePage(), blocks: [block] };
  const src = solid(),
    template = box(new PNG({ width: 100, height: 100 }), 20, 20, 60, 60);
  const local = box(paper(), 10, 26, 56, 43),
    sound = measure(src);
  const layout = letteringLayout(
    page,
    block,
    sound.specimen,
    block.translatedText,
  );
  const stats = estimateLetteringStyle(local).stats;
  expect(stats.clear).toBe(true);
  const result = createIdeogramLetteringGuide(
    src,
    template,
    true,
    layout,
    undefined,
    { plain: false, sound, placement: local },
  );
  expect(result.stats.area).toEqual(stats.area);
  const other = createIdeogramLetteringGuide(
    src,
    template,
    true,
    layout,
    undefined,
    { plain: false, sound, placement: paper() },
  );
  expect(other.stats.area).toEqual(stats.area);
  sound.stats.area = { x: 0, y: 0, w: 1, h: 1 };
  expect(() =>
    createIdeogramLetteringGuide(src, template, true, layout, undefined, {
      plain: false,
      sound,
    }),
  ).toThrow(/배치 영역/);
});

it("does not reprint the hollow inside a solid stroke when many specks surround it", () => {
  const raw = box(solid(), 30, 30, 30, 30, 203);
  for (let y = 30; y <= 70; y += 5) {
    box(raw, 64, y, 2, 2, 190);
    box(raw, 70, y, 2, 2, 197);
    box(raw, 76, y, 1, 1, 201);
  }
  expect(restoreSoundInk(solid(), raw)).toBeUndefined();
  expect(sample(raw, 44, 42)).toEqual([0, 0, 0, 255]);
});
it("uses screen density to separate thin and heavy keylines while keeping a light margin", () => {
  for (const thickness of [4, 12]) {
    const src = paper(255, 256, 384);
    for (const top of [42, 200]) {
      box(src, 46, top, 164, 118, 16);
      for (let y = top + thickness; y < top + 118 - thickness; y++)
        for (let x = 46 + thickness; x < 210 - thickness; x++) {
          const t = 0.226 * Math.PI * 2;
          const v =
            Math.cos(t * (x + y)) + Math.cos(t * (x - y)) > 0.4 ? 149 : 248;
          src.data.set([v, v, v, 255], 4 * (y * 256 + x));
        }
    }
    const ink = measure(src);
    expect(ink.hollow).toBe(true);
    expect(ink.specimen.fontFamily).toBe(
      thickness < 6 ? "jua" : "black-han-sans",
    );
    const { pattern } = ink;
    if (!pattern) throw new Error("Missing print on a measured screen");
    const values = Array.from({ length: 128 }, (_, i) =>
      pattern(256 * 86 + 64 + i, 26, 4),
    );
    expect(Math.min(...values)).toBeLessThan(128);
    expect(Math.max(...values)).toBe(255);
    expect(pattern(256 * 86 + 70, 3, 4)).toBe(255);
  }
});

it("distinguishes detached rings from thin curved outlined lettering", () => {
  const ring = box(paper(), 10, 10, 30, 30);
  box(ring, 13, 13, 24, 24, 255);
  box(ring, 45, 40, 7, 45);
  expect(measure(ring, "소").hollow).toBe(false);
  const fine = measure(box(paper(), 17, 15, 5, 70), "독");
  expect(fine.specimen.fontFamily).toBe("nanum-brush-script");
  // A narrow white bend retains a grey antialiased edge on each side.
  const bend = box(paper(), 25, 20, 10, 47);
  box(bend, 25, 57, 42, 10);
  box(bend, 27, 22, 6, 43, 215);
  box(bend, 27, 59, 38, 6, 215);
  box(bend, 28, 22, 4, 41, 255);
  box(bend, 28, 60, 36, 4, 255);
  expect(measure(bend, "펑").hollow).toBe(true);
});

import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import { expect, it } from "vitest";
import { PNG } from "pngjs";
import {
  chooseTitleFace,
  shapeTitleFace,
} from "../src/main/pipeline/ideogramLetteringSerif";
import {
  lowerAccent,
  letterCells,
  placeAccent,
} from "../src/main/pipeline/ideogramLetteringWordHeight";
import { prepareLetteringPaint } from "../src/main/pipeline/ideogramLetteringPaint";
import { alpha } from "../src/main/pipeline/ideogramLetteringPixels";
import { intact } from "../src/main/pipeline/ideogramLetteringWeight";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
const block = {
  ...makeBlock(),
  textColor: "#111111",
  textRole: "sound" as const,
  autoFitText: true,
  translatedText: "새로운 세계",
};
const page = { ...makePage(), blocks: [block] };
function specimen({ gap = 28, spacing = 10, finalWidth = 74 } = {}) {
  const raw = new PNG({ width: 736, height: 232 });
  for (let k = 0; k < 5; k++) {
    const x = 152 + (74 + spacing) * k + (k >= 3 ? gap : 0);
    const end = x + (k === 4 ? finalWidth : 74);
    for (let y = 56; y < 176; y++)
      for (let i = x; i < end; i++) {
        if (i < x + 9 || i >= end - 9 || y < 64 || y >= 168)
          raw.data[4 * (y * 736 + i) + 3] = 255;
      }
  }
  return raw;
}
function frame(
  x: number,
  y: number,
  w: number,
  h: number,
  vertical: number,
  horizontal: number,
) {
  return Math.max(x - w, y - h, Math.min(w - vertical - x, h - horizontal - y));
}
function luminous({
  vertical = 14,
  horizontal = 7,
  start = 174,
  bright = true,
  accent = true,
  falloff = true,
  position = 670,
} = {}) {
  const source = new PNG({ width: 736, height: 232 });
  for (let y = 0; y < source.height; y++)
    for (let x = 0; x < source.width; x++) {
      const tail = x >= 580;
      const a = tail ? Math.abs(x - position) : Math.abs((x % 194) - 97);
      const b = Math.abs(y - (tail ? start : 116));
      const d = tail
        ? frame(a, b, 47, 36, 12, 9)
        : frame(a, b, 63, 79, vertical, horizontal);
      const tint = tail && accent ? [40, 183, 167] : [32, 117, 169];
      const shade = falloff ? 1.75 * d : 0;
      const s = ((x * 71) ^ (y * 53)) & 127;
      const rgb =
        d <= 0
          ? bright
            ? [250, 253, 253]
            : [108, 158, 219]
          : d < 30
            ? tint.map((n) => Math.round(n + shade))
            : [s + 55, s + 77, s + 127];
      source.data.set([...rgb, 255], 4 * (y * source.width + x));
    }
  return source;
}

it("fits strokes and lowers the last cell only on a measured luminous title", () => {
  const src = luminous(),
    raw = specimen(),
    before = Buffer.from(raw.data);
  const picked = chooseTitleFace(page, block, src, "current");
  if (!picked?.accent) throw new Error("Missing accented title");
  expect(picked.specimen).toEqual({ ...block, fontFamily: "nanum-myeongjo" });
  expect(picked.accent.contrast).toBeGreaterThan(1.4);
  const shaped = shapeTitleFace(raw, block.translatedText, picked);
  expect(shaped).not.toBe(raw);
  expect(raw.data.equals(before)).toBe(true);
  const a = alpha(raw),
    b = alpha(shaped);
  expect(intact(a, b, raw.width, new Uint8Array(raw.data.length))).toBe(true);
  const cells = letterCells(b, raw.width, 5);
  if (!cells) throw new Error("Unclear syllables");
  const gaps = cells.slice(1).map((c, i) => c.start - cells[i].end);
  expect(gaps[2]).toBeGreaterThan(gaps[3] * 2);
  expect(Math.min(...gaps)).toBeGreaterThan(3);
  const at = (k: number, y: number) => b[y * raw.width + cells[k].start + 2];
  expect(at(3, 66)).toBe(255);
  expect(at(4, 66)).toBe(0);
  expect(at(4, 150)).toBe(255);
  const layout = { title: true, vertical: false, text: block.translatedText };
  const paint = prepareLetteringPaint(src, shaped, layout, undefined, picked);
  const plain = prepareLetteringPaint(src, shaped, layout);
  if (!paint || !plain) throw new Error("No rendered title");
  expect(paint.paint.effects.soft).toBe(true);
  expect(paint.paint.effects.blur).toBeGreaterThan(plain.paint.effects.blur);
  expect(paint.paint.effects.rim).toBeLessThan(plain.paint.effects.rim);
  expect(paint.guide.data.equals(plain.guide.data)).toBe(true);
  expect(paint.layer.data.equals(plain.layer.data)).toBe(false);
});
it("keeps unconfirmed accents, even strokes, small runs and authored text unchanged", () => {
  for (const opts of [
    { horizontal: 14 },
    { accent: false },
    { start: 134 },
    { falloff: false },
    { bright: false },
    { vertical: 6 },
  ])
    expect(
      chooseTitleFace(page, block, luminous(opts), "current"),
    ).toBeUndefined();
  const src = luminous();
  for (const change of [
    { fontFamily: "nanum-myeongjo" },
    { fontFamily: "custom-example" },
    { fontWeight: 700 as const },
    { fontSizeIntent: "manual" as const },
    { bold: true },
    { rotationDeg: 5 },
    { sourceDirection: "vertical" as const },
    { autoFitText: false },
    { textRole: "ordinary" as const },
    { letterSpacing: 1 },
    { outlineWidthPx: 0 },
    { translatedText: "사라지는 세상에서 만난 사람들" },
    { translatedText: "가득 찬" },
    { translatedText: "새로운\n세계" },
  ])
    expect(
      chooseTitleFace(page, { ...block, ...change }, src, "current"),
    ).toBeUndefined();
  expect(chooseTitleFace(page, block, src, "myeongjo-bold")).toBeUndefined();
});
it("skips uncertain spaces and invalid template geometry", () => {
  const picked = chooseTitleFace(page, block, luminous(), "current");
  const raw = specimen(),
    uncertain = specimen({ gap: 0 });
  expect(shapeTitleFace(raw, "다른 제목", picked)).toBe(raw);
  expect(shapeTitleFace(uncertain, block.translatedText, picked)).toBe(
    uncertain,
  );
  expect(
    placeAccent(new Uint8Array(10000), 100, "다른 제목", 0.6, 2),
  ).toBeUndefined();
});
it("keeps the original when thicker stems touch or the lowered letter becomes too narrow", () => {
  const picked = chooseTitleFace(page, block, luminous(), "current");
  if (!picked?.accent) throw new Error("Missing accented title");
  for (const raw of [specimen({ spacing: 2 }), specimen({ finalWidth: 32 })]) {
    const before = Buffer.from(raw.data);
    expect(letterCells(alpha(raw), raw.width, 5)).toHaveLength(5);
    expect(shapeTitleFace(raw, block.translatedText, picked)).toBe(raw);
    expect(raw.data.equals(before)).toBe(true);
  }
});
it("requires repeated edge pairs in both scan directions", () => {
  const src = luminous(),
    p = measureLetteringPalette(src);
  if (!p) throw Error("Missing glow observations");
  for (const samples of [
    p.samples.slice(0, 65),
    p.samples.filter((s) => s.step === 1),
    p.samples.filter((s) => s.step > 1),
  ]) {
    expect(
      lowerAccent(src, { ...p, samples }, block.translatedText),
    ).toBeUndefined();
  }
});
it("tolerates stray tints but rejects one-sided or competing glows", () => {
  const src = luminous(),
    p = measureLetteringPalette(src);
  if (!p) throw Error("Missing edge samples");
  const text = block.translatedText;
  const oneSided = p.samples.map((s) => ({ ...s, opposite: s.color }));
  expect(lowerAccent(src, { ...p, samples: oneSided }, text)).toBeUndefined();
  const withOtherTint = (period: number) => {
    const samples = p.samples.map((s, i) =>
      s.x >= 580 && i % period === 0
        ? { ...s, flank: 0xd45b41, opposite: 0xd45b41 }
        : s,
    );
    return lowerAccent(src, { ...p, samples }, text);
  };
  expect(withOtherTint(12)).toBeDefined();
  expect(withOtherTint(2)).toBeUndefined();
});
it("rejects a detached color patch in the middle of the title or too small to contain a letter", () => {
  const src = luminous(),
    p = measureLetteringPalette(src);
  if (!p) throw Error("Missing edge samples");
  const { w, h } = p.frame;
  for (const samples of [
    p.samples.map((s) => ({ ...s, x: Math.floor(s.x * 0.68) })),
    p.samples.map((s) => ({ ...s, x: w - 24 })),
    p.samples.map((s) => ({ ...s, y: h - 20 })),
  ]) {
    expect(
      lowerAccent(src, { ...p, samples }, block.translatedText),
    ).toBeUndefined();
  }
  for (const change of [
    { light: false },
    { purity: 0.64 },
    { width: 4 },
    { rim: 0.6 },
  ]) {
    expect(
      lowerAccent(
        src,
        { ...p, inks: [{ ...p.inks[0], ...change }] },
        block.translatedText,
      ),
    ).toBeUndefined();
  }
  expect(
    lowerAccent(
      src,
      { ...p, frame: { ...p.frame, h: 120 } },
      block.translatedText,
    ),
  ).toBeUndefined();
});

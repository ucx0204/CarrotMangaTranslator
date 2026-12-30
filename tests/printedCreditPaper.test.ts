import { expect, it } from "vitest";
import { drawPrintedRibbons } from "./printedRibbonPaper.fixture";
import { measurePrintedRibbons } from "../src/main/inpainting/printedRibbonPaper";
import { maskComponents } from "../src/main/inpainting/rasterMasks";
import { dilateBinaryMaskDisk } from "../src/main/inpainting/patternMaskMorphology";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";

const caption = "主題 主題 主題\n原作 甲乙 漫画 丙丁\n脚本 作家";
const width = 300,
  height = 255,
  box = { x: 5, y: 4, w: 282, h: 231 };
type Option =
  | "shift"
  | "cut"
  | "bar"
  | "single"
  | "misalign"
  | "texture"
  | "dim"
  | "white"
  | "gap"
  | "off"
  | "solid";
type Setter = (x: number, y: number, c: number[]) => void;
function letter(x: number, y: number, option: Option, paint: Setter) {
  if (option !== "white")
    for (let j = -3; j < 21; j++)
      for (let i = -3; i < 16; i++) paint(x + i, y + j, [252, 254, 251]);
  for (let j = 0; j < 18; j++)
    for (let i = 0; i < 13; i++)
      if (j < 3 || j >= 15 || i < 3 || option === "off")
        paint(x + i, y + j, [51, 48, 50]);
}
function writeCredits(paint: Setter, option: Option) {
  for (const y of option === "single" ? [149] : [149, 186]) {
    const offset = option === "misalign" && y > 160 ? 16 : 0;
    for (let k = 0; k < 10; k++) {
      const x = 28 + k * 22 + offset;

      letter(x, y, option, paint);
    }
  }
  if (option === "bar")
    for (let x = 0; x < 220; x++) paint(x, 149, [30, 10, 5]);
  if (option === "cut")
    for (let y = 133; y <= 151; y++) paint(28, y, [52, 52, 52]);
}
function source(option: Option = "solid", reverse = false) {
  const sheet = Buffer.alloc(width * height * 4, 255);
  const paint = (x: number, y: number, c: number[]) => {
    const i = 4 * ((box.y + y) * width + x + box.x);
    sheet.set(reverse ? [c[2], c[0], c[1]] : c, i);
  };
  for (let y = 0; y < box.h; y++)
    for (let x = 0; x < box.w; x++) {
      const blank =
        (option === "gap" && y > 202) ||
        (option === "texture" && y > 208 && x % 2);
      const hue = option === "shift" ? Math.round((y - 130) * 0.2) : 0;
      const v = x + hue >= 88 && x + hue < 148;
      paint(
        x,
        y,
        blank ? [181, 208, 180] : v ? [188, 217, 127] : [184, 210, 65],
      );
    }
  const background = Buffer.from(sheet);
  drawPrintedRibbons(sheet, width, box.x + 20, box.y + 6, {
    slope: 0,
    color: [63, 73, 215],
  });
  if (option === "dim") return { sheet, background };
  writeCredits(paint, option);
  return { sheet, background };
}
function apply(image: Buffer, text: string = caption) {
  const patch = measurePrintedRibbons(
    image,
    width,
    box,
    maskComponents,
    dilateBinaryMaskDisk,
    text,
  );
  if (!patch) throw new Error("Missing ribbon");
  const result = Buffer.from(image);
  pasteQwenPaperGradient(patch, result, width);
  return { patch, result };
}
it.each([false, true])(
  "finds the folded pair even under a larger coloured field (channel cycle %s)",
  (reverse) => {
    const { sheet, background } = source("solid", reverse),
      original = Buffer.from(sheet),
      { result } = apply(sheet);
    const cut = 4 * width * (box.y + 130);
    expect(sheet.equals(original)).toBe(true);
    expect(result.subarray(0, cut).equals(original.subarray(0, cut))).toBe(
      false,
    );
    expect(result.subarray(cut).equals(background.subarray(cut))).toBe(true);
  },
);
it("links displaced bands through two lines and keeps framing intact", () => {
  const { sheet, background } = source("shift"),
    { result } = apply(sheet);
  let n = 0,
    error = 0;
  for (let y = 146; y < 207; y++)
    for (let x = 20; x < 250; x++) {
      const i = 4 * ((y + box.y) * width + x + box.x);
      error += Math.abs(result[i + 2] - background[i + 2]);
      n++;
    }
  expect(error / n).toBeLessThan(5);
});
it.each([
  "cut",
  "bar",
  "misalign",
  "texture",
  "dim",
  "gap",
  "off",
  "white",
  "single",
] as Option[])("preserves unsupported credits (%s)", (kind) => {
  const { sheet } = source(kind),
    { result } = apply(sheet);
  const cut = 4 * width * (box.y + 130);
  expect(result.subarray(cut).equals(sheet.subarray(cut))).toBe(true);
});
it("does not claim marks not in the selected reading", () => {
  const { sheet } = source(),
    { result } = apply(sheet, "表題だけの選択");
  expect(
    result
      .subarray(4 * width * (box.y + 130))
      .equals(sheet.subarray(4 * width * (box.y + 130))),
  ).toBe(true);
});
it("does not choose between two complete pairs on differently coloured paper", () => {
  const page = Buffer.alloc(width * height * 4, 255);
  const area = { ...box, h: 248 };
  const read = () =>
    measurePrintedRibbons(
      page,
      width,
      area,
      maskComponents,
      dilateBinaryMaskDisk,
    );
  const draw = () => drawPrintedRibbons(page, width, 20, 0, { slope: 0 });
  draw();
  expect(read()).toBeDefined();
  page.fill(255);
  drawPrintedRibbons(page, width, 20, 123, { slope: 0, color: [67, 76, 211] });
  expect(read()).toBeDefined();
  draw();
  expect(read()).toBeUndefined();
});

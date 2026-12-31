import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { printSheet } from "../src/main/pipeline/ideogramLetteringPressureSheet";
import { compare } from "./nativeRasterCompare.fixture";
import {
  inkTrim,
  tryPaintField,
} from "../src/main/pipeline/ideogramLetteringInkField";
import {
  finishLetteringLayer,
  guideImage,
  type LetteringPaint,
} from "../src/main/pipeline/ideogramLetteringPaint";

const fieldWidth = 157,
  fieldHeight = 129;
function field(): LetteringPaint {
  const nx = 7,
    ny = 5;
  const values = Uint8Array.from(
    { length: (nx + 1) * (ny + 1) * 6 },
    (_, i) => (41 * i + 17) % 256,
  );
  return {
    frame: { x: 0, y: 0, w: fieldWidth, h: fieldHeight },
    effects: { rim: 3.187, blur: 1.37, white: false, soft: false },
    colors: { nx, ny, values, rows: undefined, split: undefined },
  };
}

export function verifyInkRenderStages() {
  it("prints repeated slanted syllables with four taps through the visible mask", () => {
    const layer = new PNG({ width: 115, height: 91 });
    for (let i = 0; i < layer.data.length; i++)
      layer.data[i] = (i * 73 + Math.floor(i / 13)) % 256;
    const size = { width: 163, height: 131 };
    const poses = [
      { cx: 12, cy: 12.5, w: 51, h: 69.25, dx: 0.6, dy: -0.3 },
      { cx: 41.5, cy: 56, w: 71, h: 114.8, dx: -0.35, dy: 0.17 },
      { cx: 132, cy: 83, w: 95, h: 96, dx: 0, dy: 0 },
    ];
    const first = { x: 0, y: 0, w: 53, h: 83.5 };
    const cells = [first, { x: 59.75, y: 0.75, w: 55, h: 90 }, first];
    const visible = Uint8Array.from(
      { length: size.width * size.height },
      (_, i) => (i % size.width < 61 || i % 7 === 0 ? 0 : 127),
    );
    const print = (mask?: Uint8Array) =>
      compare(
        ["inkImpressions"],
        () => printSheet(size, poses, cells, layer, mask).data,
      );
    const full = print();
    const cut = print(visible);
    expect(cut.some((a) => a > 0)).toBe(true);
    expect(cut.equals(full)).toBe(false);
    expect(cut.every((a, i) => a === (visible[i >>> 2] ? full[i] : 0))).toBe(
      true,
    );
  });
  it("freezes graded guides before display spacing on white and keyed stock", () => {
    const base = field();
    for (const [invert, keyed] of [
      [false, false],
      [true, false],
      [false, true],
    ]) {
      const { guide, sampled } = compare(["inkGuide"], () => {
        const mask = Uint8Array.from(
          { length: fieldWidth * fieldHeight },
          (_, i) => (53 * i) % 256,
        );
        const paint = {
          ...base,
          spacing: (plane: Uint8Array) => plane.fill(0),
        };
        const guide = guideImage(
          fieldWidth,
          fieldHeight,
          mask,
          paint,
          invert,
          keyed,
        );
        return { guide: guide.data, sampled: mask };
      });
      expect(sampled.some(Boolean)).toBe(false);
      expect(guide[0]).toBe(keyed ? 0 : 255);
      expect(guide.some((a, i) => i % 4 === 1 && a < 240)).toBe(true);
    }
  });
  it("retains straight RGB detail across a cropped soft rim and a second outline", () => {
    const model = new PNG({ width: fieldWidth, height: fieldHeight });
    const base = field();
    base.frame = { x: 9, y: 7, w: 137, h: 113 };
    for (let i = 0; i < fieldWidth * fieldHeight; i++) {
      const x = i % fieldWidth,
        y = Math.floor(i / fieldWidth);
      const ink = x > 19 && x < 136 && y > 18 && y < 102 && x % 27 < 15;
      model.data.set(
        [i * 83, i * 31, i * 13, ink ? 255 - (i % 118) : 0],
        4 * i,
      );
    }
    const saved = Buffer.from(model.data);
    for (const soft of [true, false]) {
      const paint: LetteringPaint = {
        ...base,
        effects: { rim: 3.187, blur: soft ? 8.67 : 1.37, white: soft, soft },
        trim: {
          band: soft ? 0 : 3.97,
          bloom: soft ? 0.39 : 0,
          inset: 3.71,
          wire: undefined,
        },
      };
      const pixels = compare(
        ["inkPaint"],
        () => finishLetteringLayer(model, paint).data,
      );
      expect(pixels.length).toBe(137 * 113 * 4);
      expect(model.data.equals(saved)).toBe(true);
    }
  });
  it("falls back as one sheet if a pose is singular", () => {
    const size = { width: 67, height: 59 };
    const layer = new PNG(size);
    layer.data.fill(255);
    const pose = { cx: 33, cy: 29, w: 47, h: 43, dx: 0, dy: 0 };
    const cell = { x: 8, y: 4, w: 50, h: 50 };
    const pixels = compare(
      [],
      () =>
        printSheet(size, [pose, { ...pose, dx: 1, dy: 1 }], [cell, cell], layer)
          .data,
    );
    expect(pixels.some(Boolean)).toBe(true);
  });
  it("paints a template without model pixels and delegates split inks and glows", () => {
    const paint = field();
    const layer = new PNG({ width: fieldWidth, height: fieldHeight });
    const mask = new Uint8Array(fieldWidth * fieldHeight).fill(255);
    const distances = new Uint16Array(mask.length);
    const draw = () =>
      tryPaintField(
        layer,
        mask,
        fieldWidth,
        paint,
        distances,
        undefined,
        inkTrim(paint),
      );
    expect(draw()).toBe(true);
    const guide = guideImage(
      fieldWidth,
      fieldHeight,
      mask,
      paint,
      false,
      false,
    );
    expect(layer.data.equals(guide.data)).toBe(true);
    const before = Buffer.from(layer.data);
    paint.colors.split = {
      axis: "x",
      source: 0.44,
      split: 0.5,
      first: [21, 16, 15],
      second: [220, 117, 35],
    };
    expect(draw()).toBe(false);
    const split = compare(
      [],
      () => guideImage(fieldWidth, fieldHeight, mask, paint, false, false).data,
    );
    expect(split[0]).toBe(21);
    expect(split[split.length - 4]).toBe(220);
    paint.colors.split = undefined;
    paint.effects.glow = { rgb: [44, 77, 148], width: 11 };
    expect(draw()).toBe(false);
    paint.effects.glow = undefined;
    paint.frame.x = 0.5;
    expect(draw()).toBe(false);
    expect(layer.data.equals(before)).toBe(true);
  });
}

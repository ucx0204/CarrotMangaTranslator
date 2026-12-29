import { expect, it } from "vitest";
import { paperScene, plane } from "./fixtures/dialoguePaper";
import {
  crossedBalloonPaper,
  finishCrossedBalloon,
} from "../src/main/inpainting/crossedBalloonPaper";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";

function arcScene(transpose = false) {
  const word = transpose
    ? { x: 93, y: 112, w: 110, h: 74 }
    : { x: 112, y: 93, w: 74, h: 110 };
  const s = paperScene(word, 23);
  const { width, height, bitmap, b, layout, detect } = s;
  b.bubbleLayout = layout;
  const mask = plane(word);
  const changed = new Uint8Array(width * height);
  const logits = detect("bubble", { x: 72, y: 72, w: 245, h: 245 }, false);
  const point = (x: number, y: number) =>
    transpose ? x * width + y : y * width + x;
  const at = (y: number) => {
    const t = y - 150;
    return Math.round(145 + 0.29 * t + 0.0021 * t * t);
  };
  const v = transpose ? width : height,
    u = transpose ? height : width;
  for (let y = 0; y < v; y++)
    for (let x = 0; x < u; x++) {
      const delta = x - at(y);
      const hidden = y > 110 && y < 185;
      const c = delta >= 0 ? 255 : 214;
      const i = point(x, y);
      if (delta > 0) logits[i] = 10;
      if (x >= 112 && x < 186 && y >= 93 && y < 203) changed[i] = 1;
      const pen = hidden
        ? Math.abs(delta) <= 7 && y % 9 < 4
        : Math.abs(delta) <= 1;
      bitmap.fill(pen ? 5 : c, i * 4, i * 4 + 3);
    }
  return { ...s, bitmap, at, point, logits, changed, mask };
}

it.each([false, true])(
  "fits a crossing outline only on two independently measured uniform surfaces (transpose=%s)",
  (transpose) => {
    const { selection, b, mask, bitmap, point, at, logits, width } =
      arcScene(transpose);
    const patch = crossedBalloonPaper(selection, b, mask);
    expect(patch).toBeDefined();
    if (!patch) throw Error("No curved caption patch");
    const result = Buffer.from(bitmap);
    pasteQwenPaperGradient(patch, result, width);
    expect(result[point(158, 145) * 4 + 1]).toBe(255);
    expect(result[point(130, 145) * 4 + 1]).toBe(214);
    for (const y of [113, 137, 152, 178]) {
      const x = at(y);
      expect(
        Math.min(
          ...[-2, -1, 0, 1, 2].map((d) => result[point(x + d, y) * 4 + 1]),
        ),
      ).toBeLessThan(65);
    }
    logits.fill(10);
    expect(crossedBalloonPaper(selection, b, mask)).toBeUndefined();
  },
);

it("keeps the model exterior, restores a confirmed white interior and never repaints a protected stroke", () => {
  const { page, bitmap, mask, changed, point, b, segmentation, at } =
    arcScene();
  const result = Buffer.from(bitmap);
  const protectedMask = new Uint8Array(changed.length);
  protectedMask[point(156, 145)] = 1;
  for (let i = 0; i < changed.length; i++)
    if (changed[i]) result.fill(200, i * 4, i * 4 + 3);
  const field = {
    page,
    owner: mask,
    original: bitmap,
    result,
    changed,
    protectedMask,
    block: b,
    segmentation,
  };
  finishCrossedBalloon(field, mask);
  expect(result[point(120, 145) * 4]).toBe(200);
  expect(result[point(156, 145) * 4]).toBe(200);
  expect(result[point(157, 145) * 4]).toBe(255);
  expect(result[point(at(148), 148) * 4]).toBeLessThan(80);
  const after = Buffer.from(result);
  finishCrossedBalloon(field, mask);
  expect(after.equals(result)).toBe(true);
});

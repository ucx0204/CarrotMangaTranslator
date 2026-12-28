import { PNG } from "pngjs";
import type { Brush } from "./ideogramLetteringPen";
import type { BBox } from "../../shared/textTypes";
import { brushStyle, gesture } from "./ideogramLetteringBrushLayout";
import { measureLetteringPalette } from "./ideogramLetteringPalette";
import { composeHangul, type Letter } from "./ideogramLetteringHangul";
import { writeChecked, penWorkspace } from "./ideogramLetteringPenCheck";
import { byte } from "./ideogramLetteringColors";

// Measure the pen once for the whole run. Each syllable must retain its
// components and counters. An invalid glyph rejects the entire brush.
export function runBrush(src: PNG, text: string) {
  if (!/^[가-힣 ]+$/u.test(text)) return;
  const palette = measureLetteringPalette(src, true);
  if (!palette || palette.inks.length !== 1 || palette.inks[0].hue !== -2)
    return;
  const brush = brushStyle(palette, src);
  if (!brush) return;
  return checkedPen(text, brush, 12);
}
export function checkedPen(
  text: string,
  brush: Brush,
  weight: number,
  shape?: (glyph: Letter, index: number) => Letter,
  outlined = false,
) {
  const glyphs = composeHangul(text.replaceAll(" ", ""), weight, outlined);
  return (sheet: PNG, boxes: BBox[]) => {
    const size = Math.max(...boxes.map((b) => (b.w + 10) * (b.h + 10)));
    const scratch = penWorkspace(size);
    const masks = boxes.map((box, i) => {
      const w = box.w + 10,
        h = box.h + 10,
        mask = new Uint8Array(w * h);
      const target = { x: w / 2, y: h / 2, w: box.w, h: box.h };
      const glyph = shape?.(glyphs[i], i) ?? glyphs[i];
      if (
        !writeChecked(
          { w, h, mask },
          target,
          glyph,
          gesture(brush, glyph, i),
          i + 1,
          scratch,
          brush,
        )
      )
        return;
      return mask;
    });
    if (masks.includes(undefined)) return;
    boxes.forEach((box, j) => {
      const mask = masks[j] as Uint8Array;
      for (let y = 0; y < box.h; y++)
        for (let x = 0; x < box.w; x++)
          sheet.data[4 * ((box.y + y) * sheet.width + box.x + x) + 3] =
            mask[(y + 5) * (box.w + 10) + x + 5];
    });
  };
}

// The two copies of a word can mirror one another during generation.
// Keep the checked geometry and transfer only local pressure and grain.
export function soundPressure(original: PNG, model?: PNG) {
  const { width: w, height: h, data } = original;
  const layer = new PNG({ width: w, height: h });
  if (!model) {
    data.copy(layer.data);
    return layer;
  }
  const { width: mw, height: mh, data: generated } = model;
  for (let y = 0; y < h; y++) {
    const row = Math.floor((y * mh) / h) * mw;
    for (let x = 0; x < w; x++) {
      const k = 4 * (y * w + x) + 3;
      if (!data[k]) continue;
      const i = 4 * (row + Math.floor((x * mw) / w)) + 1;
      const ink = 1 - generated[i] / 255;
      layer.data[k] = byte(
        255 * (data[k] / 255) ** (1.4 - 0.8 * ink) -
          (1 - ink) * data[k] * 0.055,
      );
    }
  }
  return layer;
}

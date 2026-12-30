import { fillEnclosedMaskHoles } from "./bubbleMaskComponents";
import {
  mergeMaskIntoPage,
  type PixelRect as Rect,
} from "../inpainting/maskGeometry";
import { maskComponents } from "../inpainting/rasterMasks";

type ClippedPrint = { word: Rect; em: number; bounds: Rect; gray: Uint8Array };
function spansCut(s: ClippedPrint, r: Rect) {
  const { em, bounds, word } = s;
  const vertical = word.h >= word.w;
  const pos = vertical ? r.y + bounds.y - word.y : r.x + bounds.x - word.x;
  const end = pos + (vertical ? r.h - word.h : r.w - word.w);
  const overflow = Math.max(-pos, end);
  return (
    overflow >= 0.42 * em &&
    overflow <= 1.35 * em &&
    Math.max(r.w, r.h) >= 2.3 * em &&
    Math.min(r.w, r.h) <= 1.95 * em &&
    r.x >= 4 &&
    r.y >= 4 &&
    r.x + r.w <= bounds.w - 4 &&
    r.y + r.h <= bounds.h - 4
  );
}

export function* clippedPrintOutlines(s: ClippedPrint) {
  const {
    gray,
    bounds: { w, h },
  } = s;
  const white = gray.map((v) => Number(v >= 238));
  for (const { rect, data } of maskComponents(white, w, h, 220)) {
    if (!spansCut(s, rect)) continue;
    const light = new Uint8Array(gray.length);
    mergeMaskIntoPage(light, w, rect, data);
    yield { rect, outline: fillEnclosedMaskHoles(light, w, h) };
  }
}

import type { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
import type { ColumnCell } from "./ideogramLetteringColumnInk";
import { delta } from "./ideogramLetteringTitleEvidence";

// The number may be read after the first small role label in the other
// column. Reorder only this source hint, never the user's translation.
export function orderChapterCue(original: string, text: string) {
  const normalized = original.trim().normalize("NFKC");
  const match =
    /^([[【(][^\]】)\n]{1,14}[\]】)])\s*(第\s*(\d{1,3})\s*[話回章])/u.exec(
      normalized,
    );
  if (
    !match ||
    /^제\s*(\d{1,3})\s*[화장회](?:\s|$)/u.exec(text.trim())?.[1] !== match[3]
  )
    return original;
  return match[2] + match[1] + normalized.slice(match[0].length);
}

function inkColumn(src: PNG, clean: PNG, x: number) {
  const { width: w, height: h, data: p } = src;
  let y = h,
    end = 0,
    total = 0,
    off = 0;
  for (let j = 0; j < h; j++) {
    const i = 4 * (j * w + x);
    if (Math.max(p[i], p[i + 1], p[i + 2]) > 112) continue;
    y = Math.min(y, j);
    end = j + 1;
    total++;
    if (delta(i, src, clean) > 88) off++;
  }
  return { y, end, total, off };
}
function firstGroups(src: PNG, clean: PNG, n: number) {
  const { width: w, height: h } = src,
    boxes: BBox[] = [];
  let changed = 0,
    marks = 0;
  for (let x = 0; x < w * 0.65; x++) {
    const { y, end, total, off } = inkColumn(src, clean, x);
    if (total < Math.max(2, h * 0.008)) continue;
    const prev = boxes.at(-1);
    const gap = prev ? x - prev.x - prev.w : Infinity;
    if (gap > Math.max(2, h * 0.014) && boxes.length === n) {
      return gap < w * 0.038 || changed < marks * 0.91
        ? undefined
        : { boxes, left: x };
    }
    if (!prev || gap > Math.max(2, h * 0.014)) {
      boxes.push({ x, y, w: 1, h: end - y });
    } else {
      const bot = Math.max(prev.y + prev.h, end);
      prev.y = Math.min(y, prev.y);
      prev.w = x - prev.x + 1;
      prev.h = bot - prev.y;
    }
    marks += total;
    changed += off;
  }
}
function chapterNumber(jp: string, ko: string) {
  const digits = /^第\s*(\d{1,3})\s*[話章回]$/u.exec(jp.normalize("NFKC"))?.[1];
  return digits && /^제\s*(\d{1,3})\s*[화장회]$/u.exec(ko)?.[1] === digits
    ? digits
    : undefined;
}
export function chapterStamp(src: PNG, clean: PNG, jp: string, ko: string) {
  const digits = chapterNumber(jp, ko);
  if (!digits || src.width < src.height * 1.5) return;
  const parts = firstGroups(src, clean, digits.length + 2);
  if (!parts) return;
  const { left, boxes } = parts,
    marker = boxes[0],
    tail = boxes[boxes.length - 1];
  const center = (a: BBox) => a.y + a.h * 0.5;
  if (
    marker.h < src.height * 0.105 ||
    Math.abs(center(marker) - center(tail)) > marker.h * 0.27 ||
    tail.h < marker.h * 0.72 ||
    tail.h > marker.h * 1.3 ||
    [marker, tail].some((b) => b.w < b.h * 0.6 || b.w > b.h * 1.45) ||
    boxes
      .slice(1, -1)
      .some(
        (b) =>
          b.h < marker.h * 1.5 ||
          b.h > marker.h * 3.4 ||
          b.w > b.h ||
          b.w < b.h * 0.16 ||
          Math.abs(center(b) - center(marker)) > marker.h * 0.49,
      )
  )
    return;
  const cells: ColumnCell[] = boxes.map((b) => ({
    ...b,
    ink: [4, 4, 4],
    glow: 0,
  }));
  return { cells, left };
}

import type { TranslationBlock } from "../../shared/textTypes";
import { letteringDistances } from "./ideogramLetteringEffects";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { spread } from "./ideogramLetteringWeight";
import {
  letterCells,
  terminalInk,
  resizeSuffix,
} from "./ideogramLetteringWordHeight";

function printedPair(block: TranslationBlock, p: LetteringPalette) {
  const {
    frame: f,
    inks: [ink, tail],
  } = p;
  if (
    block.sourceDirection !== "horizontal" ||
    block.fontSizeIntent === "manual" ||
    block.renderBbox ||
    block.autoFitText !== true
  )
    return;
  if (!/^\S{2,5} \S{2,5}$/u.test(block.translatedText)) return;
  if (
    f.h < 140 ||
    f.w < 3 * f.h ||
    f.w < 92 * (block.translatedText.length - 1)
  )
    return;
  return (
    ink.hue >= 0 &&
    tail.hue === -2 &&
    ink.width >= f.h * 0.085 &&
    tail.width >= 7
  );
}
// A contrasting syllable inside the same word must occupy only the
// terminal fraction of the line and align with the middle of the body.
function proportions(
  block: TranslationBlock,
  p: LetteringPalette,
  profile: NonNullable<ReturnType<typeof terminalInk>>,
) {
  const { main, last, split } = profile,
    {
      frame: f,
      inks: [ink],
    } = p;
  const cells = block.translatedText.length - 2;
  const share = ((1 - split.boundary) * cells) / split.boundary;
  if (share < 0.36 || share > 0.78 || main.h < f.h * 0.72 || main.w < f.w * 0.7)
    return;
  if (
    Math.abs(last.y - main.y) > main.h * 0.14 ||
    last.x - main.x < (main.w + last.w) * 0.41
  )
    return;
  const height = last.h / main.h,
    width = last.w / main.h;
  if (
    height < 0.42 ||
    height > 0.66 ||
    width < 0.38 ||
    width > 0.72 ||
    Math.abs(height - width) > 0.17
  )
    return;
  return {
    height: Math.max(0.53, height + 0.025),
    width: Math.max(0.53, width + 0.06),
    halo: Math.min(f.h * 0.065, ink.width * 0.48),
  };
}

type Contrast = { ratio: number; vertical: { width: number; thin: number } };
export function titleSuffix(
  block: TranslationBlock,
  p: LetteringPalette,
  measure: () => Contrast | undefined,
) {
  if (p.inks.length !== 2 || !printedPair(block, p)) return;
  if (p.inks.some((g) => g.purity < 0.82 || g.rim < 0.75)) return;
  const profile = terminalInk(p);
  if (!profile) return;
  const size = proportions(block, p, profile);
  if (!size) return;
  const style = measure();
  if (!style || style.vertical.width < 12 || style.vertical.thin > 0.06) return;
  const specimen = {
    ...block,
    fontFamily: "nanum-myeongjo",
    fontWeight: 700,
    bold: true,
  };
  const { height, width, halo } = size;
  return { specimen, halo, suffix: { height, width, contrast: style.ratio } };
}
// Keep the original contour where an outward stroke could bridge a
// narrow gap. Fall back smoothly to full pressure away from the gap.
function nearGaps(a: Uint8Array, w: number, mask: Uint8Array, reached: number) {
  mask.fill(0);
  for (let row = 0; row < a.length; row += w) {
    let prev = -w;
    for (let x = 0; x < w; x++) {
      if (a[row + x] < 128) continue;
      if (x - prev > 1 && x - prev <= reached + 1)
        mask.fill(255, row + prev + 1, row + x);
      prev = x;
    }
  }
  return letteringDistances(mask, w);
}
function press(a: Uint8Array, w: number, edge: number, depth: number) {
  const light = spread(a, w, [0.6 * depth, 0], edge, false);
  const ink = spread(light, w, [depth, 0.36 * depth], edge, true);
  const radius = Math.ceil(depth * 2) + 3;
  const gap = nearGaps(a, w, light, radius);
  for (let i = 0; i < a.length; i++) {
    if (ink[i] === a[i] || gap[i] >= radius * 12) continue;
    const mix = Math.max(0, gap[i] / 12 - 2) / (radius - 2);
    ink[i] = Math.round(a[i] + mix * (ink[i] - a[i]));
  }
  return { ink, out: light };
}
type Size = { height: number; width: number; contrast: number };
export function placeSuffix(
  a: Uint8Array,
  w: number,
  text: string,
  size: Size,
) {
  const n = text.length - 1,
    cells = letterCells(a, w, n);
  if (!cells) return;
  const gaps = cells.slice(1).map((c, i) => c.start - cells[i].end);
  const split = text.indexOf(" ") - 1;
  const space = gaps[split],
    normal = gaps.filter((_, i) => i !== split);
  if (space < 1.7 * Math.max(...normal)) return;
  const edge = Math.floor((cells[n - 1].start + cells[n - 2].end) / 2);
  return resizeSuffix(a, w, edge, size, (h) => {
    const depth = Math.min(1.8, h * Math.min(0.018, 0.0036 * size.contrast));
    if (depth < 0.85 || Math.min(...normal) < depth * 2 + 4) return;
    return press(a, w, edge, depth);
  });
}

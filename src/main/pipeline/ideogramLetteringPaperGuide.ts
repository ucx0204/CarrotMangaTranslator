import type { MangaPage } from "../../shared/libraryTypes";
import { soundGuards } from "./ideogramLetteringNeighbors";
import { measurePaperRim, displayPaperRim } from "./ideogramLetteringPaperRim";
import type { TranslationBlock } from "../../shared/textTypes";
import { PNG } from "pngjs";
import {
  paperMask,
  paperSound,
  type PaperSound,
} from "./ideogramLetteringPaperRun";
import { displayShadow } from "./ideogramLetteringPaperShadow";
import { letteringDistances } from "./ideogramLetteringEffects";

function smooth(m: Uint8Array, w: number, walk: number[]) {
  const d = letteringDistances(m, w, undefined, true);
  const core = m.map((v, i) => (d[i] >= 47 ? v : 0));
  letteringDistances(core, w, d);
  const result = m.slice();
  for (let i = 0; i < m.length; i++) {
    const v = Math.max(0, Math.round((4.5 - d[i] / 12) * 255));
    if (v < m[i] && attached(result, i, v, walk)) result[i] = v;
  }
  return result;
}
// Add to a single neighboring stroke without joining or closing
// two different arcs. Repeat at the same three opacity levels used
// for the serif edge, proceeding from the original stroke outwards.
function attached(mask: Uint8Array, i: number, v: number, walk: number[]) {
  for (const t of [90, 128, 180]) {
    if (mask[i] >= t === v >= t) continue;
    let n = 0;
    for (let j = 0; j < 8; j++)
      if (mask[i + walk[j]] < t && mask[i + walk[j + 1]] >= t) n++;
    if (n !== 1) return false;
  }
  return true;
}
function paperPressure(m: Uint8Array, w: number, r: number, rounded: boolean) {
  const walk = [-w - 1, -w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1];
  if (rounded) m = smooth(m, w, walk);
  const d = letteringDistances(m, w);
  const dst = m.slice();

  for (let step = 1; step <= r + 1; step++)
    for (let i = 0; i < m.length; i++) {
      if (d[i] > step * 12 || d[i] <= (step - 1) * 12) continue;
      const v = Math.min(255, Math.round(255 * (r + 0.6 - d[i] / 12)));
      if (v > m[i] && attached(dst, i, v, walk)) dst[i] = v;
    }
  return dst;
}
// Resolve the orientation before rendering the template. The editor
// retains the original block and transform for both preview choices.
export function paperSpecimen(
  page: MangaPage,
  block: TranslationBlock,
  src: PNG,
  target: { width: number; height: number },
) {
  const paper = paperSound(block, src, target);
  if (
    paper?.vertical &&
    !paper.axis.slope &&
    !soundGuards(page, block).boxes.length
  )
    paper.rim = measurePaperRim(src, target.height);
  const base = paper?.vertical
    ? { ...block, renderDirection: "vertical" as const }
    : block;
  return { base, paper };
}
export function paperGuide(
  raw: PNG,
  target: PaperSound,
  alpha: (p: PNG) => Uint8Array,
) {
  const { width: w, height: h } = raw;
  const field = paperMask(alpha(raw), w, target);
  if (!field) return;
  const m = paperPressure(
    field.dst,
    w,
    target.vertical ? 2 : 3,
    target.vertical && !target.axis.slope,
  );
  const guide = new PNG({ width: w, height: h }),
    layer = new PNG({ width: w, height: h });
  const { stats, body } = target.style;
  for (let i = 0; i < m.length; i++) {
    for (let j = 0; j < 3; j++) {
      guide.data[4 * i + j] = Math.round(255 - ((255 - body[j]) * m[i]) / 255);
      layer.data[4 * i + j] = m[i] ? body[j] : 0;
    }
    guide.data[4 * i + 3] = 255;
    layer.data[4 * i + 3] = m[i];
  }
  const s = target.display,
    r = target.rim;
  const display = s
    ? (img: PNG) => displayShadow(img, s, alpha(img))
    : r
      ? (img: PNG) => displayPaperRim(img, r, alpha(img))
      : undefined;
  return { guide, layer: display ? display(layer) : layer, stats, display };
}

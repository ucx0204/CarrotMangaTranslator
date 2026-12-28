import type { MangaPage } from "../../shared/libraryTypes";
import { workflowRegionKey } from "../../shared/pageWorkflowPolicy";
import type { TranslationBlock } from "../../shared/textTypes";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import { type InkPart, measureBalloonStrokes } from "./qwenBalloonStrokes";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  type KoharuTypographyCompositeMask,
  unionWindowMasks,
} from "./koharuTypographyMask";
import type { PixelRect } from "./maskGeometry";

type Selection = {
  page: MangaPage;
  block: TranslationBlock;
  segmentation: KoharuTypographySegmentation;
  sourceRect: PixelRect;
  ownedRegionMask: InpaintingWindowMask;
};

/** The last letters of a dialogue column can cross the balloon onto art.
 * Use the shape of the printed column independently of the output direction.
 * The caller has already excluded manual, shared and overlapping selections. */
export function continueDialogueColumn(
  selection: Selection,
  bitmap: Buffer,
  typography: KoharuTypographyCompositeMask,
) {
  if (typography.detectionCount !== 1) return;
  const {
    page,
    block,
    sourceRect: source,
    ownedRegionMask: detected,
    segmentation,
  } = selection;
  const em = block.sourceFontFacePx ?? 0;
  const cut = detected.bounds.y + detected.bounds.h - source.y;
  if (
    !isClippedColumn(source, em, cut) ||
    !isOriginalDialogue(selection) ||
    overlapsSound(segmentation, source)
  )
    return;
  const tone = neutralTones(bitmap, page.width, source);
  if (!tone) return;
  const {
    owned: ink,
    paper,
    parts,
    expand,
  } = measureBalloonStrokes(
    typography.instance,
    detected,
    source,
    tone,
    168,
    5,
  );
  if (parts.length > 180) return;
  const strokes = parts.flatMap((part) => {
    const stroke = matchedStroke(part, source, ink, paper, em);
    return stroke ? [stroke] : [];
  });
  const outside = strokes.filter((p) => p.outside).sort((a, b) => a.y - b.y);
  if (!continuesColumn(strokes, outside, em, cut)) return;
  const selected = new Uint8Array(tone.length);
  for (const part of outside) for (const i of part.pixels) selected[i] = 1;
  const rim = outlinedInk(em, tone, selected, expand);
  if (rim) return unionWindowMasks(detected, { bounds: source, data: rim });
}

function isClippedColumn(r: PixelRect, em: number, cut: number) {
  return (
    em >= 12 &&
    em <= 72 &&
    r.w * r.h <= 100_000 &&
    r.h >= 1.45 * r.w &&
    cut >= 0.52 * r.h &&
    cut <= r.h - 0.55 * em
  );
}

function isOriginalDialogue({ page, block, ownedRegionMask }: Selection) {
  return (
    !ownedRegionMask.outlinedReading &&
    block.textRole === "ordinary" &&
    block.confidence >= 0.8 &&
    block.sourceText.trim() &&
    !block.inpaintExcluded &&
    block.workflowOrigin?.geometryKey === workflowRegionKey(page, block)
  );
}

function overlapsSound(
  segmentation: KoharuTypographySegmentation,
  r: PixelRect,
) {
  return segmentation.detections.some(
    ({ label, box: [x, y, right, bottom] }) =>
      label === "onomatopoeia" &&
      x < r.x + r.w &&
      y < r.y + r.h &&
      right > r.x &&
      bottom > r.y,
  );
}

function neutralTones(bitmap: Buffer, width: number, r: PixelRect) {
  const tone = new Uint8Array(r.w * r.h);
  for (let i = 0; i < tone.length; i++) {
    const pos = 4 * ((r.y + Math.floor(i / r.w)) * width + r.x + (i % r.w));
    const b = bitmap[pos],
      g = bitmap[pos + 1],
      red = bitmap[pos + 2];
    if (
      bitmap[pos + 3] !== 255 ||
      Math.max(b, g, red) - Math.min(b, g, red) > 18
    )
      return;
    tone[i] = g;
  }
  return tone;
}

function matchedStroke(
  { rect: r, data, area }: InkPart,
  { w, h }: PixelRect,
  ink: Uint8Array,
  paper: Uint8Array,
  em: number,
) {
  if (
    Math.min(r.x, r.y, w - r.x - r.w, h - r.y - r.h) < 2 ||
    Math.max(r.w, r.h) > 1.2 * em ||
    Math.min(r.w, r.h) < 2
  )
    return;
  const pixels: number[] = [];
  let hits = 0,
    owned = 0;
  data.forEach((on, i) => {
    if (!on) return;
    const p = (r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w);
    pixels.push(p);
    hits += ink[p];
    owned += paper[p];
  });
  if (hits < 0.9 * area) return;
  const body = Math.min(r.w, r.h) > 0.45 * em && area > 0.12 * em * em;
  return {
    x: r.x + r.w / 2,
    y: r.y,
    h: r.h,
    body,
    inside: owned === area,
    outside: !owned,
    pixels,
  };
}

type Stroke = NonNullable<ReturnType<typeof matchedStroke>>;
function continuesColumn(
  strokes: Stroke[],
  outside: Stroke[],
  em: number,
  cut: number,
) {
  if (outside.length < 2 || outside.length > 18) return false;
  const first = outside.find((p) => p.body);
  if (!first || Math.abs(first.y - cut) > 0.5 * em) return false;
  let bottom = first.y;
  for (const p of outside) {
    if (
      Math.abs(p.x - first.x) > 0.58 * em ||
      p.y < first.y - 0.1 * em ||
      p.y - bottom > 0.5 * em
    )
      return false;
    bottom = Math.max(bottom, p.y + p.h);
  }
  return strokes.some(
    (p) =>
      p.body &&
      p.inside &&
      Math.abs(p.x - first.x) < 0.25 * em &&
      first.y >= p.y + p.h &&
      first.y - p.y - p.h <= 0.43 * em,
  );
}

/** Require a light outline with darker material beyond it. Never extend the
 * rim across a separate line of dark ink in the underlying illustration. */
function outlinedInk(
  em: number,
  tone: Uint8Array,
  selected: Uint8Array,
  expand: ReturnType<typeof measureBalloonStrokes>["expand"],
) {
  const radius = Math.max(2, Math.min(5, Math.round(0.16 * em)));
  const rim = expand(selected, radius);
  const near = expand(selected, 1);
  let edge = 0,
    pale = 0,
    surround = 0,
    darker = 0;
  for (let i = 0; i < rim.length; i++) {
    if (!rim[i] || selected[i]) continue;
    if (near[i]) {
      edge++;
      pale += Number(tone[i] >= 207);
    } else {
      surround++;
      darker += Number(tone[i] < 190);
    }
    if (tone[i] < 168) rim[i] = 0;
  }
  if (
    edge >= 12 &&
    pale >= edge * 0.73 &&
    surround &&
    darker >= 0.09 * surround
  )
    return rim;
}

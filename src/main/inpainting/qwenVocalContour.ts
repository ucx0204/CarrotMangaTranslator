import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import type {
  ComicPageDetection,
  KoharuTypographySegmentation,
} from "../bubbleLayout/contracts";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import type {
  resolveBlockSourceBboxInPixels as sourceBox,
  mergeMaskIntoPage,
  PixelRect,
} from "./maskGeometry";
import type { printMaskGrid } from "./qwenPrintedPigment";
import type { maskComponents } from "./rasterMasks";

type Review = {
  block: TranslationBlock;
  source: {
    page: MangaPage;
    hasProtectedMask?: boolean;
    typographySegmentation?: KoharuTypographySegmentation;
    sourceEraseConstraintsByBlock?: Readonly<
      Record<string, InpaintingWindowMask>
    >;
    bubbleLayoutConstraintBlockIds?: readonly string[];
    sharedInpaintGroupIdsByBlock?: Readonly<Record<string, readonly string[]>>;
  };
};

export type VocalSurface = {
  width: number;
  height: number;
  vocalReview?: Review;
};
type Part = ReturnType<typeof maskComponents>[number];
type Field = {
  bounds: PixelRect;
  gray: Uint8Array;
  strokes: Part[];
  distance: Float32Array;
};

function intersects(
  r: PixelRect,
  [x, y, right, bottom]: number[],
  gap: number,
) {
  return (
    x < r.x + r.w + gap &&
    right > r.x - gap &&
    y < r.y + r.h + gap &&
    bottom > r.y - gap
  );
}

function ownsContour(r: PixelRect, d: ComicPageDetection) {
  const [x, y, right, bottom] = d.box;
  return (
    d.label === "onomatopoeia" &&
    d.mask &&
    d.score >= 0.6 &&
    x <= r.x &&
    y <= r.y &&
    right >= r.x + r.w &&
    bottom >= r.y + r.h &&
    right - x <= 1.5 * r.w &&
    bottom - y <= 1.5 * r.h
  );
}

function isolatedDetection(r: PixelRect, detections: ComicPageDetection[]) {
  let owners = 0;
  for (const d of detections) {
    // A balloon may abut the OCR box, but never the printed line or its fringe.
    if (
      d.label === "panel" ||
      !intersects(r, d.box, d.label === "bubble" ? 1 : 12)
    )
      continue;
    if (!ownsContour(r, d)) return false;
    owners++;
  }
  return owners === 1;
}

function restricted({ source, block }: Review) {
  return (
    block.textRole !== "sound" ||
    block.bubbleLayout ||
    source.hasProtectedMask ||
    source.sourceEraseConstraintsByBlock?.[block.id] ||
    source.bubbleLayoutConstraintBlockIds?.includes(block.id) ||
    source.sharedInpaintGroupIdsByBlock?.[block.id]?.length
  );
}

function unclaimed(r: PixelRect, review: Review, toPixels: typeof sourceBox) {
  const { source, block } = review;
  const { page, typographySegmentation: marks } = source;
  if (
    restricted(review) ||
    !marks ||
    marks.imageWidth !== page.width ||
    marks.imageHeight !== page.height ||
    marks.contextualText?.has(block.id)
  )
    return false;
  return (
    isolatedDetection(r, marks.detections) &&
    !page.blocks.some((b) => {
      if (b.id === block.id) return false;
      const { x, y, w, h } = toPixels(b, page);
      return intersects(r, [x, y, x + w, y + h], 12);
    })
  );
}

// A word-shaped contour pinches around the long vowel and opens out again
// around the small terminal kana. An oval or panel rail does not follow both.
function followsStrokes(rim: Part, strokes: Part[]) {
  const { rect: r, data } = rim;
  const widths = strokes.map(({ rect: s }) => {
    const row = s.y + Math.floor(s.h / 2) - r.y;
    const line = data.subarray(row * r.w, (row + 1) * r.w);
    const left = line.indexOf(1),
      right = line.lastIndexOf(1);
    const width = right - left + 1;
    const offset = 2 * (r.x - s.x) + left + right + 1 - s.w;
    return Math.abs(offset) <= 0.4 * width ? width : 0;
  });
  const [head, dash, tail] = widths;
  return dash > 0 && head > 1.55 * dash && tail > 1.2 * dash;
}

function cleanPaper(f: Field, interior: Uint8Array, toRim: Float32Array) {
  let clean = 0,
    paper = 0;
  for (let i = 0; i < f.gray.length; i++) {
    if (!interior[i]) {
      if (!f.distance[i]) return false;
      if (toRim[i] >= 2 && toRim[i] <= 4 && f.gray[i] < 222) return false;
    } else if (f.distance[i]) {
      if (f.gray[i] < 145) return false;
      paper++;
      if (f.gray[i] >= 232) clean++;
    }
  }
  return clean > 0.8 * paper;
}

function thinPen(f: Field, rim: Part, shell: Uint8Array, depth: Float32Array) {
  const reach = Math.min(18, 0.13 * rim.rect.h);
  return !shell.some(
    (on, p) =>
      on && (f.distance[p] < 2 || f.distance[p] > reach || depth[p] > 5),
  );
}

/** Only add a separate ink component around a confirmed vowel. Keep the
 * existing measured knockout for every incomplete or ambiguous reading. */
export function extendVocalContour(
  f: Field,
  { page, parts }: { page: VocalSurface; parts: Part[] },
  data: Uint8Array,
  tools: {
    sourceBox: typeof sourceBox;
    printMaskGrid: typeof printMaskGrid;
    mergeMaskIntoPage: typeof mergeMaskIntoPage;
  },
) {
  const { bounds, strokes } = f;
  if (!page.vocalReview || strokes.length !== 3) return;
  const candidates = parts.filter((p) => !strokes.includes(p));
  if (candidates.length !== 1 || !followsStrokes(candidates[0], strokes))
    return;
  const rim = candidates[0];
  const { x, y, w, h } = rim.rect;
  if (
    !unclaimed(
      { x: bounds.x + x, y: bounds.y + y, w, h },
      page.vocalReview,
      tools.sourceBox,
    )
  )
    return;
  const grid = tools.printMaskGrid(bounds.w, bounds.h);
  const paint = (p: Part) => {
    const mask = new Uint8Array(data.length);
    tools.mergeMaskIntoPage(mask, bounds.w, p.rect, p.data);
    return mask;
  };
  const shell = paint(rim);
  const spaces = grid.components(
    shell.map((v) => 1 - v),
    1,
  );
  // A single, fully enclosed interior must be smaller than the outside paper.
  if (spaces.length !== 2 || spaces[1].rect.x === 0) return;
  const interior = paint(spaces[1]);
  if (!thinPen(f, rim, shell, grid.distance(interior))) return;
  const toRim = grid.distance(shell);
  if (!cleanPaper(f, interior, toRim)) return;
  for (let i = 0; i < data.length; i++) if (toRim[i] < 1.5) data[i] = 1;
}

import { matchBalloonRim } from "./balloonRim";
import type { RimReading } from "../../shared/pageWorkflowBlockMetadata";
import { MAX_SOUND_EFFECT_DRAWING_HINTS } from "../../shared/pageLimits";
import {
  KOHARU_LAYOUT_MASK_SIZE,
  KOHARU_LAYOUT_QUERY_COUNT,
  KOHARU_LAYOUT_SCORE_THRESHOLDS,
} from "./constants";
import type {
  ComicDetectionBox,
  ComicPageDetection,
  KoharuInstanceMask,
} from "./contracts";

type PageSize = { width: number; height: number };
const [text, effect, bubble, panel] = KOHARU_LAYOUT_SCORE_THRESHOLDS;

function isolated(
  box: ComicDetectionBox,
  page: PageSize,
  detections: readonly ComicPageDetection[],
) {
  const [x, y, right, bottom] = box;
  const step = Math.max(page.width, page.height) / KOHARU_LAYOUT_MASK_SIZE;
  if (
    x < step ||
    y < step ||
    right > page.width - step ||
    bottom > page.height - step
  )
    return false;
  const major = Math.max(right - x, bottom - y);
  const minor = Math.min(right - x, bottom - y);
  return (
    major >= step * 32 &&
    minor >= step * 8 &&
    major >= minor * 1.25 &&
    !detections.some((d) => d.labelId < 2 && touches(box, d.box))
  );
}

function touches(a: ComicDetectionBox, b: ComicDetectionBox) {
  return a[0] <= b[2] && a[1] <= b[3] && b[0] <= a[2] && b[1] <= a[3];
}

type Score = (query: number, label: number) => number;
function borderline(q: number, score: Score) {
  const tx = score(q, 0);
  if (!(tx >= text / 2 && tx <= text)) return false;
  const fx = score(q, 1);
  return (
    fx > text &&
    fx <= effect &&
    tx + fx - tx * fx > effect &&
    score(q, 2) <= bubble &&
    score(q, 3) <= panel
  );
}

// Candidates are never detections. Only offer a bounded number of isolated
// strokes with separate strong groups in the lettering direction.
export function letteringHints(
  page: PageSize,
  detections: readonly ComicPageDetection[],
  score: Score,
  bounds: (query: number) => ComicDetectionBox | null,
  read: (
    query: number,
    box: ComicDetectionBox,
  ) => KoharuInstanceMask | undefined,
  rims: RimReading[] = [],
): ComicDetectionBox[] {
  const possible: Array<{ q: number; box: ComicDetectionBox }> = [];
  for (let q = 0; q < KOHARU_LAYOUT_QUERY_COUNT; q++) {
    if (!borderline(q, score)) continue;
    const box = bounds(q);
    if (!box) continue;
    if (matchBalloonRim(detections, box, page))
      rims.push({ box, query: q, confidence: score(q, 1) });
    if (!isolated(box, page, detections)) continue;
    possible.push({ q, box });
    if (possible.length > MAX_SOUND_EFFECT_DRAWING_HINTS) return [];
  }
  const boxes: ComicDetectionBox[] = [];
  for (const { q, box } of possible) {
    if (possible.some((b) => b.q !== q && touches(box, b.box))) continue;
    const mask = read(q, box);
    if (mask && distinctStrokes(mask, box, page, detections)) boxes.push(box);
  }
  return boxes;
}

type Window = { left: number; top: number; w: number; h: number };
function pixelWindow(
  mask: KoharuInstanceMask,
  box: ComicDetectionBox,
  page: PageSize,
): Window {
  const [left, top, right, bottom] = box.map((v, i) =>
    Math.ceil(
      v * (i % 2 ? mask.height / page.height : mask.width / page.width) - 0.5,
    ),
  );
  return { left, top, w: right - left, h: bottom - top };
}
function unowned(detections: readonly ComicPageDetection[], i: number) {
  for (const d of detections)
    if (d.labelId < 2 && !(d.mask && d.mask.logits[i] <= 0)) return false;
  return true;
}

function measure(
  mask: KoharuInstanceMask,
  { left, top, w, h }: Window,
  detections: readonly ComicPageDetection[],
) {
  const { width, height, logits } = mask;
  const right = left + w,
    bottom = top + h;
  const vertical = h > w;
  let pixels = 0,
    inside = 0,
    strong = 0;
  let x0 = width,
    y0 = height,
    x1 = -1,
    y1 = -1;
  const bands = new Uint16Array(Math.max(w, h));
  for (let i = 0; i < logits.length; i++) {
    if (!(logits[i] > 0)) continue;
    pixels++;
    if (!unowned(detections, i)) return;
    const x = i % width,
      y = Math.floor(i / width);
    if (x < left || x >= right || y < top || y >= bottom) continue;
    inside++;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
    if (logits[i] >= 2) {
      strong++;
      bands[vertical ? y - top : x - left]++;
    }
  }

  return {
    pixels,
    inside,
    strong,
    bands,
    spanX: x1 - x0 + 1,
    spanY: y1 - y0 + 1,
  };
}

function divided(
  mask: KoharuInstanceMask,
  { left, top, w, h }: Window,
  i: number,
) {
  let seen = false,
    gap = false;
  const vertical = h > w;
  for (let j = 0; j < (vertical ? w : h); j++) {
    const x = left + (vertical ? j : i),
      y = top + (vertical ? i : j);
    if (mask.logits[y * mask.width + x] < 2) gap = seen;
    else if (gap) return true;
    else seen = true;
  }
  return false;
}

function separateBands(
  mask: KoharuInstanceMask,
  area: Window,
  bands: Uint16Array,
  inside: number,
) {
  let active = 0,
    split = 0;
  const widths = new Set<number>();
  // Reject disconnected flecks, solid parallel rules and uniform stripes.
  let groups = 0,
    weight = 0;
  for (let i = 0; i <= bands.length; i++) {
    if (bands[i]) {
      weight += bands[i];
      active++;

      widths.add(bands[i]);
      if (divided(mask, area, i)) split++;
    } else {
      if (8 * weight >= inside) groups++;
      weight = 0;
    }
  }
  return groups >= 2 && 8 * split >= active && widths.size >= 3;
}

function distinctStrokes(
  mask: KoharuInstanceMask,
  box: ComicDetectionBox,
  page: PageSize,
  detections: readonly ComicPageDetection[],
) {
  const area = pixelWindow(mask, box, page);
  const m = measure(mask, area, detections);
  if (!m || !m.inside) return false;
  const { spanX, spanY, inside, pixels, strong, bands } = m;
  const extent = spanX * spanY;
  if (
    10 * inside < 9 * pixels ||
    4 * strong < 3 * inside ||
    3 * spanX < 2 * area.w ||
    3 * spanY < 2 * area.h ||
    8 * inside < extent ||
    2 * inside > extent
  )
    return false;
  return separateBands(mask, area, bands, inside);
}

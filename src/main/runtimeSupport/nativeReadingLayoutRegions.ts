import type {
  ComicPageDetection,
  ComicPageDetectionResult,
  KoharuInstanceMask,
} from "../bubbleLayout/contracts";
import { acquireRaster } from "./nativeRasterBinding";
import type { Stages } from "./nativeRasterStages";

const entries = 101;
const observation = 7;
const header = 10;
const diagnostics = 9;
const classes = { text: 0, onomatopoeia: 1, bubble: 2, panel: 3 };
type Id = (detection: ComicPageDetection, index: number) => string;
type Bbox = ComicPageDetection["box"];

function uniform(result: ComicPageDetectionResult) {
  const { detections } = result;
  if (detections.length < 1 || detections.length > 160) return;
  const first = detections[0].mask;
  if (!first) return;
  const { width, height } = first;
  const n = width * height;
  // On small grids, the per-instance path already needs little space.
  // Cap both the packed page and the shared, full-resolution scratch.
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    Math.min(width, height) <= 0 ||
    Math.max(width, height) > 65535 ||
    n < 32768 ||
    n > 1048576
  )
    return;
  const matches = (v?: KoharuInstanceMask) =>
    v &&
    !v.strip &&
    v.width === width &&
    v.height === height &&
    v.logits.length === n;
  if (detections.every((d) => matches(d.mask))) {
    return { width, height, n, plane: Math.ceil(width / 8) * height };
  }
}

type Grid = NonNullable<ReturnType<typeof uniform>>;

// Use a single reusable byte plane for text refinement. The live page
// owns only one bit per cell per proposal, including balloons and panels.
function collect(
  result: ComicPageDetectionResult,
  grid: Grid,
  maskPolicy: readonly number[],
  measure: Stages["readingMask"],
) {
  const { detections, imageWidth, imageHeight } = result;
  const { width, plane, n } = grid;
  const scratch = new Uint8Array(n);
  const packed = new Uint8Array(plane * detections.length);
  const text = Float64Array.of(
    imageWidth,
    imageHeight,
    0,
    0,
    0,
    0,
    ...maskPolicy,
  );
  const untrimmed = Float64Array.of(0);
  // Each mask contributes one observation and rarely any peer gaps.
  // Reserve room for a full candidate list and decline excessive tails.
  const list = entries * observation;
  const rows = new Float64Array(
    detections.length * (header + observation) + 2 * list,
  );
  let cursor = 0;
  for (let i = 0; i < detections.length; i++) {
    const d = detections[i];
    const start = cursor + header;
    if (!d.mask || start + list > rows.length) return;
    text.set(d.box, 2);
    const count = measure(
      width,
      d.mask.logits,
      d.label === "text" ? text : untrimmed,
      scratch,
      packed.subarray(i * plane, (i + 1) * plane),
      rows.subarray(start, start + list),
    );
    if (count === undefined || count > entries) return;
    if (count === 0) continue;
    rows[cursor] = i;
    rows[cursor + 1] = classes[d.label];
    rows[cursor + 2] = d.score;
    rows[cursor + 3] = Number(!!d.reviewAsDrawing);
    rows[cursor + 4] =
      d.verifiedColumn === "pair" ? 2 : Number(!!d.verifiedColumn);
    rows.set(d.box, cursor + 5);
    rows[cursor + 9] = count;
    cursor = start + count * observation;
  }
  return { packed, rows: rows.subarray(0, cursor) };
}

function inPage(
  [left, top, right, bottom]: Bbox,
  source: ComicPageDetectionResult,
) {
  return (
    left >= 0 &&
    top >= 0 &&
    right <= source.imageWidth &&
    bottom <= source.imageHeight &&
    left < right &&
    top < bottom
  );
}

function readRegion(
  data: Float64Array,
  at: number,
  result: ComicPageDetectionResult,
  id: Id,
) {
  const bbox: Bbox = [data[at], data[at + 1], data[at + 2], data[at + 3]];
  const detectorConfidence = data[at + 4];
  const count = data[at + 5];
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    at + 6 + count > data.length ||
    !inPage(bbox, result) ||
    detectorConfidence < 0 ||
    detectorConfidence > 1
  )
    return;
  const sourceDetectionIds: string[] = [];
  for (let i = 0; i < count; i++) {
    const slot = data[at + 6 + i];
    const detection = result.detections[slot];
    if (!detection) return;
    sourceDetectionIds.push(id(detection, slot));
  }
  return {
    bbox,
    detectorConfidence,
    sourceDetectionIds,
    recognitionBboxes: [] as Bbox[],
  };
}

function parse(data: Float64Array, result: ComicPageDetectionResult, id: Id) {
  const counts = data.subarray(0, diagnostics);
  if (
    counts.length < diagnostics ||
    !counts.every((n) => Number.isInteger(n) && n >= 0) ||
    counts[0] + counts[1] > result.detections.length ||
    !data.every(Number.isFinite)
  )
    return;
  let at = diagnostics;
  const dialogue = [];
  const effects = [];
  for (let i = 0; i < counts[0] + counts[1]; i++) {
    const region = readRegion(data, at, result, id);
    if (!region) return;
    if (i < counts[0]) dialogue.push(region);
    else effects.push(region);
    at += 6 + region.sourceDetectionIds.length;
  }
  if (at !== data.length) return;
  return {
    dialogue,
    effects,
    diagnostics: {
      dialogueFragmentMerges: 0,
      dialogueOverlapMerges: counts[2],
      dialogueOverlapCuts: counts[3],
      dialogueOwnershipSkips: counts[4],
      rejectedDialogueCount: counts[5],
      effectOverlapMerges: counts[6],
      effectOverlapCuts: counts[7],
      rejectedEffectCount: counts[8],
    },
  };
}

export function tryReadingRegions(
  result: ComicPageDetectionResult,
  maskPolicy: readonly number[],
  regionPolicy: readonly number[],
  id: Id,
) {
  const grid = uniform(result);
  if (!grid) return;
  const native = acquireRaster();
  if (!native?.readingMask || !native.readingRegions) return;
  const page = collect(result, grid, maskPolicy, native.readingMask);
  if (!page) return;
  const plan = Float64Array.of(
    grid.height,
    result.imageWidth,
    result.imageHeight,
    ...regionPolicy,
  );
  const out = new Float64Array(diagnostics + 7 * result.detections.length);
  const used = page.rows.length
    ? native.readingRegions(grid.width, page.packed, page.rows, plan, out)
    : diagnostics;
  if (used === undefined || used > out.length) return;
  return parse(out.subarray(0, used), result, id);
}

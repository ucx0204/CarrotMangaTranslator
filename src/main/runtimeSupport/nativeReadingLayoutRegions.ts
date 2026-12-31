import type {
  ComicPageDetection,
  ComicPageDetectionResult,
  KoharuInstanceMask,
} from "../bubbleLayout/contracts";
import { acquireRaster } from "./nativeRasterBinding";
import { fieldGrid } from "./nativeReadingLayoutGrid";
import type { Stages } from "./nativeRasterStages";

const entries = 101;
const observation = 7;
const header = 10;
const diagnostics = 9;
const classes = { text: 0, onomatopoeia: 1, bubble: 2, panel: 3 };
type Id = (detection: ComicPageDetection, index: number) => string;
type Bbox = ComicPageDetection["box"];

function sameGrid(first: KoharuInstanceMask, mask?: KoharuInstanceMask) {
  if (!mask || mask.width !== first.width) return false;
  if (!first.strip)
    return (
      !mask.strip &&
      mask.height === first.height &&
      mask.logits.length === mask.width * mask.height
    );
  const { strip } = mask;
  return (
    !!strip &&
    strip.y === first.strip.y &&
    strip.height === first.strip.height &&
    strip.rows === first.strip.rows &&
    !!fieldGrid(mask)
  );
}

function uniform(result: ComicPageDetectionResult) {
  const { detections } = result;
  const first = detections[0]?.mask;
  if (!first || detections.length > 160) return;
  if (first.strip && first.strip.height !== result.imageHeight) return;
  const grid = fieldGrid(first);
  if (!grid) return;
  const { width, height } = grid;
  const n = width * height;
  // On small grids, the per-instance path already needs little space.
  // Cap both the packed page and the shared, full-resolution scratch.
  if (Math.max(width, height) > 65535 || n < 32768 || n > 1048576) return;
  if (detections.every((d) => sameGrid(first, d.mask))) {
    return {
      width,
      height,
      n,
      plane: Math.ceil(width / 8) * height,
      compact: !!first.strip,
    };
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
  compact?: Stages["readingStripMask"],
) {
  const { detections, imageWidth, imageHeight } = result;
  const { width, plane, n } = grid;
  const frame = Uint32Array.of(0, grid.height);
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
    const params = d.label === "text" ? text : untrimmed;
    const bits = packed.subarray(i * plane, (i + 1) * plane);
    const stats = rows.subarray(start, start + list);
    const { logits, strip } = d.mask;
    if (strip) frame[0] = strip.first;
    const count = strip
      ? compact?.(width, logits, frame, params, scratch, bits, stats)
      : measure(width, logits, params, scratch, bits, stats);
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
  if (grid.compact && !native.readingStripMask) return;
  const page = collect(
    result,
    grid,
    maskPolicy,
    native.readingMask,
    native.readingStripMask,
  );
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

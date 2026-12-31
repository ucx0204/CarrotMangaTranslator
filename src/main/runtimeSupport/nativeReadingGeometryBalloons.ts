import type { KoharuInstanceMask } from "../bubbleLayout/contracts";
import type {
  RefinedBubbleRegion,
  BlockBubbleCandidate,
} from "../bubbleLayout/bubbleMaskTypes";
import { acquireRaster } from "./nativeRasterBinding";
import { sharedClaimPlan } from "./nativeOwnership";

type Crop = { x: number; y: number; width: number; height: number };
type Selected = { promptCoverage: number; regions: RefinedBubbleRegion[] };

const recordSize = 6;
const reportSize = 2 + 4 * recordSize;

function groupPlan(
  members: readonly BlockBubbleCandidate[],
  policy: readonly number[],
) {
  const first = sharedClaimPlan(members[0].ownershipPartition, policy);
  if (!first) return;
  const { claims, window } = first;
  const frames = [window.x, window.y];
  const input: number[] = [];
  for (const [index, member] of members.entries()) {
    const field =
      index === 0 ? first : sharedClaimPlan(member.ownershipPartition, policy);
    if (!field || claims !== field.claims) return;
    const prompts = member.promptBoxes;
    if (!prompts.length || prompts.length > 128) return;
    frames.push(prompts.length, field.plan.length);
    for (const { x, y, w, h } of prompts) input.push(x, y, w, h);
    input.push(...field.plan);
  }
  return { claims, frames, input: Float64Array.from(input) };
}

function inside([x, y, w, h, area, count]: Float64Array, crop: Crop) {
  return (
    x >= crop.x &&
    y >= crop.y &&
    w > 0 &&
    h > 0 &&
    x + w <= crop.x + crop.width &&
    y + h <= crop.y + crop.height &&
    area > 0 &&
    area <= w * h &&
    count > 0 &&
    count <= area
  );
}

function validReport(count: number, coverage: number) {
  return (
    Number.isInteger(count) &&
    count >= 0 &&
    count <= 4 &&
    coverage >= 0 &&
    coverage <= 1
  );
}

// Only inflate the selected, tightly clipped regions. Every candidate gets
// private byte arrays, just as if its mask had been refined independently.
function unpack(crop: Crop, reports: Float64Array, spans: Uint32Array) {
  const expand = acquireRaster()?.cropRuns;
  if (!expand) return;
  const selected: (Selected | null)[] = [];
  let cursor = 0;
  for (let i = 0; i < reports.length; i += reportSize) {
    const coverage = reports[i];
    const count = reports[i + 1];
    if (!validReport(count, coverage)) return;
    const regions: RefinedBubbleRegion[] = [];
    for (let n = 0; n < count; n++) {
      const offset = i + 2 + recordSize * n;
      const row = reports.subarray(offset, offset + recordSize);
      if (!row.every(Number.isSafeInteger) || !inside(row, crop)) return;
      const [x, y, w, h, area, runs] = row;
      const end = cursor + 2 * runs;
      if (end > spans.length) return;
      const mask = new Uint8Array(w * h);
      const amount = expand(
        w,
        spans.subarray(cursor, end),
        Uint32Array.of(0, 0, w, h),
        mask,
      );
      if (amount !== area) return;
      regions.push({ width: w, height: h, bounds: { x, y, w, h }, area, mask });
      cursor = end;
    }
    selected.push(count ? { regions, promptCoverage: coverage } : null);
  }
  if (cursor === spans.length) return selected;
}

export function trySharedBalloon(
  mask: KoharuInstanceMask,
  crop: Crop,
  grid: readonly number[],
  erase: boolean,
  members: readonly BlockBubbleCandidate[],
  policy: readonly number[],
) {
  const refine = acquireRaster()?.readingBalloonGroup;
  const { x, y, width, height } = crop;
  const n = width * height;
  if (
    !refine ||
    members.length < 2 ||
    members.length > 6 ||
    n < 1024 ||
    n > 4_000_000
  )
    return;
  const plan = groupPlan(members, policy);
  if (!plan) return;
  const frame = Uint32Array.of(
    x,
    y,
    width,
    height,
    ...grid,
    Number(erase),
    ...plan.frames,
  );
  // Allow several runs on every retained row. Highly fragmented masks
  // decline the group and keep the existing per-block builder.
  const limit = Math.min(65536, Math.max(256, 3 * height * members.length));
  const spans = new Uint32Array(2 * limit);
  const reports = new Float64Array(reportSize * members.length);
  const used = refine(
    width,
    mask.logits,
    frame,
    plan.input,
    plan.claims,
    spans,
    reports,
  );
  if (used === undefined || used > limit) return;
  return unpack(crop, reports, spans.subarray(0, used * 2));
}

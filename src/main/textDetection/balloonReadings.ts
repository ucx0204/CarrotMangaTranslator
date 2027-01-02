import type { WorkflowBlockMetadata } from "../../shared/pageWorkflowBlockMetadata";
import type { ComicPageDetectionResult } from "../bubbleLayout/contracts";
import { MAX_BLOCKS_PER_PAGE } from "../../shared/pageLimits";
import { overlap } from "../bubbleLayout/outputs";
import {
  renumberRegions,
  type HayaiRegion,
  type HayaiRegionManifest,
} from "./hayaiRegionManifest";

export type PrintEvidence = NonNullable<WorkflowBlockMetadata["printEvidence"]>;
type Box = HayaiRegion["bbox"];

function padded([x, y, r, b]: Box, page: HayaiRegionManifest): Box {
  const scale = Math.max(page.width, page.height) / 1920;
  const p = Math.max(2, Math.round(Math.min(6 * scale, 0.2 * (r - x))));
  return [
    Math.max(0, x - p),
    Math.max(0, y - p),
    Math.min(page.width, r + p),
    Math.min(page.height, b + p),
  ];
}

// The OCR crop may already include the final glyph even though the text
// detector stopped above it. Carry the unclaimed ink to the paper check
// without growing this region or creating a second translation.
function trailingInk([x, y, r, b]: Box, [l, t, u, v]: Box) {
  const w = r - x,
    h = b - y;
  return (
    h >= 2 * w &&
    l >= x + 2 &&
    u <= r - 2 &&
    t >= b - 0.28 * h &&
    v <= b - 2 &&
    b - v <= 0.18 * w &&
    v - t >= u - l
  );
}

// The detector mask can legitimately include half a column beyond its
// proposal. Enlarge the original crop once, never translate the ink twice.
function clipped(owner: HayaiRegion, ink: Box, pad: Box): Box | undefined {
  const [x, y, r, b] = owner.bbox;
  if (
    owner.recognitionBboxes?.length ||
    owner.sourceDetectionIds.length !== 1 ||
    overlap(owner.bbox, ink).nested < 0.2 ||
    ink[1] < y - 0.1 * (b - y) ||
    ink[3] > b + 0.1 * (b - y) ||
    ink[2] - ink[0] > 0.52 * (r - x)
  )
    return;
  if (ink[0] >= x && ink[2] <= r)
    return trailingInk(owner.bbox, ink) ? owner.bbox : undefined;
  return [
    Math.min(x, pad[0]),
    Math.min(y, pad[1]),
    Math.max(r, pad[2]),
    Math.max(b, pad[3]),
  ];
}

function include(
  page: HayaiRegionManifest,
  regions: HayaiRegion[],
  ink: Box,
  evidence: Map<HayaiRegion, PrintEvidence>,
) {
  const pad = padded(ink, page);
  const claims = regions.filter((r) => overlap(ink, r.bbox).nested > 0);
  const owner = claims[0];
  const box = owner ? clipped(owner, ink, pad) : pad;
  if (
    !box ||
    claims.length > 1 ||
    page.effectRegions.some((r) => overlap(r.bbox, box).nested > 0) ||
    regions.some((r) => r !== owner && overlap(r.bbox, box).nested > 0)
  )
    return false;
  if (owner) {
    if (evidence.has(owner)) return false;
    evidence.set(owner, { clippedInk: ink });
    owner.bbox = box;
    return true;
  }
  if (
    ink[3] - ink[1] < 1.35 * (ink[2] - ink[0]) ||
    regions.length >= MAX_BLOCKS_PER_PAGE
  )
    return false;
  regions.push({
    id: 0,
    regionId: "",
    kind: "dialogue",
    bbox: box,
    // Only the balloon was detected. Never invent a text score or mask ID.
    detectorConfidence: 0,
    sourceDetectionIds: [],
  });
  evidence.set(regions[regions.length - 1], "pending");
  return true;
}

function isMargin(page: ComicPageDetectionResult, r: HayaiRegion) {
  const [id] = r.sourceDetectionIds;
  if (r.sourceDetectionIds.length !== 1 || !id.startsWith("T")) return false;
  return page.detections[Number(id.slice(1)) - 1]?.verifiedColumn === "margin";
}

export function recoverBalloonReadings(
  manifest: HayaiRegionManifest,
  page?: ComicPageDetectionResult,
) {
  if (!page) return { manifest };
  const readings = page.balloonReadings;
  const evidence = new Map<HayaiRegion, PrintEvidence>();
  if (readings?.length) {
    const dialogueRegions = manifest.dialogueRegions.map((r) => ({ ...r }));
    for (const box of readings)
      include(manifest, dialogueRegions, box, evidence);
    if (evidence.size) {
      renumberRegions(dialogueRegions, "D");
      manifest = { ...manifest, dialogueRegions };
    }
  }
  for (const r of manifest.dialogueRegions)
    if (isMargin(page, r)) evidence.set(r, "margin");
  if (!evidence.size) return { manifest };
  const printEvidence = new Map<number, PrintEvidence>();
  for (const [r, hit] of evidence) printEvidence.set(r.id, hit);
  return { manifest, printEvidence };
}

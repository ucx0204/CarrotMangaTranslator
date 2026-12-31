import {
  restoreStripMask,
  type ComicDetectionBox,
  type ComicPageDetection,
  type ComicPageDetectionResult,
  type KoharuInstanceMask,
} from "../bubbleLayout/contracts";
import type { HayaiRegionManifest, HayaiRegion } from "./hayaiRegionManifest";

/** The geometry engine compares binary masks cell by cell. Give it one
 * original detector grid at a time and restore source coordinates only once. */
export function buildStripManifest(
  page: ComicPageDetectionResult,
  build: (part: ComicPageDetectionResult) => HayaiRegionManifest,
  tryCompact: (
    part: ComicPageDetectionResult,
  ) => HayaiRegionManifest | undefined,
) {
  const merged = build({ ...page, detections: [] });
  const groups = new Map<
    number,
    {
      height: number;
      members: {
        item: ComicPageDetection;
        mask: KoharuInstanceMask;
        index: number;
      }[];
    }
  >();
  page.detections.forEach((item, index) => {
    const strip = item.mask?.strip;
    if (!strip || !item.mask) return;
    if (!groups.has(strip.y))
      groups.set(strip.y, { height: strip.height, members: [] });
    groups.get(strip.y)?.members.push({ item, mask: item.mask, index });
  });
  for (const [y, { height, members }] of groups) {
    const local = {
      imageWidth: page.imageWidth,
      imageHeight: height,
      detections: members.map(({ item }) => ({
        ...item,
        box: translate(item.box, -y),
      })),
    };
    let band = tryCompact(local);
    if (!band) {
      // Older runtimes and the portable path compare uniform full grids.
      // Expand only the private detection list belonging to this band.
      local.detections.forEach((d, i) => {
        d.mask = restoreStripMask(members[i].mask);
      });
      band = build(local);
    }
    for (const key of Object.keys(
      band.diagnostics,
    ) as (keyof HayaiRegionManifest["diagnostics"])[])
      merged.diagnostics[key] += band.diagnostics[key];
    for (const key of ["dialogueRegions", "effectRegions"] as const)
      for (const region of band[key])
        merged[key].push({
          ...region,
          bbox: translate(region.bbox, y),
          ...(region.recognitionBboxes && {
            recognitionBboxes: region.recognitionBboxes.map((box) =>
              translate(box, y),
            ),
          }),
          sourceDetectionIds: region.sourceDetectionIds.map(
            (id) =>
              id[0] +
              String(members[Number(id.slice(1)) - 1].index + 1).padStart(
                3,
                "0",
              ),
          ),
        });
  }
  renumber(merged.dialogueRegions, "D");
  renumber(merged.effectRegions, "FX");
  return merged;
}

function translate(box: ComicDetectionBox, dy: number): ComicDetectionBox {
  return [box[0], box[1] + dy, box[2], box[3] + dy];
}

function renumber(regions: HayaiRegion[], prefix: string) {
  regions.sort((a, b) => a.bbox[1] - b.bbox[1] || b.bbox[2] - a.bbox[2]);
  regions.forEach((region, index) => {
    region.id = index + 1;
    region.regionId = prefix + String(region.id).padStart(3, "0");
  });
}

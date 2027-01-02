export const HAYAI_REGION_SCHEMA =
  "hayai-dialogue-effect-separated-v1" as const;

type PixelBox = [number, number, number, number];

export type HayaiRegion = {
  id: number;
  regionId: string;
  kind: "dialogue" | "effect";
  bbox: PixelBox;
  detectorConfidence: number;
  recognitionBboxes?: PixelBox[];
  sourceDetectionIds: string[];
};

export type HayaiRegionManifest = {
  schemaVersion: typeof HAYAI_REGION_SCHEMA;
  width: number;
  height: number;
  dialogueRegions: HayaiRegion[];
  effectRegions: HayaiRegion[];
  diagnostics: {
    dialogueFragmentMerges: number;
    dialogueOverlapMerges: number;
    dialogueOverlapCuts: number;
    dialogueOwnershipSkips: number;
    rejectedDialogueCount: number;
    effectOverlapMerges: number;
    effectOverlapCuts: number;
    rejectedEffectCount: number;
  };
};

/** The OCR file and its readers both use stable, one-based IDs. */
export function renumberRegions(regions: HayaiRegion[], prefix: "D" | "FX") {
  regions.sort((a, b) => a.bbox[1] - b.bbox[1] || b.bbox[2] - a.bbox[2]);
  regions.forEach((region, index) => {
    region.id = index + 1;
    region.regionId = prefix + String(region.id).padStart(3, "0");
  });
}

import type { TranslationOptions } from "../src/main/settings/appSettingsTypes";
import { getLegacyGemmaPresetForVramMode } from "../src/main/settings/gemmaModelPresets";
import type { MangaPage } from "../src/shared/libraryTypes";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../src/shared/pageWorkflowPolicy";
import {
  resolvePendingSoundEffectReviewRegions,
  type SoundEffectReview,
} from "../src/shared/soundEffectReview";
import type { BBox, TranslationBlock } from "../src/shared/textTypes";

export const options = {
  modelProvider: "gemma",
  modelSource: "huggingface",
  gemmaVramMode: "economy26b",
  ...getLegacyGemmaPresetForVramMode("economy26b"),
  sourceLanguage: "auto",
  targetLanguage: "ko",
} as TranslationOptions;
export const rect = { x: 107, y: 157, w: 606, h: 546 };
export const size = { width: rect.w, height: rect.h };
export const bbox = { x: 160, y: 210, w: 500, h: 440 };
export const when = "2026-01-01T00:00:00.000Z";

export function fixture(imagePath = "test.png", adjusted = false) {
  const id = adjusted ? "FX001" : "manual-1";
  const review: SoundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [],
    resolvedRegions: [],
  };
  if (adjusted) {
    review.regions.push({
      id,
      detectorConfidence: 0.8,
      recognizedText: "old",
      bbox: { ...bbox, w: 100 },
    });
    review.regionOverrides.push({ regionId: id, bbox, updatedAt: when });
  } else {
    review.manualRegions.push({
      id,
      bbox,
      detectorConfidence: 1,
      createdAt: when,
    });
  }
  const page = {
    imagePath,
    width: 1000,
    height: 1000,
    soundEffectReview: review,
  } as MangaPage;
  const block = (id: string, sourceText: string, box: BBox) => {
    const b = {
      id,
      sourceText,
      bbox: box,
      bboxSpace: "normalized_1000",
      textRole: "ordinary",
    } as TranslationBlock;
    b.workflowOrigin = {
      geometryKey: workflowRegionKey(page, b),
      initialFontSize: 16,
    };
    return b;
  };
  page.blocks = [
    block("inside", adjusted ? "声だ" : "！？", {
      x: 385,
      y: 345,
      w: 35,
      h: 50,
    }),
    block("other", "そう", { x: 40, y: 50, w: 60, h: 40 }),
    block("more", "ハイ", { x: 380, y: 840, w: 50, h: 40 }),
  ];
  const [region] = resolvePendingSoundEffectReviewRegions(review, page.blocks);
  return { page, review, region };
}

// Six sloping strokes above and below a stripe that crosses the artwork.
// The small, solid ink patch falls inside the independently detected dialogue.
export function draw(hollow = false, stripe = true, strokes = 6) {
  const data = Buffer.alloc(rect.w * rect.h * 4, 255);
  function ink(x: number, y: number) {
    const i = 4 * (y * rect.w + x);
    data.fill(0, i, i + 3);
  }
  if (stripe) {
    for (let y = 245; y < 346; y++) for (let x = 0; x < rect.w; x++) ink(x, y);
  }
  for (let y = 195; y < 222; y++) for (let x = 280; x < 304; x++) ink(x, y);
  const start = [74, 145, 216, 325, 410, 488];
  for (const [i, x] of start.slice(0, strokes).entries()) {
    for (let row = 0; row < 100; row++) {
      for (let col = 0; col < 34; col++) {
        if (!hollow || row < 2 || row >= 98 || col < 2 || col >= 32)
          ink(x + col + Math.floor(row / 4), (i < 3 ? 75 : 367) + row);
      }
    }
  }
  return data;
}

export const titleCrop = { x: 178, y: 278, w: 355, h: 225 };
export const readingSize = { width: 606, height: 384 };
export function receipt(page: MangaPage) {
  page.pageWorkflow = {
    runId: "982b8bc6-3709-4e00-af47-4638fc8d382b",
    planKey: "read",
    findings: [],
    steps: {
      ocr: {
        status: "completed",
        inputKey: "source",
        outputKey: workflowStageKey(page, "ocr"),
      },
    },
  };
}
export function title(imagePath?: string) {
  const { page, review, region } = fixture(imagePath);
  // The last fractional column and row land just beyond the rounded crop.
  region.bbox = review.manualRegions[0].bbox = {
    x: 200.8,
    y: 300.75,
    w: 310.5,
    h: 180.5,
  };
  page.blocks.shift();
  page.blocks[0].sourceText = "音がする";
  page.analysisStatus = "idle";
  receipt(page);
  return { page, review, region };
}

// A light row of small print crossing the selection and separate coloured
// strokes below it. The sides are clear all the way through the selection.
export function printed() {
  const { width, height } = readingSize;
  const data = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const k = 4 * (y * width + x);
      if (y < 60) {
        if (x % 30 < 14) data.fill(0, k, k + 3);
        else if (x % 30 === 14) data.fill(128, k, k + 3);
      } else if (x > 64 && x < 540) {
        const offset = (x + Math.floor(y / 8)) % 55;
        if (offset < 25) data.writeUInt32LE(0xff36c55b, k);
        else if (offset < 39) data.fill(0, k, k + 3);
      }
    }
  }
  return data;
}

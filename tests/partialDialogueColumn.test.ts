import { reviewBalloonMarks } from "../src/main/bubbleLayout/balloonMarks";
import { afterEach, expect, it } from "vitest";
import type {
  ComicPageDetectionResult,
  KoharuInstanceMask,
} from "../src/main/bubbleLayout/contracts";
import type { TranslationOptions } from "../src/main/appSettings";
import type { HayaiRegion } from "../src/main/textDetection/hayaiRegionManifest";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";
import { completeDialogueColumns } from "../src/main/textDetection/partialDialogueColumn";
import { prepareHayaiRegions } from "../src/main/textDetection/hayaiRegionPrepass";
import {
  cleanupPipelineTempDirs,
  basePipelineOptions,
} from "./helpers/wholePagePipelineHarness";

afterEach(cleanupPipelineTempDirs);
function grid() {
  const width = 140,
    height = 174,
    logits = new Float32Array(width * height);
  function mark(x: number, y: number, w: number, h: number) {
    for (let i = y; i < y + h; i++)
      logits.fill(1, i * width + x, i * width + x + w);
  }
  const mask: KoharuInstanceMask = { width, height, logits };
  return { mark, mask };
}
function sample() {
  const t = grid(),
    s = grid();
  // A column continues down from the left half of a two-column reading.
  t.mark(52, 21, 16, 66);
  t.mark(27, 42, 17, 42);
  s.mark(27, 84, 17, 48);
  const page: ComicPageDetectionResult = {
    imageWidth: 140,
    imageHeight: 174,
    detections: [
      {
        labelId: 0,
        label: "text",
        score: 0.45,
        box: [24, 17, 72, 136],
        mask: t.mask,
      },
      {
        labelId: 1,
        label: "onomatopoeia",
        score: 0.46,
        box: [24, 81, 46, 136],
        mask: s.mask,
      },
    ],
  };
  const manifest = buildHayaiRegionManifest(page);
  const [body] = manifest.dialogueRegions,
    [fx] = manifest.effectRegions;
  const run = () => completeDialogueColumns(page, manifest);
  return { page, manifest, body, fx, run, t, s };
}
it("uses the joined detector box for a cut-off ending and leaves the raw masks and peers in place", () => {
  const { page, manifest, body, fx, run } = sample();
  const peer: HayaiRegion = {
    ...fx,
    id: 2,
    regionId: "FX002",
    bbox: [87, 40, 102, 82],
    sourceDetectionIds: ["F004"],
  };
  const other: HayaiRegion = {
    ...body,
    id: 2,
    regionId: "D002",
    bbox: [106, 45, 132, 120],
    sourceDetectionIds: ["T005"],
  };
  manifest.dialogueRegions.push(other);
  manifest.effectRegions.push(peer);
  const before = structuredClone({ page, manifest });
  const joined = run();
  expect(joined.dialogueRegions).toEqual([
    // Preserve the recognizer's padding on the three intact edges.
    { ...body, bbox: [22, 16, 73, 136] },
    other,
  ]);
  expect(joined.effectRegions).toEqual([{ ...peer, id: 1 }]);
  expect({ page, manifest }).toEqual(before);
});
it("keeps manual reviews, crops, existing blocks, and non-Japanese engines on their own paths", async () => {
  const { page, manifest } = sample();
  const options = {
    outputDir: basePipelineOptions([], []).runPaths.runDir,
    ocrPipeline: "hayai",
    sourceLanguage: "ja",
    imageWidth: 140,
    imageHeight: 174,
  } as TranslationOptions;
  const detect = async () => page;
  for (const other of [
    { sourceLanguage: "zh" },
    { ocrPipeline: "hunyuan" as const },
    { regionCropMode: true },
    { soundEffectTranslationMode: true },
  ]) {
    expect(
      (
        await prepareHayaiRegions(
          { ...options, ...other } as TranslationOptions,
          detect,
          true,
        )
      ).manifest,
    ).toEqual(manifest);
  }
  expect((await prepareHayaiRegions(options, detect)).manifest).toEqual(
    manifest,
  );
  for (const lang of ["ja", "auto"]) {
    const reviewed = await prepareHayaiRegions(
      { ...options, sourceLanguage: lang } as TranslationOptions,
      detect,
      true,
    );
    expect(reviewed.manifest.dialogueRegions[0].bbox).toEqual([
      22, 16, 73, 136,
    ]);
    expect(reviewed.manifest.effectRegions).toEqual([]);
  }
});
it("requires independent, neighbouring ink that extends beyond the clipped box", () => {
  const { page, t, s, run, manifest } = sample();
  s.mask.logits.fill(0);
  expect(run()).toBe(manifest);
  s.mark(27, 84, 17, 4);
  expect(run()).toBe(manifest);
  s.mark(27, 89, 17, 25);
  expect(run()).not.toBe(manifest);
  t.mark(27, 84, 3, 3);
  expect(run()).toBe(manifest);
  t.mask.logits.fill(0);
  expect(run()).toBe(manifest);
  t.mask.width++;
  expect(run()).toBe(manifest);
  t.mask.width--;
  t.mask.height++;
  expect(run()).toBe(manifest);
  page.detections[1].mask = undefined;
  expect(run()).toBe(manifest);
});
type Example = ReturnType<typeof sample>;
const invalid: Array<[string, (example: Example) => void]> = [
  [
    "strong effect",
    ({ fx }) => {
      fx.detectorConfidence = 0.91;
    },
  ],
  [
    "strong dialogue",
    ({ body }) => {
      body.detectorConfidence = 0.9;
    },
  ],
  [
    "a segmented line",
    ({ body }) => {
      body.recognitionBboxes = [body.bbox];
    },
  ],
  [
    "several effect detections",
    ({ fx }) => {
      fx.sourceDetectionIds.push("F009");
    },
  ],
  [
    "a decoration",
    ({ page }) => {
      page.detections[0].reviewAsDrawing = true;
    },
  ],
  [
    "a strip",
    ({ t }) => {
      t.mask.strip = { y: 0, height: 174, first: 0, rows: 174 };
    },
  ],
  [
    "a peer in the recovered space",
    ({ manifest, body }) => {
      manifest.dialogueRegions.push({
        ...body,
        id: 2,
        bbox: [27, 102, 43, 113],
      });
    },
  ],
  [
    "a missing detector mask",
    ({ page }) => {
      page.detections[0].mask = undefined;
    },
  ],
  [
    "an unrelated effect",
    ({ page }) => {
      page.detections[1].box = [68, 81, 92, 136];
    },
  ],
  [
    "a full reading",
    ({ body }) => {
      body.bbox = [24, 17, 72, 136];
    },
  ],
  [
    "a thin annotation",
    ({ fx }) => {
      fx.bbox = [25, 76, 29, 132];
    },
  ],
  [
    "a horizontal effect",
    ({ fx }) => {
      fx.bbox = [25, 80, 63, 90];
    },
  ],
  [
    "independent text",
    ({ fx }) => {
      fx.bbox = [24, 99, 46, 136];
    },
  ],
  [
    "a marginal overlap",
    ({ fx }) => {
      fx.bbox = [12, 74, 36, 136];
    },
  ],
  [
    "a mismatched source",
    ({ fx }) => {
      fx.sourceDetectionIds = ["T002"];
    },
  ],
  [
    "a missing original",
    ({ body }) => {
      body.sourceDetectionIds = ["T099"];
    },
  ],
  [
    "a clipped page edge",
    ({ page }) => {
      page.imageHeight = 135;
    },
  ],
  [
    "a page-long strip",
    ({ page }) => {
      page.detections[0].box = [24, 17, 72, 555];
    },
  ],
  [
    "an empty review",
    ({ manifest }) => {
      manifest.effectRegions = [];
    },
  ],
];
it.each(invalid)("protects %s", (_name, change) => {
  const input = sample();
  change(input);
  expect(input.run()).toBe(input.manifest);
});
function leadingSample(slopes: number[], baseline = 44) {
  const { page, manifest } = sample();
  const bitmap = Buffer.alloc(page.imageWidth * page.imageHeight * 4, 255);
  const draw = (x: number, y: number) => {
    const k = 4 * ((17 + y) * page.imageWidth + 24 + x);
    bitmap.fill(0, k, k + 3);
  };
  for (const [n, rise] of slopes.entries()) {
    for (let i = -5; i <= 5; i++)
      for (let t = -1; t <= 1; t++)
        draw(23 + i, 6 + n * 9 + t + Math.round(i * rise));
  }
  for (let i = 0; i < 12; i++) draw(21 + i, baseline);
  const review = () => reviewBalloonMarks(page, bitmap);
  return { page, manifest, review, draw };
}
it("keeps a separate fan of emphasis strokes above a continued reading without trimming the original detector result", () => {
  const { page, manifest, review, draw } = leadingSample([0.4, 0, -0.4]);
  const marked = review();
  expect(marked.detections[0].firstGlyph).toBe(57);
  expect(page.detections[0].firstGlyph).toBeUndefined();
  expect(
    completeDialogueColumns(marked, manifest).dialogueRegions[0].bbox,
  ).toEqual([22, 57, 73, 136]);
  marked.detections[0].firstGlyph = 113;
  expect(
    completeDialogueColumns(marked, manifest).dialogueRegions[0].bbox[1],
  ).toBe(16);
  draw(12, 6);
  expect(review()).toBe(page);
});
it("keeps parallel strokes, attached marks and detached dashes without a following word", () => {
  for (const c of [
    leadingSample([0.1, 0, 0.1]),
    leadingSample([0.4, 0, -0.4], 37),
    leadingSample([0.4, 0, -0.4], 57),
    leadingSample([0.4, 0, -0.4], 72),
    leadingSample([]),
  ]) {
    expect(c.review()).toBe(c.page);
  }
  const q = leadingSample([0.4, 0, -0.4]);
  q.page.detections[0].box = [0, 17, 48, 136];
  expect(q.review()).toBe(q.page);
});

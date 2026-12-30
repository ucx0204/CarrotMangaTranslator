import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { TranslationOptions } from "../src/main/appSettings";
import type {
  ComicDetectionBox as Box,
  ComicPageDetection as Detection,
} from "../src/main/bubbleLayout/contracts";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";
import { prepareHayaiRegions } from "../src/main/textDetection/hayaiRegionPrepass";
import { panelReadingOrder } from "../src/main/textDetection/panelReadingOrder";
import { detectedBlockOrder } from "../src/main/pipeline/detectedBlockOrder";
import {
  basePipelineOptions,
  cleanupPipelineTempDirs,
} from "./helpers/wholePagePipelineHarness";

afterEach(cleanupPipelineTempDirs);
const left: Box = [0, 0, 490, 700];
const right: Box = [510, 0, 1000, 700];
const lower: Box = [0, 730, 1000, 1400];
const first: Box = [60, 50, 140, 220];
const second: Box = [740, 120, 830, 330];
const third: Box = [600, 430, 680, 620];

function panel(box: Box, score = 0.96): Detection {
  return { label: "panel", labelId: 3, score, box };
}

function balloon(box: Box): Detection {
  return { ...panel(box), label: "bubble", labelId: 2 };
}

function manifest(boxes: Box[]) {
  const result = buildHayaiRegionManifest({
    imageWidth: 1000,
    imageHeight: 1400,
    detections: [],
  });
  result.dialogueRegions = boxes.map((bbox, i) => ({
    id: i + 1,
    regionId: `D00${i + 1}`,
    bbox,
    detectorConfidence: 0.95,
    kind: "dialogue",
    sourceDetectionIds: [`T${i + 5}`],
  }));
  return result;
}

function raster(detection: Detection) {
  const width = 100,
    height = 140;
  const logits = new Float32Array(width * height);
  const [x, y, r, b] = detection.box.map((n) => n / 10);
  for (let i = y; i < b; i++) logits.fill(1, i * width + x, i * width + r);
  return { ...detection, mask: { width, height, logits } };
}

function layout() {
  const detections: Detection[] = [
    panel(left),
    panel(right),
    panel(lower),
    ...[first, second, third].map((box): Detection => ({
      ...panel(box),
      label: "text",
      labelId: 0,
    })),
    { ...panel([200, 820, 340, 900]), label: "onomatopoeia", labelId: 1 },
  ];
  return {
    imageWidth: 1000,
    imageHeight: 1400,
    detections: detections.map(raster),
  };
}

describe("panel reading order", () => {
  it.each(["hayai", "hunyuan"] as const)(
    "keeps the actual %s manifest, recognition batches and FX unchanged",
    async (ocrPipeline) => {
      const raw = layout();
      const original = buildHayaiRegionManifest(raw);
      const options = {
        outputDir: basePipelineOptions([], []).runPaths.runDir,
        ocrPipeline,
      } as TranslationOptions;
      expect(original.dialogueRegions).toHaveLength(3);
      expect(original.effectRegions).toHaveLength(1);
      for (const sourceLanguage of [
        "ja",
        "ja-JP",
        "auto",
        "en",
        "zh-Hant",
        "ko",
        undefined,
      ]) {
        const result = await prepareHayaiRegions(
          { ...options, sourceLanguage },
          async () => raw,
        );
        expect(result.manifest).toEqual(original);
        expect(JSON.parse(await readFile(result.manifestPath, "utf8"))).toEqual(
          original,
        );
        expect(result.panelOrder).toEqual(
          sourceLanguage?.startsWith("ja") ? [2, 3, 1] : undefined,
        );
      }
      const region = await prepareHayaiRegions(
        { ...options, sourceLanguage: "ja", regionCropMode: true },
        async () => raw,
      );
      expect(region.panelOrder).toBeUndefined();
    },
  );

  it("finishes the right panel before the left and keeps all lower rows separate", () => {
    const regions = manifest([first, second, third, [670, 820, 760, 1100]]);
    const original = structuredClone(regions);
    const panels = [panel(left), panel(right), panel(lower)];
    for (const input of [panels, [...panels].reverse()]) {
      expect(panelReadingOrder(regions, input)).toEqual([2, 3, 1, 4]);
    }
    expect(regions).toEqual(original);
  });

  it("permits an inset beside a full bleed panel only at the edge", () => {
    const regions = manifest([first, second]);
    const order = (top: number) =>
      panelReadingOrder(regions, [panel(left), panel([510, top, 1000, 700])]);
    expect(order(72)).toEqual([2, 1]);
    expect(order(120)).toBeUndefined();
  });

  it("reads a vertical stack facing a single panel without mixing its rows", () => {
    const regions = manifest([first, second, third]);
    expect(
      panelReadingOrder(regions, [
        panel(left),
        panel([510, 0, 1000, 350]),
        panel([510, 380, 1000, 700]),
      ]),
    ).toEqual([2, 3, 1]);
    expect(
      panelReadingOrder(regions, [panel(left), panel([510, 0, 1000, 350])]),
    ).toBeUndefined();
  });

  it("leaves uncertain ownership, overprints and crossing bubbles in place", () => {
    const regions = manifest([first, second]);
    const panels = [panel(left), panel(right)];
    for (const input of [
      [],
      [panel(left), panel(right, 0.79)],
      [...panels, panel(left)],
      [panel(left), panel([390, 50, 1000, 880])],
      [...panels, balloon([0, 0, 870, 350])],
      [...panels, balloon([0, 0, 110, 220])],
    ])
      expect(panelReadingOrder(regions, input)).toBeUndefined();
    regions.dialogueRegions[0].recognitionBboxes = [first, second];
    expect(panelReadingOrder(regions, panels)).toBeUndefined();
    const edge = manifest([first, [440, 100, 580, 330], third]);
    expect(panelReadingOrder(edge, panels)).toBeUndefined();
  });

  it("orders only separate, strongly aligned balloons within one panel", () => {
    const regions = manifest([first, [750, 80, 850, 260]]);
    const a = balloon([40, 30, 160, 250]);
    const b = balloon([710, 40, 890, 280]);
    const group = [panel([0, 0, 1000, 700]), a, b];
    expect(panelReadingOrder(regions, group)).toEqual([2, 1]);
    expect(panelReadingOrder(regions, group.slice(0, 2))).toBeUndefined();
    expect(
      panelReadingOrder(regions, [group[0], balloon([20, 0, 950, 350])]),
    ).toBeUndefined();
    const shared = manifest([first, [750, 80, 850, 260], [40, 180, 100, 225]]);
    expect(panelReadingOrder(shared, group)).toBeUndefined();
    expect(
      panelReadingOrder(manifest([first, third]), [...group, balloon(third)]),
    ).toBeUndefined();
  });

  it("abstains on two-column four-panel strips, wide spreads and long pages", () => {
    const grid = [0, 510].flatMap((x) =>
      [0, 350, 700, 1050].map((y) => panel([x, y, x + 490, y + 320])),
    );
    const regions = manifest([first, [730, 80, 850, 220]]);
    expect(panelReadingOrder(regions, grid)).toBeUndefined();
    for (const height of [700, 6200])
      expect(
        panelReadingOrder({ ...regions, height }, [panel(left), panel(right)]),
      ).toBeUndefined();
  });

  it("transfers only detector-approved swaps to the ordinary page's existing visual rows", () => {
    const blocks = [
      { id: "left", bbox: { x: 50, y: 20, w: 90, h: 170 } },
      { id: "right", bbox: { x: 700, y: 45, w: 90, h: 155 } },
      { id: "caption", bbox: { x: 50, y: 500, w: 110, h: 60 } },
      { id: "dialogue", bbox: { x: 660, y: 640, w: 80, h: 160 } },
    ];
    const page = { blocks: [] };
    const items = [1, 2, 3, 4].map((id) => ({ id }));
    const order = [1, 2, 4, 3];
    expect(detectedBlockOrder(page, items, blocks, order, "rows")).toEqual([
      "right",
      "left",
      "dialogue",
      "caption",
    ]);
    expect(detectedBlockOrder(page, items, blocks, order, "detector")).toEqual([
      "left",
      "right",
      "dialogue",
      "caption",
    ]);
    expect(
      detectedBlockOrder(page, items, blocks, [2, 1, 3, 4], "rows"),
    ).toBeUndefined();
    expect(
      detectedBlockOrder(page, items, blocks, [1, 2, 4, 4], "rows"),
    ).toBeUndefined();
    expect(
      detectedBlockOrder(page, items, blocks, [1, 2, 4, 5], "rows"),
    ).toBeUndefined();
    expect(
      detectedBlockOrder(page, items.slice(1), blocks.slice(1), order, "rows"),
    ).toEqual(["right", "dialogue", "caption"]);
    expect(blocks.map((b) => b.id)).toEqual([
      "left",
      "right",
      "caption",
      "dialogue",
    ]);
  });
});

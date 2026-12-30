import { strict as assert } from "node:assert";
import { afterEach, expect, it } from "vitest";
import type { RimReading } from "../src/shared/pageWorkflowBlockMetadata";
import { detectKoharuPageLayout } from "../src/main/bubbleLayout/detector";
import { opaquePage } from "../src/main/bubbleLayout/preprocess";
import { matchBalloonRim } from "../src/main/bubbleLayout/balloonRim";
import { measureRimReading } from "../src/main/inpainting/workflowSideInk";
import { finishWorkflowSides } from "../src/main/inpainting/workflowDialogueSidePaper";
import {
  resolveDialogueSides,
  workflowDialogueProof,
} from "../src/main/pageWorkflow/workflowSideReadings";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import { cleanupPipelineTempDirs } from "./helpers/wholePagePipelineHarness";
import { reopen, sideFixture } from "./workflowSide.fixture";

afterEach(cleanupPipelineTempDirs);
const rim: RimReading = {
  query: 12,
  box: [277, 207, 315, 275],
  confidence: 0.33,
};
const text = makeFilledDetection("text", 0, [202, 221, 272, 374]);
const bubble = makeFilledDetection("bubble", 2, [180, 160, 306, 420]);
const width = 1000,
  height = 1000;
const at = (x: number, y: number) => y * width + x;

function paintedRim(paper = 255) {
  const buf = Buffer.alloc(width * height * 4, 255);
  for (let y = 180; y < 300; y++)
    for (let x = 258; x < 325; x++) {
      const ink =
        x >= 286 &&
        x <= 305 &&
        ((y >= 206 && y <= 228) || (y >= 246 && y <= 268));
      const line = x === 279 || x === 280;
      const shade = ink || line ? 0 : paper;
      buf.fill(shade, 4 * at(x, y), 4 * at(x, y) + 3);
    }
  return buf;
}

it("requires one upright source and the same high-confidence balloon away from neighboring ink", () => {
  const pick = (rows: (typeof text)[]) =>
    matchBalloonRim(rows, rim.box, { width, height });
  expect(pick([text, bubble])).toEqual(text.box);
  const competitor = makeFilledDetection(
    "onomatopoeia",
    1,
    [306, 230, 325, 270],
  );
  for (const list of [
    [text],
    [bubble],
    [text, text, bubble],
    [text, bubble, bubble],
    [text, bubble, competitor],
    [text, { ...bubble, score: 0.45 }],
    [text, { ...bubble, mask: undefined }],
    [{ ...text, score: 0.45 }, bubble],
    [text, makeFilledDetection("bubble", 2, [180, 160, 441, 420])],
    [makeFilledDetection("text", 0, [202, 221, 272, 262]), bubble],
  ])
    expect(pick(list)).toBeUndefined();
  for (const bad of [Number.NaN, 0, -12, 620])
    expect(
      matchBalloonRim([text, bubble], [bad, 207, 315, 275], { width, height }),
    ).toBeUndefined();
});

it("does not admit transparency, color, tinted paper, single marks or out-of-page crops", () => {
  const read = (data: Buffer, candidate = rim) =>
    measureRimReading(data, width, height, candidate);
  const ink = paintedRim();
  expect(read(ink)?.paper).toBe(255);
  expect(read(ink.subarray(2))).toBeUndefined();
  expect(read(paintedRim(220))).toBeUndefined();
  expect(read(paintedRim(240))).toBeUndefined();
  expect(read(ink, { ...rim, box: [4, 3, 45, 67] })).toBeUndefined();
  for (const channel of [2, 3]) {
    const change = Buffer.from(ink);
    change[at(288, 236) * 4 + channel]--;
    expect(read(change)).toBeUndefined();
  }
  ink.fill(255, 4 * at(0, 240));
  expect(read(ink)).toBeUndefined();
});

it.each(["native", "wasm-worker"] as const)(
  "keeps proposed readings private on %s and checks the pixels without changing cached results",
  async (backend) => {
    const options = { imagePath: "source.png", modelPath: "layout.onnx" };
    const invalid: RimReading = {
      ...rim,
      query: 23,
      box: [707, 410, 744, 480],
    };
    const hits = {
      imageWidth: width,
      imageHeight: height,
      detections: [text, bubble],
      letteringHints: [text.box],
      rimReadings: [rim, invalid],
    };
    const bitmap = paintedRim();
    let reads = 0;
    const image: Partial<Electron.NativeImage> = {
      getSize: () => ({ width, height }),
      toBitmap: () => {
        reads++;
        return bitmap;
      },
    };
    const deps = {
      loadImage: async () => image as Electron.NativeImage,
      resolveBackend: () => backend,
      prepareImage: (page: Electron.NativeImage) => ({
        imageWidth: width,
        imageHeight: height,
        rgbChw: new Float32Array(3),
        isOpaque: opaquePage(page.toBitmap(), width, height),
      }),
      runNativeInference: async () => hits,
      runWasmInference: async () => hits,
    };
    const normal = {
      imageWidth: width,
      imageHeight: height,
      detections: hits.detections,
    };
    expect(await detectKoharuPageLayout(options, deps)).toEqual(normal);
    expect(reads).toBe(1);
    const review = { ...options, reviewLettering: true };
    expect(await detectKoharuPageLayout(review, deps)).toEqual({
      ...normal,
      letteringHints: hits.letteringHints,
      rimReadings: [rim],
    });
    expect(hits.rimReadings).toEqual([rim, invalid]);
    bitmap[bitmap.length - 1] = 254;
    reads = 0;
    expect(await detectKoharuPageLayout(review, deps)).toEqual(normal);
    expect(reads).toBe(1);
    bitmap.fill(255);
    expect(await detectKoharuPageLayout(review, deps)).toEqual({
      ...normal,
      letteringHints: hits.letteringHints,
    });
  },
);

async function automaticRim() {
  const ctx = await sideFixture([rim]);
  ctx.regions.effectRegions = [];
  const page = reopen(await ctx.detect());
  expect(page.soundEffectReview?.regions).toEqual([]);
  const accepted = await ctx.read(page);
  expect(ctx.requests[0].dialogueRegions).toHaveLength(3);
  expect(ctx.requests[0].effectRegions).toHaveLength(0);
  const typed = reopen(ctx.finish(reopen(accepted)));
  const ids = typed.blocks.map((b) => b.id);
  const proof = workflowDialogueProof(ctx.context, typed, ids);
  assert(proof.workflowDialogueSides?.length);
  const source = paintedRim();
  const edit: Parameters<typeof finishWorkflowSides>[0] = {
    page: typed,
    width,
    height,
    source,
    bitmap: Buffer.from(source),
    pageMask: new Uint8Array(width * height),
    erasedBlockIds: ids,
    options: {
      ...proof,
      blockIds: ids,
      preserveExistingInpainting: true,
      inpaintingEngine: {
        model: "ideogram-4.6-q4",
        runtimePath: "",
        backend: "fixture",
        runRootDir: "",
        inpaint: async () => {
          throw new Error("no second inference");
        },
        dispose: async () => {},
      },
      typographySegmentation: {
        imageWidth: width,
        imageHeight: height,
        detections: [text, bubble],
      },
    },
  };
  return { edit, ids, proof };
}

it("erases an agreed reading without publishing a fake SFX target, keeps the neighboring rule and marks every change", async () => {
  const { edit, proof, ids } = await automaticRim();
  const ready = finishWorkflowSides(edit);
  expect(ready).toEqual(proof.workflowDialogueSides);
  expect(edit.page.blocks).toHaveLength(1);
  expect(edit.page.blocks[0].sourceText).toBe("では明日は帰ります");
  expect(edit.bitmap[4 * at(290, 208)]).toBe(255);
  expect(edit.bitmap[4 * at(279, 208)]).toBe(0);
  expect(edit.pageMask[at(290, 208)]).toBe(1);
  expect(edit.pageMask[at(279, 208)]).toBe(0);
  expect(
    resolveDialogueSides(
      edit.page,
      proof.workflowDialogueSides,
      ready,
      new Set(ids),
    ),
  ).toBe(edit.page);
});

it("refuses a changed or missing balloon and a different text box at erasure", async () => {
  const { edit } = await automaticRim();
  const sg = edit.options.typographySegmentation;
  assert(sg);
  for (const detections of [
    [text],
    [text, bubble, bubble],
    [makeFilledDetection("text", 0, [218, 201, 270, 435]), bubble],
  ]) {
    sg.detections = detections;
    expect(finishWorkflowSides(edit)).toBeUndefined();
    expect(edit.bitmap.equals(edit.source)).toBe(true);
  }
});

it("admits conversational replies on a rim only after both crops agree and excludes sound words", async () => {
  const ctx = await sideFixture([rim]);
  ctx.regions.effectRegions = [];
  const page = await ctx.detect();
  for (const [first, second, start] of [
    ["うん", "うん", "うん"],
    ["ええ", "ええ", "ええ"],
    ["うん", "うう", ""],
    ["ドン", "ドン", ""],
  ]) {
    const read = await ctx.read(reopen(page), [
      { id: 1, ocrText: "まだ戻っていません" },
      { id: 2, ocrText: first },
      { id: 3, ocrText: second },
    ]);
    expect(read.blocks[0].sourceText).toBe(start + "まだ戻っていません");
    expect(read.blocks[0].workflowOrigin?.sideReading?.rim).toEqual(
      start ? rim : undefined,
    );
  }
  ctx.regions.effectRegions = [
    {
      id: 1,
      regionId: "FX001",
      kind: "effect",
      bbox: rim.box,
      sourceDetectionIds: ["H"],
      detectorConfidence: 0.85,
    },
  ];
  const conflict = await ctx.detect();
  expect(conflict.blocks[0].workflowOrigin?.sideReading).toBeUndefined();
});

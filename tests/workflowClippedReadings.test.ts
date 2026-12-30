import { afterEach, expect, it } from "vitest";
import type { ClippedReading } from "../src/main/bubbleLayout/contracts";
import {
  appendClippedCrops,
  confirmClippedCrops,
  verifiedCaptionOutlines,
  type ConfirmedClippedReading,
} from "../src/main/pageWorkflow/workflowClippedReadings";
import { workflowDrawingHints } from "../src/main/pageWorkflow/pageWorkflowOcr";
import { MAX_BLOCKS_PER_PAGE } from "../src/shared/pageLimits";
import { sideFixture } from "./workflowSide.fixture";
import { cleanupPipelineTempDirs } from "./helpers/wholePagePipelineHarness";

afterEach(cleanupPipelineTempDirs);
const clip: ClippedReading = {
  detected: [202, 221, 272, 374],
  outline: [199, 175, 273, 370],
};
const answer = [
  { id: 1, ocrText: "かん..." },
  { id: 2, ocrText: "しゅん..." },
];
async function fixture() {
  const f = await sideFixture();
  f.regions.effectRegions = [];
  f.regions.dialogueRegions[0].detectorConfidence = 0.36;
  const page = await f.detect();
  return { ...f, page };
}

it("reads the missing head in the same OCR batch and changes no block or persisted geometry", async () => {
  const { page, requests, read, regions } = await fixture();
  const original = structuredClone(page);
  const result = await read(page, answer, undefined, [clip]);
  expect(result.blocks).toHaveLength(1);
  expect(result.blocks[0].sourceText).toBe("しゅん...");
  expect(result.blocks[0].workflowOrigin).toEqual(
    page.blocks[0].workflowOrigin,
  );
  expect(result.blocks[0].bbox).toEqual(page.blocks[0].bbox);
  expect(result).not.toHaveProperty("clippedReadings");
  expect(page).toEqual(original);
  expect(requests).toHaveLength(1);
  expect(requests[0].dialogueRegions.map((r) => r.bbox)).toEqual([
    regions.dialogueRegions[0].bbox,
    clip.outline,
  ]);
  expect(requests[0].dialogueRegions[1].id).toBe(2);
  expect(regions.dialogueRegions).toHaveLength(1);
});

it("retains only confirmed contours and ties them to the unedited original block", async () => {
  const { page, read } = await fixture();
  const accepted: ConfirmedClippedReading[] = [];
  await read(page, answer.slice(0, 1), undefined, [clip], accepted);
  expect(accepted).toHaveLength(0);
  expect(verifiedCaptionOutlines(page, accepted)).toBeUndefined();
  const output = await read(page, answer, undefined, [clip], accepted);
  const [block] = output.blocks;
  expect(accepted).toHaveLength(1);
  expect(verifiedCaptionOutlines(output, accepted)?.get(block.id)).toEqual({
    x: 199,
    y: 175,
    w: 74,
    h: 195,
  });
  for (const other of [
    { ...output, blocks: [] },
    { ...output, imagePath: "changed.jpg" },
    { ...output, blocks: [{ ...block, sourceText: "別の音..." }] },
    {
      ...output,
      blocks: [{ ...block, bbox: { ...block.bbox, y: block.bbox.y + 2 } }],
    },
  ])
    expect(verifiedCaptionOutlines(other, accepted)?.size).toBe(0);
});

it("keeps crop evidence local to the same page and matching source dimensions", async () => {
  const { page, regions, options, context } = await fixture();
  const blank = {
    ...page,
    blocks: [],
    pageWorkflow: undefined,
    soundEffectReview: undefined,
  };
  const bucket = new Map<string, ClippedReading[]>();
  const call = workflowDrawingHints(
    blank,
    context.plan,
    new Map(),
    async () => ({
      manifest: regions,
      manifestPath: "",
      clippedReadings: [clip],
    }),
    bucket,
  );
  await call(options);
  expect(bucket.get(page.id)).toEqual([clip]);
  bucket.clear();
  regions.width++;
  await call(options);
  expect(bucket.size).toBe(0);
});

it("does not enlarge a resumed, explicitly edited or foreign-language reading", async () => {
  const { page, regions, requests, options, read } = await fixture();
  for (const [id, sourceLanguage] of [
    ["resume", "auto"],
    ["first", "en"],
  ]) {
    options.sourceLanguage = sourceLanguage;
    const result = await read(page, answer, id, [clip]);
    expect(result.blocks[0].sourceText).toBe(answer[0].ocrText);
  }
  options.sourceLanguage = "auto";
  page.blocks[0].rotationDeg = 30;
  await read(page, answer, undefined, [clip]);
  expect(
    requests.every(
      (r) => r.dialogueRegions.length === regions.dialogueRegions.length,
    ),
  ).toBe(true);
});

it("rejects conflicting script, punctuation, length, prefix, tail or segmented OCR", () => {
  const sample = (a: string, b: string, seg = false) =>
    confirmClippedCrops(
      [
        { id: 1, ocrText: a },
        { id: 2, ocrText: b, recognitionSegments: seg ? [{}] : undefined },
      ],
      [{ owner: 1, extra: 2 }],
    );
  for (const [a, b] of [
    ["あん", "たあん"],
    ["あん…", "たあね…"],
    ["あん!", "たあん?"],
    ["あん...", "たん..."],
    ["あん...", "たああん..."],
    ["あん…", "ゃあん…"],
    ["あん…", "たあん1…"],
    ["あー", "ああー"],
    ["song", "songs"],
    ["あびん", "絵あびん"],
    ["あん…", "아안…"],
    ["nん...", "あんん..."],
  ]) {
    expect(sample(a, b)).toEqual([{ id: 1, ocrText: a }]);
  }
  expect(sample("あびん", "たあびん", true)[0].ocrText).toBe("あびん");
  expect(sample("あびん", "たあびん")[0].ocrText).toBe("たあびん");
  expect(sample("あん…", "たあん...")[0].ocrText).toBe("たあん...");
  expect(
    confirmClippedCrops(answer.slice(0, 1), [{ owner: 1, extra: 2 }]),
  ).toEqual(answer.slice(0, 1));
  expect(confirmClippedCrops(answer, [])).toBe(answer);
});

it("fails closed on ambiguous ownership, other effects, invalid coordinates and the page cap", async () => {
  const { page, regions } = await fixture();
  const append = (candidate: ClippedReading) =>
    appendClippedCrops(page, regions, [candidate]);
  for (const outline of [
    [-4, 12, 272, 374],
    [201, 221, 272, 374],
    [199, 173.2, 273, 370],
    [199, 175, 273, 1100],
    [199, 175, 1001, 374],
    [146, 165, 205, 365],
    [210, 120, 244, 130],
    [203, 12, 233, 225],
  ] satisfies ClippedReading["outline"][]) {
    expect(append({ ...clip, outline })).toEqual([]);
  }
  for (const detected of [
    [123, 243, 225, 441],
    [202, 240, 272, 330],
    [201, 228, 216, 378],
  ] satisfies ClippedReading["detected"][]) {
    expect(append({ ...clip, detected })).toEqual([]);
  }
  const r = regions.dialogueRegions[0];
  r.recognitionBboxes = [r.bbox];
  expect(append(clip)).toEqual([]);
  delete r.recognitionBboxes;
  if (!page.soundEffectReview) throw Error("review expected");
  page.soundEffectReview.regions.push({
    id: "fx",
    bbox: { x: 193, y: 183, w: 21, h: 37 },
    detectorConfidence: 0.62,
    sourceDetectionIds: [],
  });
  expect(append(clip)).toEqual([]);
  page.soundEffectReview.regions = [];
  expect(appendClippedCrops(page, regions, [clip, clip])).toEqual([
    { owner: 1, extra: 2 },
  ]);
  expect(append(clip)).toEqual([]);
  regions.dialogueRegions = Array.from(
    { length: MAX_BLOCKS_PER_PAGE },
    () => r,
  );
  expect(append(clip)).toEqual([]);
});

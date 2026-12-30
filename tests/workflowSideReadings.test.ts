import { strict as assert } from "node:assert";
import { afterEach, expect, it } from "vitest";
import { cleanupPipelineTempDirs } from "./helpers/wholePagePipelineHarness";
import { sideFixture, agreed, reopen } from "./workflowSide.fixture";
import {
  failWorkflowReceipt,
  workflowReceipt,
  workflowStageComplete,
} from "../src/main/application/pageWorkflowReceipts";
import {
  workflowDialogueProof,
  resolveDialogueSides,
} from "../src/main/pageWorkflow/workflowSideReadings";
import {
  japaneseDialoguePrefix,
  dialogueSides,
} from "../src/main/pageWorkflow/japaneseDialogueSide";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { resolvePendingSoundEffectReviewRegions } from "../src/shared/soundEffectReview";
import { PageExportDocumentDataSchema } from "../src/shared/pageExportContracts";

afterEach(cleanupPipelineTempDirs);

it("reads detached text twice in the primary call and persists one verified reading, never another block", async () => {
  const { detect, regions, read, finish, requests, context } =
    await sideFixture();
  const pristine = structuredClone(regions);
  const page = reopen(await detect());
  const [first] = page.blocks;
  const done = reopen(await read(page, [...agreed].reverse()));
  const typed = reopen(finish(done));
  expect(requests).toHaveLength(1);
  expect(requests[0].dialogueRegions.map((r) => [r.id, r.bbox])).toEqual([
    [1, [202, 221, 272, 374]],
    [2, [277, 199, 315, 275]],
    [3, [274, 196, 318, 278]],
  ]);
  expect(requests[0].effectRegions).toEqual([]);
  expect(regions).toEqual(pristine);
  expect(typed.blockOrder).toEqual(page.blockOrder);
  expect(typed.blocks).toHaveLength(1);
  expect(typed.blocks[0]).toMatchObject({
    id: first.id,
    bbox: first.bbox,
    sourceText: "では明日は帰ります",
    sourceDirection: "vertical",
    workflowOrigin: {
      geometryKey: workflowRegionKey(page, first),
      sideReading: { prefix: "では", regionId: "FX001" },
    },
  });
  const receipt = workflowReceipt(context, typed);
  for (const stage of ["detect", "ocr", "translate", "typography"] as const)
    expect(workflowStageComplete(receipt, typed, stage)).toBe(true);
  const pair = { blockId: first.id, regionId: "FX001" };
  const proof = workflowDialogueProof(context, typed, [first.id]);
  expect(proof).toEqual({
    workflowDialogueRunId: context.runId,
    workflowDialogueSides: [pair],
  });
  expect(
    workflowDialogueProof(
      { ...context, initialErasurePages: undefined },
      typed,
      [first.id],
    ),
  ).toEqual({ workflowDialogueSides: [pair] });
  expect(typed.soundEffectReview).toEqual(page.soundEffectReview);
  const applied = resolveDialogueSides(
    typed,
    proof.workflowDialogueSides,
    [pair],
    new Set([first.id]),
  );
  expect(
    resolvePendingSoundEffectReviewRegions(applied.soundEffectReview),
  ).toEqual([]);
  expect(applied.soundEffectReview?.regions).toEqual(
    page.soundEffectReview?.regions,
  );
  expect(applied.soundEffectReview?.resolvedRegions[0]).toMatchObject(pair);
  expect(
    resolvePendingSoundEffectReviewRegions(typed.soundEffectReview),
  ).toHaveLength(1);
  expect(resolveDialogueSides(typed, [pair], [], new Set([first.id]))).toBe(
    typed,
  );
  expect(resolveDialogueSides(typed, [pair], [pair], new Set())).toBe(typed);
  expect(
    resolveDialogueSides(
      typed,
      [pair],
      [{ ...pair, blockId: "other" }],
      new Set([first.id]),
    ),
  ).toBe(typed);
  const { id, name, width, height, blocks } = applied;
  const parsed = PageExportDocumentDataSchema.parse({
    page: { id, name, width, height, blocks },
    fontLibrary: {
      customFonts: [],
      preferences: {
        orderedIds: [],
        favoriteIds: [],
        hiddenIds: [],
        defaultFontId: "demo",
      },
    },
    imageSrc: "mgt-image://demo",
    sourceSize: { width, height },
    outputSize: { width, height },
    resolutionMode: "original",
  });
  expect(parsed.page.blocks[0].workflowOrigin).toEqual(
    typed.blocks[0].workflowOrigin,
  );
});

it("recovers a failed OCR read only in the same run", async () => {
  const { context, detect, read, requests } = await sideFixture();
  const p = await detect();
  const interrupted = reopen(
    failWorkflowReceipt(
      workflowReceipt(context, p),
      p,
      p,
      "ocr",
      "interrupted",
    ),
  );
  expect((await read(interrupted)).blocks[0].sourceText).toBe(
    "では明日は帰ります",
  );
  expect((await read(interrupted, agreed, "other")).blocks[0].sourceText).toBe(
    "明日は帰ります",
  );
  expect(requests.map((r) => r.dialogueRegions.length)).toEqual([3, 1]);
});

it("only nominates a fresh unedited Japanese Hayai page in a full workflow", async () => {
  const { context, detect, options, regions, requests, read } =
    await sideFixture();
  const p = await detect();
  const old = await detect(false);
  const [b] = p.blocks;
  const fx = p.soundEffectReview;
  assert(fx);
  const manual = {
    ...fx,
    manualRegions: [
      {
        id: "manual",
        bbox: fx.regions[0].bbox,
        detectorConfidence: 1 as const,
        createdAt: p.createdAt,
      },
    ],
  };
  const override = {
    ...fx,
    regionOverrides: [
      { regionId: "FX001", bbox: fx.regions[0].bbox, updatedAt: p.updatedAt },
    ],
  };
  for (const input of [
    old,
    { ...p, pageWorkflow: undefined },
    { ...p, soundEffectReview: manual },
    { ...p, soundEffectReview: override },
    { ...p, inpaintedImagePath: "edited" },
    { ...p, blocks: [{ ...b, bold: !b.bold }] },
    { ...p, blocks: [{ ...b, bbox: { ...b.bbox, x: b.bbox.x + 1 } }] },
    {
      ...p,
      soundEffectReview: {
        ...fx,
        regions: [
          { ...fx.regions[0], bbox: { ...fx.regions[0].bbox, x: 278 } },
        ],
      },
    },
  ])
    expect((await read(input)).blocks[0].sourceText).toBe("明日は帰ります");
  options.sourceLanguage = "en";
  await read(p);
  options.sourceLanguage = "ja";
  options.ocrPipeline = "hunyuan";
  await read(p);
  options.ocrPipeline = "hayai";
  assert(context.settings.inpainting);
  context.settings.inpainting.model = "lama-manga";
  await read(p);
  await read(await detect());
  context.settings.inpainting.model = "qwen-image-2.1";
  regions.effectRegions.push({
    ...regions.effectRegions[0],
    id: 2,
    regionId: "FX002",
  });
  await read(await detect());
  expect(requests.every((r) => r.dialogueRegions.length === 1)).toBe(true);
  regions.effectRegions.pop();
  const qwen = await detect();
  expect((await read(qwen)).blocks[0].sourceText).toBe("では明日は帰ります");
});

it("never consumes conflicting or incomplete evidence and keeps SFX pending", async () => {
  const { detect, read } = await sideFixture();
  const p = await detect();
  const [main, a, b] = agreed;
  for (const hints of [
    [main, a],
    [main, b],
    [main, a, b, a],
    [main, a, { ...b, ocrText: "では…" }],
    [main, { ...a, ocrText: "バン" }, { ...b, ocrText: "バン" }],
    [
      main,
      {
        ...a,
        recognitionSegments: [{ x1: 1, y1: 0, x2: 4, y2: 5, ocrText: "では" }],
      },
      b,
    ],
    [{ ...main, ocrText: "まずは帰りますでは" }, a, b],
    [{ ...main, ocrText: "English" }, a, b],
  ]) {
    const result = await read(p, hints);
    expect(result.blocks[0].sourceText).toBe(hints[0].ocrText);
    expect(result.blocks[0].workflowOrigin?.sideReading).toBeUndefined();
    expect(
      resolvePendingSoundEffectReviewRegions(result.soundEffectReview),
    ).toHaveLength(1);
  }
  await expect(read(p, [a, b])).rejects.toThrow(/OCR/);
});

it("rejects stale or edited receipts before the prepass, even on a matching run", async () => {
  const { detect, read, finish, context } = await sideFixture();
  const p = finish(await read(await detect()));
  const [b] = p.blocks;
  const ids = [b.id],
    review = p.soundEffectReview;
  assert(review);
  for (const changed of [
    { ...p, blocks: [{ ...b, sourceText: "では他の文" }] },
    { ...p, blocks: [{ ...b, translatedText: "직접 교정" }] },
    { ...p, blocks: [{ ...b, inpaintExcluded: true }] },
    { ...p, blocks: [{ ...b, fontSizeIntent: "manual" as const }] },
    { ...p, blocks: [{ ...b, rotationDeg: 12 }] },
    { ...p, blocks: [{ ...b, bbox: { ...b.bbox, y: b.bbox.y + 1 } }] },
    { ...p, soundEffectReview: { ...review, dismissedRegionIds: ["FX001"] } },
  ])
    expect(
      workflowDialogueProof(context, changed, ids).workflowDialogueSides,
    ).toBeUndefined();
  expect(workflowDialogueProof(context, p, [])).toEqual({});
  expect(workflowDialogueProof({ ...context, runId: "other" }, p, ids)).toEqual(
    {},
  );
  expect(
    workflowDialogueProof(
      { ...context, plan: { ...context.plan, overwrite: ["erase"] } },
      p,
      ids,
    ),
  ).toEqual({});
});

it("requires a grammatical connection, agrees across punctuation and rejects repeated syllables", () => {
  const check = (word: string, body: string) =>
    japaneseDialoguePrefix(word, word, body);
  expect(check("じゃ", "映画は来週だね")).toBe("じゃ");
  expect(check("じゃあ、", "会議に出かけよう")).toBe("じゃあ、");
  expect(
    japaneseDialoguePrefix("じゃ", "ちゃ", "駅まで歩こう"),
  ).toBeUndefined();
  expect(check("何が", "起きた")).toBe("何が");
  expect(check("しかし…", "次の朝になった")).toBe("しかし…");
  expect(check("ねえ", "マリさん大丈夫？")).toBe("ねえ");
  for (const [word, body] of [
    ["ねえ", "明日は帰ります？"],
    ["何が", "がんばる気だ"],
    ["それでは", "れでは行こう"],
    ["では", "では帰ります"],
    ["しかし", "帰る"],
    ["じゃ", "帰る"],
    ["ジャ", "駅まで歩こう"],
    ["じゃ", "じゃ明日は休むね"],
    ["ホッ", "今から行きます"],
    ["ザッ", "雨が降った"],
    ["うん", "壁が動いた"],
    ["ああ", "壁が動いた"],
    ["ドン", "ご飯ですよ"],
    ["では", "내일 들어가요"],
    ["では", "どうするの"],
  ])
    expect(check(word, body)).toBeUndefined();
});
it("keeps an ambiguous or already read effect out of the dialogue prefix", async () => {
  const { detect } = await sideFixture();
  const page = await detect();
  const review = page.soundEffectReview;
  assert(review);
  const [effect] = review.regions;
  expect(dialogueSides(page)).toHaveLength(1);
  for (const regions of [
    [],
    [{ ...effect, recognizedText: "でも" }],
    [{ ...effect, detectorConfidence: 0.39 }],
    [{ ...effect, sourceDetectionIds: ["a", "b"] }],
    [{ ...effect, bbox: { ...effect.bbox, x: 0 } }],
  ]) {
    expect(
      dialogueSides({ ...page, soundEffectReview: { ...review, regions } }),
    ).toEqual([]);
  }
  const other = {
    ...page.blocks[0],
    id: "neighbour",
    bbox: { ...effect.bbox },
    sourceBbox: { ...effect.bbox },
  };
  expect(dialogueSides({ ...page, blocks: [...page.blocks, other] })).toEqual(
    [],
  );
});

it("confirms an angled utterance crossing the top corner on both crops", async () => {
  const { detect, read, requests, regions } = await sideFixture();
  const corner = regions.effectRegions[0];
  corner.bbox = [259, 168, 297, 245];
  const page = await detect();
  const hints = [
    { id: 1, ocrText: "その場所に気付かなかった" },
    { id: 2, ocrText: "うむ..." },
    { id: 3, ocrText: "うむ…" },
  ];
  const result = await read(page, hints);
  expect(requests).toHaveLength(1);
  expect(requests[0].dialogueRegions).toHaveLength(3);
  expect(result.blocks[0].sourceText).toBe("うむ...その場所に気付かなかった");
  expect(result.blocks[0].workflowOrigin?.sideReading?.regionId).toBe(
    corner.regionId,
  );
  expect(dialogueSides(result)[0].acrossCorner).toBe(true);
  const unchanged = await read(page, [
    ...hints.slice(0, 2),
    { id: 3, ocrText: "うみ..." },
  ]);
  expect(unchanged.blocks[0].sourceText).toBe(hints[0].ocrText);
  for (const w of [
    "あの",
    "うん",
    "ドン…",
    "ふむ！",
    "ぐっ…",
    "カッ",
    "…",
    "フン",
  ]) {
    expect(
      japaneseDialoguePrefix(w, w, hints[0].ocrText, false, true),
    ).toBeUndefined();
  }
  expect(
    japaneseDialoguePrefix("ふむ…", "ふむ…", hints[0].ocrText, false, true),
  ).toBe("ふむ…");
  expect(
    japaneseDialoguePrefix("ふむ…", "ふむ…", hints[0].ocrText, false, false),
  ).toBeUndefined();
});

import { strict as assert } from "node:assert";
import { basename } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { HayaiRegion } from "../src/main/textDetection/hayaiRegionManifest";
import { confirmSharedColumn } from "../src/main/pageWorkflow/japaneseDialogueOverlap";
import { cleanupPipelineTempDirs } from "./helpers/wholePagePipelineHarness";
import { sideFixture, reopen } from "./workflowSide.fixture";
import {
  workflowReceipt,
  workflowStageComplete,
} from "../src/main/application/pageWorkflowReceipts";

afterEach(cleanupPipelineTempDirs);

const original = [
  "そもそも最初に助けてきたのは向こうじゃないか",
  "ないかだったら向こうに文句を言われる筋合いなどない助け返してやれ!",
];
const column = ["ないか", "向こうじゃないか"];
const upper: HayaiRegion["bbox"] = [302, 82, 409, 259];
const lower: HayaiRegion["bbox"] = [175, 191, 327, 374];
const regions: HayaiRegion[] = [upper, lower].map((bbox, i) => ({
  id: i + 1,
  regionId: "D" + (i + 1),
  kind: "dialogue",
  bbox,
  detectorConfidence: 0.96,
  sourceDetectionIds: ["T" + i],
}));
const hints = (texts: string[]) =>
  texts.map((ocrText, i) => ({ id: i + 1, ocrText }));
const words = (page: { blocks: { sourceText: string }[] }) =>
  page.blocks.map((b) => b.sourceText);
async function fixture() {
  const f = await sideFixture();
  f.regions.dialogueRegions = structuredClone(regions);
  f.regions.effectRegions = [];
  const page = reopen(await f.detect());
  return { ...f, page };
}

it("uses only the shared ink and its vertical column to disambiguate fresh dialogue, never changing detection or the raw OCR file", async () => {
  const f = await fixture();
  const paths: string[] = [];
  const page = await f.read(f.page, (dir) => {
    paths.push(dir);
    return hints(
      basename(dir) === "shared-column" ? column : original,
    ).reverse();
  });
  expect(paths).toHaveLength(2);
  expect(paths[0]).not.toEqual(paths[1]);
  expect(f.requests[0].dialogueRegions.map((r) => r.bbox)).toEqual([
    upper,
    lower,
  ]);
  expect(f.requests[1].dialogueRegions.map((r) => r.bbox)).toEqual([
    [301, 191, 328, 259],
    [301, 82, 328, 374],
  ]);
  expect(words(page)).toEqual([original[0], original[1].slice(3)]);
  expect(page.blockOrder).toEqual(f.page.blockOrder);
  expect(page.blocks.map((b) => [b.bbox, b.id])).toEqual(
    f.page.blocks.map((b) => [b.bbox, b.id]),
  );
  const completed = reopen(f.finish(page));
  for (const stage of ["detect", "ocr", "translate", "typography"] as const)
    expect(
      workflowStageComplete(
        workflowReceipt(f.context, completed),
        completed,
        stage,
      ),
    ).toBe(true);
});

it("skips stale, cropped, manually edited, non-Japanese, specialized and non-Hayai inputs", async () => {
  const f = await fixture();
  const fx = f.page.soundEffectReview;
  assert(fx);
  const reserved = {
    id: "manual",
    bbox: f.page.blocks[0].bbox,
    detectorConfidence: 1 as const,
    createdAt: f.page.createdAt,
  };
  const old = {
    ...f.page,
    soundEffectReview: { ...fx, manualRegions: [reserved] },
  };
  const unchanged = async (page = f.page, id = f.context.runId) => {
    const count = f.requests.length;
    expect(words(await f.read(page, hints(original), id))).toEqual(original);
    expect(f.requests.length - count).toBe(1);
  };
  await unchanged(old);
  await unchanged(f.page, "other");
  for (const change of [
    { sourceLanguage: "en" },
    { ocrPipeline: "hunyuan" },
    { regionCropMode: true },
    { ocrInputKind: "known-block-crop" },
    { soundEffectTranslationMode: true },
  ]) {
    const copy = { ...f.options };
    Object.assign(f.options, change);
    await unchanged();
    Object.assign(f.options, copy);
  }
});

it("keeps both primary readings after a failed optional check but propagates a failed worker and cancellation", async () => {
  const f = await fixture();
  const read = (error: Error) =>
    f.read(f.page, (dir) => {
      if (basename(dir) === "shared-column") throw error;
      return hints(original);
    });
  expect(words(await read(new Error("bad crop")))).toEqual(original);
  const fatal = Object.assign(new Error("worker stopped"), {
    nonRetriable: true,
  });
  await expect(read(fatal)).rejects.toBe(fatal);
  const abort = Object.assign(new Error("cancelled"), { name: "AbortError" });
  await expect(read(abort)).rejects.toBe(abort);
});

async function check(a: string, b: string, corner: string, line: string) {
  const result = await confirmSharedColumn(regions, hints([a, b]), async () =>
    hints([corner, line]),
  );
  return result && [result.get(1), result.get(2)];
}

it("attributes an intersecting line to either speaker without supplying new characters from the probe", async () => {
  const a = "みんなの意見を聞いていましたが",
    b = "したか昨日とは少し違います";
  expect(await check(a, b, "したが", "聞いていましたが")).toEqual([
    a,
    "昨日とは少し違います",
  ]);
  expect(
    await check(
      "もう心配ない明日は",
      "明日はどうするつもりなの",
      "明日は",
      "明日はどうする",
    ),
  ).toEqual(["もう心配ない", "明日はどうするつもりなの"]);
  expect(
    await check(
      "今日はほんとに楽しかったの",
      "ったのねみんなでまた来よう",
      "ったの",
      "ほんとに楽しかったのね",
    ),
  ).toEqual(["今日はほんとに楽しかったのね", "みんなでまた来よう"]);
  expect(
    await check(
      "なんて素敵な日!こんな",
      "こんな所があるのね",
      "こんな",
      "素敵な日!こんな所が",
    ),
  ).toEqual(["なんて素敵な日!", "こんな所があるのね"]);
  expect(
    await check(
      "それにしてもレオンあんた",
      "あんなに踊れるとはね",
      "あんた",
      "レオンあんなに踊れる",
    ),
  ).toEqual(["それにしてもレオン", "あんなに踊れるとはね"]);
});
it("keeps separate dialogue, sound repetitions, single syllables, hand segments and ambiguous chains out of the extra read", async () => {
  const skipped = vi.fn(async () => hints(column));
  for (const [a, b] of [
    ["私はそう思う", "だって違うよ"],
    ["何度ももっと", "と話したのかな"],
    ["少し待ってああ", "ああわかってる"],
    ["もういいよハイ", "ハイハイハイ"],
    ["みんなでHello", "Helloでいいよ"],
    ["えっ", "えっと..."],
  ])
    expect(
      await confirmSharedColumn(regions, hints([a, b]), skipped),
    ).toBeUndefined();
  const base = hints(original),
    first = regions[0];
  await confirmSharedColumn(regions, base.slice(0, 1), skipped);
  await confirmSharedColumn(regions, [base[0], base[0]], skipped);
  await confirmSharedColumn(
    regions,
    [{ ...base[0], recognitionSegments: [{}] }, base[1]],
    skipped,
  );
  await confirmSharedColumn(
    [{ ...first, recognitionBboxes: [upper] }, regions[1]],
    base,
    skipped,
  );
  for (const [x, y, w, h] of [
    [327, 82, 107, 177],
    [323, 82, 107, 177],
    [302, 82, 200, 177],
    [302, 82, 107, 125],
    [302, 82, 107, 137],
    [302, 82, 107, 280],
  ]) {
    await confirmSharedColumn(
      [{ ...first, bbox: [x, y, x + w, y + h] }, regions[1]],
      base,
      skipped,
    );
  }
  await confirmSharedColumn(
    [...regions, { ...first, id: 3 }],
    hints([...original, original[0]]),
    skipped,
  );
  expect(skipped).not.toHaveBeenCalled();
});

it("declines incomplete, repeated and contradictory evidence, even if both speakers share several syllables", async () => {
  const bad = [
    [],
    [hints(column)[1], hints(column)[1]],
    [...hints(column), hints(column)[1]],
    [{ ...hints(column)[0], recognitionSegments: [{}] }, hints(column)[1]],
  ];
  for (const found of bad)
    expect(
      await confirmSharedColumn(regions, hints(original), async () => found),
    ).toBeUndefined();
  for (const [corner, line] of [
    ["", ""],
    ["...", column[1]],
    ["ないか", "ないか"],
    ["ないか", "違うじゃないか"],
    ["ないか", "じゃないかないか"],
    ["ないか", "見えなかった"],
    ["ないか", "じゃないか私も"],
    ["ないか", "じゃないかだったら"],
  ]) {
    expect(await check(original[0], original[1], corner, line)).toBeUndefined();
  }
  expect(
    await check(
      "見事に咲いたさくら",
      "さくら色の雲だよ",
      "さくら",
      "咲いたさくら色の雲",
    ),
  ).toBeUndefined();
  expect(
    await check(
      "もうすぐ帰るときは",
      "ときも時々ありますよ",
      "ときは",
      "帰るときはときも",
    ),
  ).toBeUndefined();
});
it("can repair a separate overlap while reading a detached side word in the same page", async () => {
  const f = await sideFixture();
  for (const [i, r] of regions.entries()) {
    const [x, y, x2, y2] = r.bbox;
    f.regions.dialogueRegions.push({
      ...r,
      id: i + 2,
      regionId: "real-" + i,
      bbox: [x + 390, y + 210, x2 + 390, y2 + 210],
    });
  }
  const primary = ["明日は帰ります", ...original, "では", "では"];
  const page = await f.detect();
  expect(page.blocks[0].workflowOrigin?.sideReading).toBeDefined();
  const result = await f.read(page, (dir) =>
    hints(basename(dir) === "shared-column" ? column : primary),
  );
  expect(f.requests.map((r) => r.dialogueRegions.length)).toEqual([5, 2]);
  expect(words(result)).toEqual([
    "では明日は帰ります",
    original[0],
    original[1].slice(3),
  ]);
  expect(result.blocks[0].workflowOrigin?.sideReading?.prefix).toBe("では");
});

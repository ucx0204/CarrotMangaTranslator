import { strict as assert } from "node:assert";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ComicPageDetectionResult } from "../src/main/bubbleLayout/contracts";
import { omittedDialogueColumn } from "../src/main/textDetection/omittedDialogueColumn";
import type { DialogueColumnPass } from "../src/main/pageWorkflow/workflowOmittedColumn";
import { workflowDrawingHints } from "../src/main/pageWorkflow/pageWorkflowOcr";
import { workflowDialogueProof } from "../src/main/pageWorkflow/workflowSideReadings";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { finishPatternChanges } from "../src/main/inpainting/patternPageChanges";
import type { PatternPageInpaintingOptions } from "../src/main/inpainting/inpaintingTypes";
import { sideFixture } from "./workflowSide.fixture";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import { cleanupPipelineTempDirs } from "./helpers/wholePagePipelineHarness";

afterEach(() => {
  vi.unstubAllEnvs();
  return cleanupPipelineTempDirs();
});

const upper = "では来年から学校の予定を変更することにしよう";
const lower = "詳細については明日先生たちと相談することにする";
const prefix = "そこも";
const answers = (a = upper, b = lower) => [
  { id: 1, ocrText: a },
  { id: 2, ocrText: b },
];
const probes = (a = prefix, b = prefix + lower) => answers(a, b).reverse();
const answer = (dir: string) =>
  dir.endsWith("shared-column") ? probes() : answers();
const bounds = { x: 405, y: 358, w: 32, h: 94 };
const at = (x: number, y: number) => y * 1000 + x;
const toPage = (i: number) =>
  at(bounds.x + (i % bounds.w), bounds.y + Math.floor(i / bounds.w));

function detector() {
  const a = makeFilledDetection("text", 0, [425, 215, 571, 419]);
  const b = makeFilledDetection("text", 0, [296, 357, 413, 593]);
  const balloon = makeFilledDetection("bubble", 2, [266, 178, 588, 620]);
  const grid = () => ({
    width: 250,
    height: 250,
    logits: new Float32Array(250 * 250),
  });
  const top = grid(),
    bottom = grid(),
    owner = grid();
  // Two foreground cells beyond each detector edge, within a single balloon.
  top.logits[110 * 250 + 106] = top.logits[111 * 250 + 106] = 1;
  bottom.logits[107 * 250 + 104] = bottom.logits[108 * 250 + 104] = 1;
  owner.logits.fill(1);
  a.mask = top;
  b.mask = bottom;
  balloon.mask = owner;
  const page: ComicPageDetectionResult = {
    imageWidth: 1000,
    imageHeight: 1000,
    detections: [a, b, balloon],
  };
  const pixels = Buffer.alloc(bounds.w * bounds.h * 4, 255);
  for (const offset of [6, 36, 66])
    for (let y = offset; y < offset + 20; y++)
      for (let x = 6; x < 26; x++) {
        const i = 4 * (y * bounds.w + x);
        if (y === offset + 4 || x < 9 || x === 24) pixels.fill(0, i, i + 3);
      }
  const load = vi.fn(
    async () =>
      ({
        getSize: () => ({ width: 1000, height: 1000 }),
        crop: (rect: Electron.Rectangle) => {
          expect(rect).toEqual({ x: 405, y: 358, width: 32, height: 94 });
          return { toBitmap: () => pixels };
        },
      }) as Electron.NativeImage,
  );
  return { page, top, bottom, owner, balloon, pixels, load };
}

async function fixture() {
  const f = await sideFixture();
  const s = detector();
  const row = f.regions.dialogueRegions[0];
  f.regions.effectRegions = [];
  f.regions.dialogueRegions = [
    {
      ...row,
      id: 1,
      regionId: "D001",
      sourceDetectionIds: ["T001"],
      bbox: [415, 215, 568, 452],
    },
    {
      ...row,
      id: 2,
      regionId: "D002",
      sourceDetectionIds: ["T002"],
      bbox: [298, 358, 405, 592],
    },
  ];
  const find = () =>
    omittedDialogueColumn(s.page, f.regions, "source.png", s.load);
  return { ...f, s, find };
}

async function detected() {
  const f = await fixture();
  const candidate = await f.find();
  assert(candidate);
  const pass: DialogueColumnPass = { candidate };
  const page = await f.detect();
  const recognize = (
    hints: Parameters<typeof f.read>[1] = answer,
    start = f.context.runId,
    input = page,
  ) => f.read(input, hints, start, undefined, undefined, pass);
  return { ...f, pass, page, recognize };
}

it("requires both sparse detector tails and exactly one undisturbed balloon before touching the image", async () => {
  const { s, regions, find } = await fixture();
  s.top.logits[110 * 250 + 106] = 0;
  expect(await find()).toBeUndefined();
  s.top.logits[110 * 250 + 106] = 1;
  s.bottom.logits[108 * 250 + 104] = 0;
  expect(await find()).toBeUndefined();
  s.bottom.logits[108 * 250 + 104] = 1;
  s.owner.logits[93 * 250 + 105] = 0;
  expect(await find()).toBeUndefined();
  s.owner.logits.fill(1);
  s.page.detections.push(s.balloon);
  expect(await find()).toBeUndefined();
  s.page.detections.pop();
  const a = regions.dialogueRegions[0];
  regions.effectRegions.push({
    ...a,
    kind: "effect",
    bbox: [411, 378, 427, 420],
  });
  expect(await find()).toBeUndefined();
  regions.effectRegions = [];
  regions.dialogueRegions.push({ ...a, id: 3, bbox: [411, 378, 427, 420] });
  expect(await find()).toBeUndefined();
  regions.dialogueRegions.pop();
  a.detectorConfidence = 0.5;
  expect(await find()).toBeUndefined();
  expect(s.load).not.toHaveBeenCalled();
});

it("vetoes empty, coloured, interrupted and clipped columns", async () => {
  const { s, find, options } = await fixture();
  vi.stubEnv(
    "MANGA_TRANSLATOR_LOG_PATH",
    join(options.outputDir, "column.log"),
  );
  const original = Buffer.from(s.pixels);
  for (const mutate of [
    () => s.pixels.fill(255),
    () => s.pixels.fill(0, 0, 3),
    () => s.pixels.fill(128, 0, 1),
    () => s.pixels.fill(255, 0, 32 * 4 * 32),
    () => s.pixels.fill(255, 32 * 4 * 48),
  ]) {
    original.copy(s.pixels);
    mutate();
    expect(await find()).toBeUndefined();
  }
  original.copy(s.pixels);
  for (const reason of [new Error("image missing"), "decoder unavailable"]) {
    s.load.mockRejectedValueOnce(reason);
    expect(await find()).toBeUndefined();
  }
  expect(await find()).toMatchObject({ upper: 1, lower: 2, bounds });
});

it("reads the full lower phrase and the missing column separately without moving a block or changing the upper text", async () => {
  const { page, pass, requests, recognize } = await detected();
  const copy = structuredClone(page);
  const next = await recognize();
  expect(page).toEqual(copy);
  expect(requests.map((q) => q.dialogueRegions.map((r) => r.bbox))).toEqual([
    [
      [415, 215, 568, 452],
      [298, 358, 405, 592],
    ],
    [
      [405, 358, 437, 452],
      [298, 358, 437, 592],
    ],
  ]);
  expect(next.blocks.map((b) => b.sourceText)).toEqual([upper, prefix + lower]);
  expect(next.blocks.map((b) => b.bbox)).toEqual(
    page.blocks.map((b) => b.bbox),
  );
  expect(next.blocks.map((b) => b.workflowOrigin)).toEqual(
    page.blocks.map((b) => b.workflowOrigin),
  );
  expect(next.soundEffectReview).toEqual(page.soundEffectReview);
  expect(pass.confirmed).toMatchObject({
    bounds,
    upperId: page.blocks[0].id,
    lowerId: page.blocks[1].id,
  });
  expect(JSON.stringify(next)).not.toContain("workflowDialogueColumn");
});

it("keeps evidence private to a new page with matching source dimensions", async () => {
  const { page, pass, regions, context, options } = await detected();
  const blank = {
    ...page,
    blocks: [],
    pageWorkflow: undefined,
    soundEffectReview: undefined,
  };
  const columns = new Map<string, DialogueColumnPass>();
  const prepare = async () => ({
    manifest: regions,
    manifestPath: "",
    omittedColumn: pass.candidate,
  });
  const detect = workflowDrawingHints(
    blank,
    context.plan,
    new Map(),
    prepare,
    undefined,
    columns,
  );
  regions.width++;
  await detect(options);
  expect(columns.size).toBe(0);
  regions.width--;
  await detect(options);
  expect(columns.get(page.id)).toEqual({ candidate: pass.candidate });
});

it("rejects alternate suffixes, invented glyphs, partial duplicates and ambiguous probes", async () => {
  const { recognize, pass } = await detected();
  for (const [a, b, extra] of [
    [upper, lower, probes("これは")],
    [upper, lower, probes(prefix, prefix + lower.slice(0, -1))],
    [upper, lower, probes("も", "も" + lower)],
    [upper, lower, probes("ABC", "ABC" + lower)],
    [upper, lower, probes().slice(1)],
    [upper + prefix, lower, probes()],
    [upper + "そ", lower, probes()],
    [upper, "も" + lower, probes(prefix, prefix + "も" + lower)],
    [upper, prefix + lower, probes(prefix, prefix + prefix + lower)],
  ] as const) {
    const next = await recognize((dir) =>
      dir.endsWith("shared-column") ? extra : answers(a, b),
    );
    expect(next.blocks.map((b) => b.sourceText)).toEqual([a, b]);
    expect(pass.confirmed).toBeUndefined();
  }
});

it("never probes a stale receipt, edited block, non-Japanese setting or existing translation", async () => {
  const { pass, recognize, page, requests, context, options } =
    await detected();
  const changed = structuredClone(page);
  changed.blocks[1].fontSizeIntent = "manual";
  await recognize(answer, "other");
  await recognize(answer, context.runId, changed);
  options.sourceLanguage = "en";
  const read = await recognize();
  expect(read.blocks[1].sourceText).toBe(lower);
  options.sourceLanguage = "ja";
  await recognize(answer, context.runId, {
    ...page,
    blocks: page.blocks.map((b) => ({ ...b, translatedText: "수동" })),
  });
  expect(
    requests.every((r) => r.dialogueRegions[0].regionId !== "column-start-1"),
  ).toBe(true);
  expect(pass.confirmed).toBeUndefined();
});

async function scene() {
  const f = await detected();
  const page = f.finish(await f.recognize());
  vi.stubEnv(
    "MANGA_TRANSLATOR_LOG_PATH",
    join(f.options.outputDir, "column.log"),
  );
  const ids = page.blocks.map((b) => b.id),
    proof = workflowDialogueProof(f.context, page, ids);
  assert(proof.workflowDialogueRunId && f.pass.confirmed);
  const { gray } = f.pass.confirmed,
    source = Buffer.alloc(4_000_000, 255);
  const strokes: number[] = [];
  gray.forEach((v, i) => {
    const at = toPage(i);
    source.fill(v, 4 * at, 4 * at + 3);
    if (v === 0) strokes.push(at);
  });
  const primary = [
    { x: 501, y: 299, w: 1, h: 1 },
    { x: 326, y: 451, w: 1, h: 1 },
  ];
  for (const { x, y } of primary)
    source.fill(0, at(x, y) * 4, at(x, y) * 4 + 3);
  const top = gray.map((_, i) => Number(i % bounds.w >= 16));
  const body = top.map((v) => 1 - v);
  const options: PatternPageInpaintingOptions = {
    ...proof,
    blockIds: ids,
    workflowPrintBlockIds: ids,
    workflowDialogueColumn: f.pass.confirmed,
    sharedInpaintGroupIdsByBlock: { [ids[0]]: ["pair"], [ids[1]]: ["pair"] },
    sourceEraseConstraintsByBlock: {
      [ids[0]]: { bounds, data: top },
      [ids[1]]: { bounds, data: body },
    },
    preserveExistingInpainting: true,
    inpaintingEngine: {
      model: "ideogram-4.6-q4",
      runtimePath: "",
      backend: "mock",
      runRootDir: "",
      inpaint: vi.fn(),
      dispose: vi.fn(),
    },
    typographySegmentation: f.s.page,
  };
  const edit = (
    changes: Partial<PatternPageInpaintingOptions> = {},
    complete = 2,
  ) => {
    const maskContext = createEmptyPatternMaskContext(1000, 1000);
    maskContext.validationBlockIds = ids;
    maskContext.validationWindowMasks = primary.map((bounds) => ({
      bounds,
      data: Uint8Array.of(1),
    }));
    const bitmap = Buffer.from(source);
    for (const { x, y } of primary.slice(0, complete))
      bitmap.fill(255, at(x, y) * 4, at(x, y) * 4 + 3);
    const result = finishPatternChanges({
      page,
      width: 1000,
      height: 1000,
      bitmap,
      source,
      options: { ...options, ...changes },
      maskContext,
    });
    return { result, bitmap, mask: maskContext.pageMask };
  };
  return { edit, ids, source, strokes, options };
}

it("keeps the ordinary change checks authoritative and edits only the two owners' confirmed ink", async () => {
  const { edit, ids, strokes } = await scene();
  const partial = edit({}, 1);
  expect(partial.result.incompleteBlockIds).toEqual([ids[1]]);
  expect(partial.mask.some(Boolean)).toBe(false);
  expect(strokes.every((i) => partial.bitmap[i * 4] === 0)).toBe(true);
  const done = edit();
  expect(done.result).toEqual({ erasedBlockIds: ids, incompleteBlockIds: [] });
  expect(
    strokes.every((i) => done.bitmap[i * 4] === 255 && done.mask[i] === 1),
  ).toBe(true);
  expect(done.mask.reduce((n, x) => n + x, 0)).toBe(strokes.length);
});

it("requires the same pixels, untouched full selection and both original owners to act on the confirmation", async () => {
  const { edit, ids, source, strokes, options } = await scene();
  assert(options.workflowDialogueColumn);
  for (const changes of [
    { workflowDialogueColumn: undefined },
    {
      workflowDialogueColumn: {
        ...options.workflowDialogueColumn,
        lowerText: "他の文",
      },
    },
    { sharedInpaintGroupIdsByBlock: { [ids[0]]: ["one"], [ids[1]]: ["two"] } },
    { workflowDialogueRunId: "another" },
    { workflowPrintBlockIds: ids.slice(0, 1) },
    { protectedMask: new Uint8Array(1000000) },
    { sourceEraseConstraintsByBlock: {} },
    { blockId: ids[1] },
  ]) {
    const { bitmap, mask } = edit(changes);
    expect(strokes.every((i) => bitmap[i * 4] === 0)).toBe(true);
    expect(mask.some(Boolean)).toBe(false);
  }
  source.fill(7, strokes[0] * 4, strokes[0] * 4 + 3);
  expect(edit().mask.some(Boolean)).toBe(false);
});

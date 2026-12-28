import assert from "node:assert/strict";
import { it } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { completeWorkflowReceipt } from "../src/main/application/pageWorkflowReceipts";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { normalizeBboxTo1000 } from "../src/shared/geometry";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { PageWorkflowReceipt } from "../src/shared/pageWorkflowReceipt";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import {
  pasteMeasuredPaper,
  repairCaptionPaper,
} from "../src/main/inpainting/patternMaskContext";
import { measureScreenedDialogue } from "../src/main/inpainting/screenedDialoguePaper";
import { initialDialogueRun } from "../src/main/inpainting/qwenAutomaticDialogue";
import { measureQwenColumnPaper } from "../src/main/inpainting/qwenColumnPaper";
import { readWindowMaskPixel as has } from "../src/main/inpainting/koharuTypographyMask";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";

type Options = Parameters<typeof buildPatternPageMask>[0];
const width = 200,
  height = 200;
function fixture(pause = true, integrated = false) {
  const word = { x: 80, y: 36, w: 36, h: pause ? 128 : 96 };
  const at = (x: number, y: number) => (word.y + y) * width + word.x + x;
  let page: MangaPage = {
    ...makePage(),
    width,
    height,
    analysisStatus: "completed",
  };
  const b = page.blocks[0];
  b.bbox = normalizeBboxTo1000(word, page, "pixels");
  b.textRole = "ordinary";
  b.sourceDirection = "vertical";
  b.sourceFontFacePx = 32;
  b.sourceFontSizeConfidence = 0.9;
  b.sourceText = pause ? "ABC…" : "ABC";
  b.workflowOrigin = {
    initialFontSize: 32,
    geometryKey: workflowRegionKey(page, b),
  };
  const stages: NonNullable<PageWorkflowReceipt["stages"]> = [
    "detect",
    "ocr",
    "translate",
    "typography",
    integrated ? "erase" : "layout",
  ];
  const receipt: PageWorkflowReceipt = {
    runId: "first",
    planKey: "test",
    stages,
    steps: {},
    findings: [],
  };
  const before = { ...b, translatedText: "" };
  const chain = [
    { ...page, blocks: [] },
    { ...page, blocks: [{ ...before, sourceText: "" }] },
    { ...page, blocks: [before] },
    page,
    page,
    page,
  ];
  for (const [i, stage] of stages.entries()) {
    if (stage === "erase") break;
    page = completeWorkflowReceipt(
      page.pageWorkflow ?? receipt,
      chain[i],
      chain[i + 1],
      stage,
    );
  }
  assert(page.pageWorkflow);
  const workflowDialogueRunId = integrated
    ? initialDialogueRun(page, page.pageWorkflow, [b.id])
    : undefined;
  b.bubbleLayout = {
    version: 1,
    direction: "vertical",
    origin: "detected",
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
    insetRatio: 0,
    confidence: 0.92,
    modelId: "layout",
    sourceImageRevision: "scan",
  };
  b.renderBbox = { ...b.bbox };
  b.renderBboxSpace = "normalized_1000";
  const owner = { bounds: word, data: new Uint8Array(word.w * word.h).fill(1) };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const logits = new Float32Array(width * height).fill(-10);
  const text = makeFilledDetection("text", 0, [
    word.x,
    word.y,
    word.x + word.w,
    word.y + word.h,
  ]);
  const bubble = makeFilledDetection("bubble", 2, [60, 10, 136, 180]);
  text.mask = { width, height, logits };
  text.score = pause ? 0.91 : 0.44;
  const sg = {
    imageWidth: width,
    imageHeight: height,
    detections: [text, bubble],
  };
  const o: Options = {
    page,
    width,
    height,
    bitmap,
    conditionOnTypography: true,
    mode: "flux-region",
    measureIdeogramOutline: false,
    measureQwenBrush: true,
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    bubbleLayoutConstraintBlockIds: [b.id],
    typographySegmentation: sg,
    blockIds: integrated ? [b.id] : undefined,
    workflowDialogueRunId,
  };
  const paint = (
    x: number,
    y: number,
    w: number,
    h: number,
    g: number,
    detected = false,
  ) => {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const k = at(i, j);
        bitmap.fill(g, 4 * k, 4 * k + 3);
        logits[k] = detected ? 10 : -10;
      }
  };
  paint(-14, -14, 64, word.h + 28, 188);
  paint(0, 0, word.w, word.h, 253);
  for (let y = 0; y < word.h; y += 5) paint(1, y, 2, 2, 84);
  for (let y = 7; y < 96; y += 32) {
    paint(9, y, 4, 18, 24, true);
    paint(23, y, 4, 18, 24, true);
    paint(9, y + 7, 18, 4, 24, true);
  }
  if (pause) for (let y = 100; y <= 118; y += 9) paint(17, y, 3, 3, 25, true);
  else paint(0, 31, 36, 2, 97);
  paint(8, 10, 1, 3, 218);
  paint(29, 75, 2, 2, 32);
  const base = buildPatternPageMask({
    ...o,
    blockIds: [b.id],
    workflowDialogueRunId: undefined,
  });
  const plan: FluxPlan = {
    speechBubble: base.inpaintSpeechBubbleWindows[0],
    usesTypographySegmentation: base.usesKoharuTypographyComposite,
    modelMask: base.inpaintWindowMasks[0],
    compositeMask: base.inpaintCompositeMasks[0],
    constraint: base.inpaintWindowConstraints[0],
    featherPx: base.inpaintCompositeFeatherPx[0],
  };
  const read = (options: Options = o, p: FluxPlan = plan) =>
    measureScreenedDialogue(
      { ...options, selectedDialogue: new Set([b.id]) },
      b,
      p,
    );
  return {
    b,
    page,
    o,
    base,
    bitmap,
    at,
    word,
    paint,
    read,
    owner,
    plan,
    text,
    sg,
    logits,
  };
}

it("replaces an isolated printed column and pause inside the original composite while retaining dotted lines and nearby marks", () => {
  for (const integrated of [false, true]) {
    const { b, o, base, bitmap, at, plan, read, logits } = fixture(
      true,
      integrated,
    );
    if (integrated) assert.equal(o.workflowDialogueRunId, "first");
    assert.equal(base.inpaintWindows.length, 1);
    assert(read());
    const ctx = buildPatternPageMask(o);
    assert.equal(ctx.inpaintWindows.length, 0);
    assert.deepEqual(ctx.validationBlockIds, [b.id]);
    const out = Buffer.from(bitmap);
    pasteMeasuredPaper(ctx, out, width);
    for (let i = 0; i < width * height; i++) {
      const change =
        logits[i] > 0 || [at(8, 10), at(8, 11), at(8, 12)].includes(i);
      assert.equal(!!ctx.pageMask[i], change);
      if (change) {
        assert.equal(out[i * 4 + 1], 253);
        assert(has(plan.compositeMask, i % width, Math.floor(i / width)));
      } else assert.equal(out.readUInt32LE(i * 4), bitmap.readUInt32LE(i * 4));
      assert.equal(out[i * 4 + 3], 255);
    }
  }
});

it("leaves a crossing with the model and cleans only an already changed gray last row", () => {
  for (const integrated of [false, true]) {
    const { o, b, base, page, bitmap, at } = fixture(false, integrated);
    const ctx = buildPatternPageMask(o);
    assert(ctx.columnResidues?.length);
    assert.deepEqual(ctx.inpaintWindowMasks, base.inpaintWindowMasks);
    assert.deepEqual(ctx.inpaintCompositeMasks, base.inpaintCompositeMasks);
    assert.deepEqual(ctx.pageMask, base.pageMask);
    assert.deepEqual(ctx.validationBlockIds, [b.id]);
    const out = Buffer.from(bitmap);
    for (let k = 0; k < ctx.pageMask.length; k++)
      if (ctx.pageMask[k]) out.fill(182, k * 4, k * 4 + 3);
    const kept = at(10, 72);
    ctx.pageMask[kept] = 0;
    const old = Buffer.from(out);
    repairCaptionPaper({ ...o, bitmap: out, maskContext: ctx }, page, bitmap);
    assert.equal(out[4 * at(10, 73)], 253);
    for (let i = 0; i < ctx.pageMask.length; i++) {
      const changed = out.readUInt32LE(i * 4) !== old.readUInt32LE(i * 4);
      if (changed)
        assert(
          ctx.pageMask[i] &&
            i >= at(0, 70) &&
            old.readUInt32LE(4 * i) !== bitmap.readUInt32LE(4 * i),
        );
    }
    assert.equal(out[4 * kept], 182);
    assert.equal(out[4 * at(15, 31)], 97);
    assert.equal(out[4 * at(29, 75)], 32);
  }
});

type Fixture = ReturnType<typeof fixture>;
function local(f: Fixture, clip = false) {
  const { o, b, word, at, logits } = f;
  const text = Uint8Array.from({ length: word.w * word.h }, (_, i) =>
    Number(logits[at(i % word.w, Math.floor(i / word.w))] > 0),
  );
  const print = new Uint8Array(text.length).fill(1);
  if (clip) print[7 * word.w + 9] = 0;
  return measureQwenColumnPaper(o, b, word, word, () => ({
    text,
    print,
    center: word,
  }));
}
it("rejects partial and stale selections, shared ownership and every other engine", () => {
  for (const pause of [true, false]) {
    const { o, b, read, owner, sg, text, plan, bitmap, at } = fixture(pause);
    assert(read());
    const changes: Partial<Options>[] = [
      { blockId: b.id },
      { blockIds: [b.id] },
      { blockIds: [b.id], workflowDialogueRunId: "stale" },
      { excludedBlockIds: ["other"] },
      { measureQwenBrush: false },
      { measureIdeogramOutline: true },
      { measureQwenBrush: false, measureIdeogramOutline: true },
      { mode: "glyph" as const },
      { conditionOnTypography: false },
      { sharedInpaintGroupIdsByBlock: { [b.id]: ["other"] } },
      { sourceEraseConstraintsByBlock: { [b.id]: owner, peer: owner } },
      { sourceEraseConstraintsByBlock: {} },
      { page: { ...o.page, inpaintMaskPath: "mask" } },
      { page: { ...o.page, blocks: [{ ...b, translatedText: "edited" }] } },
      {
        typographySegmentation: { ...sg, detections: [...sg.detections, text] },
      },
    ];
    for (const change of changes) assert(!read({ ...o, ...change }));
    const score = text.score;
    text.score = pause ? 0.56 : 0.2;
    assert(!read());
    text.score = score;
    assert(!read(o, { ...plan, constraint: null }));
    owner.data[7 * owner.bounds.w + 9] = 0;
    assert(!read());
    owner.data[7 * owner.bounds.w + 9] = 1;
    const i = 4 * at(-4, -4);
    bitmap[i + 3] = 128;
    assert(!read());
    bitmap[i + 3] = 255;
    bitmap[i] = 178;
    assert(!read());
  }
  const f = fixture(true, true);
  assert(f.read());
  assert(!f.read({ ...f.o, workflowDialogueRunId: "wrong" }));
  assert.throws(
    () => buildPatternPageMask({ ...f.o, signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
});

it("checks row spacing, weights, detached ink, punctuation and unprinted paper independently", () => {
  const f = fixture();
  assert(local(f));
  assert(!local(f, true));
  f.b.sourceFontSizeConfidence = undefined;
  assert(!local(f));
  f.b.sourceFontSizeConfidence = 0.9;
  f.b.sourceFontFacePx = undefined;
  assert(!local(f));
  f.b.sourceFontFacePx = 32;
  f.b.sourceText = "ABC?";
  assert(!local(f));
  f.b.sourceText = "ABCDEFG…";
  assert(!local(f));
  for (const change of [
    ({ paint }: Fixture) => paint(17, 109, 3, 3, 253),
    ({ paint }: Fixture) => paint(0, 0, 36, 128, 246),
    ({ paint }: Fixture) => paint(0, 0, 36, 128, 253),
    ({ paint }: Fixture) => paint(9, 7, 18, 18, 22, true),
    ({ paint }: Fixture) => paint(8, 6, 20, 20, 253),
    ({ paint }: Fixture) => paint(7, 0, 22, 96, 253),
    ({ paint }: Fixture) => paint(9, 7, 18, 18, 104, true),
    ({ paint }: Fixture) => paint(0, 0, 4, 128, 253),
    ({ paint }: Fixture) => {
      for (let y = 7; y < 96; y += 32) paint(9, y, 3, 18, 24);
    },
    ({ bitmap, at }: Fixture) => {
      bitmap[4 * at(1, 1) + 3] = 0;
    },
  ]) {
    const item = fixture();
    change(item);
    assert(!local(item));
  }
  const ruled = fixture(false);
  ruled.paint(0, 31, 36, 2, 253);
  assert(!local(ruled));
});

it("rejects invalid postprocessing receipts without changing a single byte", () => {
  const f = fixture(false);
  const { page, b, o, bitmap, at } = f;
  const maskContext = buildPatternPageMask(o);
  const patch = maskContext.columnResidues?.[0];
  assert(patch);
  const original = Buffer.from(bitmap);
  for (let k = 0; k < maskContext.pageMask.length; k++)
    if (maskContext.pageMask[k]) original.fill(188, k * 4, k * 4 + 3);
  const unchanged = (
    result: Buffer,
    context = maskContext,
    source = bitmap,
    change: Partial<Options> = {},
  ) => {
    const old = Buffer.from(result);
    repairCaptionPaper(
      { ...o, ...change, bitmap: result, maskContext: context },
      page,
      source,
    );
    assert.deepEqual(result, old);
  };
  unchanged(original, maskContext, bitmap, { blockIds: [b.id] });
  unchanged(original, { ...maskContext, columnResidues: undefined });
  unchanged(original, {
    ...maskContext,
    pageMask: maskContext.pageMask.slice(1),
  });
  unchanged(original, maskContext, bitmap.subarray(1));
  unchanged(original.subarray(1));
  unchanged(original, maskContext, bitmap, { width: width + 1 });
  assert.throws(
    () =>
      unchanged(original, maskContext, bitmap, { signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
  for (const change of [
    { pixels: new Uint8Array(4).fill(253) },
    { pixels: new Uint8Array([252, 253, 251]) },
    { pixels: new Uint8Array([78, 78, 78]) },
    { data: patch.data.slice(0, -1) },
    { bounds: { ...patch.bounds, x: -1 } },
    { bounds: { ...patch.bounds, x: width } },
    { bounds: { ...patch.bounds, y: height } },
    { bounds: { ...patch.bounds, x: 0.5 } },
  ])
    unchanged(original, {
      ...maskContext,
      columnResidues: [{ ...patch, ...change }],
    });
  for (const values of [
    [240, 172, 198, 255],
    [181, 181, 181, 180],
    [42, 42, 42, 255],
  ]) {
    const colored = Buffer.from(original);
    colored.set(values, at(10, 71) * 4);
    unchanged(colored);
  }
  const altered = Buffer.from(bitmap);
  altered[at(10, 71) * 4 + 3] = 1;
  unchanged(original, maskContext, altered);
  unchanged(Buffer.from(bitmap));
  const pale = Buffer.from(bitmap);
  pale.fill(255);
  unchanged(pale);
  const mask = maskContext.pageMask.slice();
  mask[at(8, 72)] = 1;
  const ghost = Buffer.from(original);
  ghost.fill(188, 4 * at(8, 72), 4 * at(8, 72) + 3);
  ghost.fill(255, 4 * at(10, 73), 4 * at(10, 73) + 3);
  repairCaptionPaper(
    { ...o, maskContext: { ...maskContext, pageMask: mask }, bitmap: ghost },
    page,
    bitmap,
  );
  assert.equal(ghost[4 * at(8, 72)], 253);
  assert.equal(ghost[4 * at(10, 73)], 255);
});

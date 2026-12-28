import { describe, expect, it, vi } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/geometry";
import { measureWhiteDialoguePaper } from "../src/main/inpainting/whiteDialoguePaper";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import type {
  InpaintingEngine,
  InpaintingWindowMask,
} from "../src/main/inpainting/inpaintingEngine";
import type { MangaPage } from "../src/shared/libraryTypes";

const size = 128;
const word = { x: 26, y: 28, w: 60, h: 70 };
const at = (x: number, y: number) => 4 * (y * size + x);
function gray(bitmap: Buffer, x: number, y: number, value: number) {
  const p = at(x, y);
  bitmap.fill(value, p, p + 3);
}

function mark(
  page: MangaPage,
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const block: MangaPage["blocks"][number] = {
    ...page.blocks[0],
    id,
    textRole: "ordinary",
    bbox: pixelsToBbox({ x, y, w, h }, size, size),
    bubbleLayout: {
      version: 1,
      origin: "detected",
      direction: "vertical",
      regions: [],
      insetRatio: 0,
      confidence: 1,
    },
  };
  block.workflowOrigin = {
    initialFontSize: 20,
    geometryKey: workflowRegionKey(page, block),
  };
  return block;
}

function owner(peer: boolean): InpaintingWindowMask {
  const bounds = { x: 0, y: 0, w: size, h: size };
  const data = Uint8Array.from({ length: size * size }, (_, i) =>
    Number((i % size >= 75 && Math.floor(i / size) <= 46) === peer),
  );
  return { bounds, data };
}

function fixture(
  shared = true,
  model: InpaintingEngine["model"] = "qwen-image-2.1",
) {
  const page = { ...makePage(), width: size, height: size };
  const block = mark(page, "a", word.x, word.y, word.w, word.h);
  const peer = mark(page, "b", 76, 12, 22, 33);
  page.blocks = shared ? [block, peer] : [block];
  const detections = [makeFilledDetection("text", 0, [32, 36, 78, 86])];
  if (shared) detections.push(makeFilledDetection("text", 0, [80, 16, 94, 35]));
  const source = Buffer.alloc(size * size * 4, 255);
  for (const x of [34, 52, 70])
    for (let y = 38; y <= 57; y++)
      for (let dx = 0; dx <= 6; dx++) gray(source, x + dx, y, 24);
  const options = {
    page,
    width: size,
    height: size,
    bitmap: source,
    mode: "flux-region" as const,
    conditionOnTypography: model !== "flux-klein",
    typographySegmentation: { imageWidth: size, imageHeight: size, detections },
    bubbleLayoutConstraintBlockIds: page.blocks.map((b) => b.id),
    sourceEraseConstraintsByBlock: { a: owner(false), b: owner(true) },
    sharedInpaintGroupIdsByBlock: shared
      ? { a: ["pair"], b: ["pair"] }
      : undefined,
  };
  // The edge of the third letter crosses the partition. Both readings keep
  // the original model route and only the first owns this patch of grey.
  const context = buildPatternPageMask(options);
  const result = Buffer.alloc(source.length, 255);
  for (let y = 45; y <= 48; y++)
    for (let x = 39; x <= 43; x++) gray(result, x, y, 143 + x);
  const finish = () =>
    runPatternInpaintingEngine({
      ...options,
      bitmap: result,
      inputImagePath: page.imagePath,
      toneReference: { source, page },
      maskContext: context,
      engine: {
        model,
        backend: "cpu",
        runtimePath: "runtime",
        runRootDir: "run",
        async inpaint() {},
        async dispose() {},
      },
    });
  return { page, block, peer, options, source, result, context, finish };
}

describe("grey traces in automatically detected white dialogue", () => {
  it.each(["qwen-image-2.1", "flux-klein", "ideogram-4.6-q4"] as const)(
    "clears a shared reading after %s without changing its mask or inputs",
    async (model) => {
      const f = fixture(true, model);
      const { context, source, page } = f;
      expect(context.inpaintWindows).toHaveLength(1);
      expect(context.validationBlockIds).toEqual(["a", "b"]);
      const inputs = Buffer.from(source);
      const mask = Uint8Array.from(context.pageMask);
      const inpaint = vi.fn(async (bitmap: Buffer) => {
        bitmap.set(f.result);
      });
      const engine: InpaintingEngine = {
        model,
        backend: "cpu",
        runtimePath: "runtime",
        runRootDir: "run",
        inpaint,
        async dispose() {},
      };
      const bitmap = Buffer.from(source);
      const request = {
        ...f.options,
        bitmap,
        engine,
        inputImagePath: page.imagePath,
        toneReference: { source, page },
        maskContext: context,
      };
      await runPatternInpaintingEngine(request);
      expect(inpaint).toHaveBeenCalledOnce();
      expect(bitmap.equals(Buffer.alloc(bitmap.length, 255))).toBe(true);
      expect(context.pageMask).toEqual(mask);
      context.windowProcessingOrder = [0];
      const blockIds = [f.block.id, f.peer.id];
      await runPatternInpaintingEngine({
        ...request,
        blockIds,
        preserveExistingInpainting: true,
        maskContext: structuredClone(context),
      });
      expect(bitmap.equals(Buffer.alloc(bitmap.length, 255))).toBe(true);
      if (model !== "flux-klein")
        expect(inpaint).toHaveBeenLastCalledWith(
          bitmap,
          size,
          size,
          expect.any(Uint8Array),
          expect.any(Array),
          expect.objectContaining({ windowProcessingOrder: [0] }),
        );
      expect(inputs.equals(source)).toBe(true);
      await runPatternInpaintingEngine({
        ...request,
        inputImagePath: "previous.png",
      });
      expect(bitmap.equals(f.result)).toBe(true);
      await runPatternInpaintingEngine({ ...request, blockId: f.block.id });
      expect(bitmap.equals(f.result)).toBe(true);
      for (const target of [
        { blockIds: [f.block.id] },
        { blockIds },
        { blockIds: [f.block.id], preserveExistingInpainting: true },
        {
          blockIds: [f.block.id, f.block.id],
          preserveExistingInpainting: true,
        },
        { excludedBlockIds: [f.peer.id] },
        { preserveExistingInpainting: true },
      ]) {
        await runPatternInpaintingEngine({ ...request, ...target });
        expect(bitmap.equals(f.result)).toBe(true);
      }
    },
  );

  it("requires a paper sample beyond every edge of the OCR box", () => {
    const f = fixture(false);
    const bounds = { x: 0, y: 0, w: size, h: size };
    expect(
      measureWhiteDialoguePaper(f.source, size, size, word, bounds),
    ).toBeDefined();
    expect(
      measureWhiteDialoguePaper(
        f.source,
        size,
        size,
        { ...word, y: 0, h: word.y + word.h },
        bounds,
      ),
    ).toBeUndefined();
  });

  it("also handles a single owner and leaves an unchanged detail and unrelated artwork intact", async () => {
    const f = fixture(false);
    gray(f.source, 43, 45, 234);
    gray(f.result, 43, 45, 234);
    gray(f.result, 110, 50, 53);
    const desired = Buffer.alloc(f.source.length, 255);
    gray(desired, 43, 45, 234);
    gray(desired, 110, 50, 53);
    await f.finish();
    expect(f.result.equals(desired)).toBe(true);
    await f.finish();
    expect(f.result.equals(desired)).toBe(true);
  });

  it.each([
    "owner",
    "validation",
    "composite",
    "constraint",
    "page",
    "model",
    "absent",
    "missing",
    "edge",
  ] as const)(
    "preserves the entire edit if %s coverage is missing",
    async (kind) => {
      const f = fixture();
      const { context: c } = f;
      const cut = (m: InpaintingWindowMask) => {
        const { bounds: b } = m;
        m.data[(48 - b.y) * b.w + 43 - b.x] = 0;
      };
      if (kind === "owner") cut(f.options.sourceEraseConstraintsByBlock.a);
      if (kind === "validation") cut(c.validationWindowMasks[0]);
      if (kind === "composite") cut(c.inpaintCompositeMasks[0]);
      if (kind === "constraint" && c.inpaintWindowConstraints[0])
        cut(c.inpaintWindowConstraints[0]);
      if (kind === "page") c.pageMask[48 * size + 43] = 0;
      if (kind === "absent") c.inpaintWindowMasks = [];
      if (kind === "model") c.inpaintWindowMasks[0].data.fill(0);
      if (kind === "missing") c.inpaintWindowConstraints[0] = null;
      if (kind === "edge")
        f.options.sourceEraseConstraintsByBlock.a.outlinedReading =
          owner(false);
      await unchanged(f);
    },
  );

  it.each([
    "manual",
    "sound",
    "missing",
    "moved",
    "other",
    "excluded",
    "empty",
    "unregistered",
  ] as const)("skips %s text", async (kind) => {
    const f = fixture(),
      { block } = f;
    if (kind === "manual" && block.bubbleLayout)
      block.bubbleLayout.origin = "manual";
    if (kind === "sound") block.textRole = "sound";
    if (kind === "missing") delete block.bubbleLayout;
    if (kind === "moved") block.bbox.x += 1;
    if (kind === "other")
      f.peer.bbox = pixelsToBbox({ x: 44, y: 42, w: 22, h: 22 }, size, size);
    if (kind === "excluded") block.inpaintExcluded = true;
    if (kind === "empty") block.sourceText = " ";
    if (kind === "unregistered") f.options.bubbleLayoutConstraintBlockIds = [];
    await unchanged(f);
  });

  it.each([
    "direct paper",
    "resized",
    "retouched",
    "sequential",
    "saved",
    "partial",
    "stale",
    "layout",
    "group",
    "speech",
    "active",
    "early",
    "missing text",
    "overlapping effect",
  ] as const)("skips %s runs", async (kind) => {
    const f = fixture(),
      { page, context: c } = f;
    if (kind === "direct paper")
      c.measuredPaper = [
        {
          blockId: f.block.id,
          patch: { ...owner(false), pixels: Uint8Array.of(255, 255, 255) },
        },
      ];
    if (kind === "resized") page.width++;
    if (kind === "retouched") page.maskProvenance = "retouch-updated";
    if (kind === "sequential") page.inpaintedImagePath = "previous.png";
    if (kind === "saved") page.inpaintMaskPath = "prior.png";
    if (kind === "partial") c.validationBlockIds.pop();
    if (kind === "stale") f.options.typographySegmentation.imageWidth++;
    if (kind === "layout") f.options.typographySegmentation.imageHeight++;
    if (kind === "group") c.inpaintWindowGroupIds = [["other"]];
    if (kind === "speech") c.inpaintSpeechBubbleWindows[0] = false;
    if (kind === "active") c.usesKoharuTypographyComposite = false;
    if (kind === "early") c.validationWindowMasks = [];
    if (kind === "missing text")
      f.options.typographySegmentation.detections = [];
    if (kind === "overlapping effect")
      f.options.typographySegmentation.detections.push(
        makeFilledDetection("onomatopoeia", 2, [62, 70, 88, 90]),
      );
    await unchanged(f);
  });

  it.each([
    "source alpha",
    "result alpha",
    "colour",
    "tint",
    "screen",
    "rule",
    "decoration",
    "gradient",
    "reversed",
  ])("retains %s", async (kind) => {
    const f = fixture(),
      { source: s, result: d } = f;
    if (kind === "source alpha") s[at(42, 46) + 3] = 247;
    if (kind === "result alpha") d[at(42, 46) + 3] = 246;
    if (kind === "colour") s[at(40, 46)] = 93;
    if (kind === "tint") d[at(40, 46)] = 152;
    if (kind === "screen")
      for (let x = 27; x < 86; x += 4)
        for (let y = 30; y < 98; y += 4) gray(s, x, y, 177);
    if (kind === "rule") for (let x = 0; x < size; x++) gray(s, x, 48, 25);
    if (kind === "decoration") gray(s, 42, 46, 25);
    if (kind === "gradient")
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++)
          if (s[at(x, y)] === 255) gray(s, x, y, 251 + Math.floor(x / 26));
    if (kind === "reversed")
      for (let i = 0; i < s.length; i++) if (i % 4 !== 3) s[i] = 255 - s[i];
    await unchanged(f);
  });
  it.each(["black", "light-only", "dark-only", "unrelated"])(
    "retains %s edits",
    async (kind) => {
      const f = fixture(),
        d = f.result;
      if (kind === "black") gray(d, 41, 45, 17);
      if (kind === "light-only")
        for (let y = 45; y <= 48; y++)
          for (let x = 41; x <= 43; x++) gray(d, x, y, 255);
      if (kind === "dark-only")
        for (let y = 45; y <= 48; y++)
          for (let x = 39; x <= 40; x++) gray(d, x, y, 255);
      if (kind === "unrelated") gray(d, 62, 80, 194);
      await unchanged(f);
    },
  );
});

async function unchanged(f: ReturnType<typeof fixture>) {
  const before = Buffer.from(f.result);
  await f.finish();
  expect(f.result.equals(before)).toBe(true);
}

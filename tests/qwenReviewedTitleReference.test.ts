import { expect, it, vi } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { makePage } from "./koharuTypographyMask.fixture";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { reviewedTitleReference } from "../src/main/inpainting/patternWindowPolicy";
import { largeIllustratedWindow } from "../src/main/inpainting/qwenTextArtwork";

function cover(wide = false) {
  const page = makePage();
  const b = page.blocks[0];
  const width = (page.width = wide ? 530 : 340);
  const height = (page.height = wide ? 340 : 530);
  b.textRole = "sound";
  b.sourceText = "世界の果てまで、君と歩いて行こう";
  // A manual rectangle may still carry the default horizontal reading.
  b.bbox = pixelsToBbox(
    { x: 50, y: 50, w: width - 100, h: height - 100 },
    width,
    height,
  );
  b.renderBbox = { ...b.bbox };
  page.soundEffectReview = {
    producer: "hayai-regions-v1",
    contractVersion: 3,
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "title",
        createdAt: page.createdAt,
        detectorConfidence: 1,
        bbox: { ...b.bbox },
      },
    ],
    resolvedRegions: [
      { regionId: "title", blockId: b.id, resolvedAt: page.createdAt },
    ],
  };
  const source = Buffer.alloc(width * height * 4, 255);
  for (let i = 0; i < width * height; ++i) {
    const x = i % width,
      y = Math.floor(i / width);
    const shade = [25, 125, 178, 255][(x + 3 * y) % 4];
    source.fill(shade, i * 4, i * 4 + 3);
  }
  const bitmap = Buffer.from(source);
  const blockIds = [b.id];
  const c = buildPatternPageMask({
    width,
    height,
    bitmap,
    page,
    blockIds,
    mode: "flux-region",
    measureQwenBrush: true,
    conditionOnTypography: true,
  });
  const inpaint = vi
    .fn<InpaintingEngine["inpaint"]>()
    .mockResolvedValue(undefined);
  const o: Parameters<typeof runPatternInpaintingEngine>[0] = {
    engine: {
      model: "qwen-image-2.1",
      backend: "fixture",
      runtimePath: "fixture",
      runRootDir: "fixture",
      inpaint,
      dispose: async () => {},
    },
    width,
    height,
    bitmap,
    maskContext: c,
    blockIds,
    preserveExistingInpainting: true,
    sourceImagePath: page.imagePath,
    inputImagePath: page.imagePath,
    toneReference: { page, source },
  };
  return { b, page, o, c, inpaint };
}

it.each([false, true])(
  "keeps the illustrated reference for a reviewed title without expanding ownership (wide=%s)",
  async (wide) => {
    const { o, c, inpaint } = cover(wide);
    const mask = c.inpaintWindowMasks[0];
    const before = mask.data.slice();
    expect(largeIllustratedWindow(o.bitmap, o.width, o.height, mask)).toBe(
      false,
    );
    expect(c.inpaintWindowGroupIds).toEqual([[]]);
    await runPatternInpaintingEngine(o);
    expect(inpaint).toHaveBeenCalledOnce();
    const options = inpaint.mock.calls[0][5];
    expect(options?.illustratedTitleWindows).toEqual([true]);
    expect(options?.verifySoundLettering).toBeUndefined();
    expect(options?.windowMasks?.[0]).toBe(mask);
    expect(options?.compositeMasks?.[0]).toBe(mask);
    expect(options?.compositeFeatherPx?.[0]).toBeGreaterThan(0);
    expect(options?.compositeConstraints).toBeUndefined();
    expect(c.validationWindowMasks[0]).toBe(mask);
    expect(Buffer.from(mask.data).equals(before)).toBe(true);
  },
);

function withPreviousTranslation() {
  const s = cover();
  s.o.inputImagePath = s.page.inpaintedImagePath = "translated.png";
  s.page.inpaintMaskPath = "translated-mask.png";
  s.page.maskProvenance = "actual-mask";
  return s;
}
it("references the current page after ordinary translation without reopening the original image", async () => {
  const { o, inpaint, c } = withPreviousTranslation();
  await runPatternInpaintingEngine(o);
  const run = inpaint.mock.calls[0];
  expect(run[0]).toBe(o.bitmap);
  expect(run[5]?.inputImagePath).toBe("translated.png");
  expect(run[5]?.illustratedTitleWindows).toEqual([true]);
  expect(run[5]?.windowMasks?.[0]).toBe(c.validationWindowMasks[0]);
});

it("only changes the approved fallback among separately owned effects", async () => {
  const { o, b, c, inpaint } = withPreviousTranslation();
  const peer = {
    bounds: { x: 1, y: 1, w: 3, h: 3 },
    data: new Uint8Array(9).fill(1),
  };
  c.inpaintWindows.unshift(peer.bounds);
  c.inpaintWindowMasks.unshift(peer);
  c.inpaintCompositeMasks.unshift(peer);
  c.inpaintWindowConstraints.unshift(peer);
  c.inpaintWindowGroupIds.unshift(["qwen-printed-art"]);
  c.inpaintSpeechBubbleWindows.unshift(false);
  c.inpaintCompositeFeatherPx.unshift(0);
  c.validationWindowMasks.unshift(peer);
  c.validationBlockIds.unshift("peer");
  c.windowProcessingOrder = [1, 0];
  o.blockIds = [b.id, "peer"];
  await runPatternInpaintingEngine(o);
  const args = inpaint.mock.calls[0][5];
  expect(args?.illustratedTitleWindows).toEqual(["lettering", true]);
  expect(args?.windowProcessingOrder).toEqual([1, 0]);
  expect(args?.compositeConstraints?.[0]).toBe(peer);
  o.blockIds = ["peer"];
  expect(reviewedTitleReference(o, c)).toBeUndefined();
});

it("does not apply a title hint to a stale, untracked or manually retouched page", () => {
  const { o, c, page } = withPreviousTranslation();
  o.inputImagePath = page.imagePath;
  expect(reviewedTitleReference(o, c)).toBeUndefined();
  o.inputImagePath = page.inpaintedImagePath;
  page.maskProvenance = "retouch-updated";
  expect(reviewedTitleReference(o, c)).toBeUndefined();
  page.maskProvenance = "actual-mask";
  delete page.inpaintMaskPath;
  expect(reviewedTitleReference(o, c)).toBeUndefined();
});

type Scene = ReturnType<typeof cover>;
const exclusions: [string, (s: Scene) => void][] = [
  ["a missing block", ({ page }) => page.blocks.pop()],
  ["an outdated selection", ({ o }) => delete o.blockIds],
  [
    "a prior mask without a page",
    ({ page }) => (page.inpaintMaskPath = "stale.png"),
  ],
  ["a stale provenance", ({ page }) => (page.maskProvenance = "derived-diff")],
  ["a workflow", ({ o }) => (o.workflowDialogueRunId = "auto")],
  ["a different size", ({ o }) => o.width++],
  ["an excluded region", ({ o }) => (o.excludedBlockIds = ["other"])],
  ["a direct edit", ({ o, b }) => (o.blockId = b.id)],
  [
    "a diagnostic",
    ({ o }) => Object.assign(o, { sourceEvidenceMode: "required" }),
  ],
  [
    "Ideogram",
    ({ o }) => {
      if (o.engine) o.engine.model = "ideogram-4.6-q4";
    },
  ],
  ["no original scan", ({ o }) => delete o.toneReference],
  ["an ordinary run", ({ o }) => delete o.preserveExistingInpainting],
  ["a prior edit", ({ o }) => (o.inputImagePath = "other.jpg")],
  [
    "a protection mask",
    ({ o }) => (o.protectedMask = new Uint8Array(o.width * o.height)),
  ],
  ["a second window", ({ c }) => c.inpaintWindows.push(c.inpaintWindows[0])],
  ["shared validation", ({ c }) => c.validationBlockIds.push("other")],
  [
    "registered lettering",
    ({ c }) => c.inpaintWindowGroupIds[0].push("qwen-printed-art"),
  ],
  [
    "a constraint",
    ({ c }) => (c.inpaintWindowConstraints[0] = c.inpaintWindowMasks[0]),
  ],
  ["a speech balloon", ({ c }) => (c.inpaintSpeechBubbleWindows[0] = true)],
  ["a measured outline", ({ c }) => (c.inpaintCompositeFeatherPx[0] = 0)],
  ["a missing mask", ({ c }) => c.inpaintWindowMasks.pop()],
  ["a separate composite", ({ c }) => c.inpaintCompositeMasks.pop()],
  ["a separate validation", ({ c }) => c.validationWindowMasks.pop()],
  ["ordinary dialogue", ({ b }) => (b.textRole = "ordinary")],
  ["a moved selection", ({ b }) => b.bbox.x++],
  ["a rotated selection", ({ b }) => (b.rotationDeg = 11)],
  ["a shared page", ({ o }) => (o.bubbleLayoutConstraintBlockIds = ["other"])],
  ["a narrow line", (s) => resize(s, 90, 375)],
  ["a small square", (s) => resize(s, 220, 220)],
  ["sound punctuation", ({ b }) => (b.sourceText = "…………!!??")],
  ["a short effect", ({ b }) => (b.sourceText = "ドン！")],
  [
    "an overlapping label",
    ({ b, page }) => page.blocks.push({ ...b, id: "other" }),
  ],
  ["a blank page", ({ o }) => o.bitmap.fill(255)],
  [
    "an open stencil",
    ({ c }) => {
      const m = c.inpaintWindowMasks[0];
      m.data.forEach((_, i) => {
        if (i % 5 === 0) m.data[i] = 0;
      });
    },
  ],
];
function resize({ b, page }: Scene, w: number, h: number) {
  b.bbox = pixelsToBbox({ x: 50, y: 50, w, h }, page.width, page.height);
  b.renderBbox = { ...b.bbox };
  const region = page.soundEffectReview?.manualRegions[0];
  if (region) region.bbox = { ...b.bbox };
}
it.each(exclusions)("preserves existing routing for %s", (_, mutate) => {
  const scene = cover();
  mutate(scene);
  expect(reviewedTitleReference(scene.o, scene.c)).toBeUndefined();
});

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeImage } from "electron";
import { assert, expect, it, vi } from "vitest";
import { makePage } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { runFluxInpaint } from "../src/main/inpainting/fluxEngineRunner";
import { inpaintIdeogramCrop } from "../src/main/inpainting/ideogramCrop";
import { framedTitleContext } from "../src/main/inpainting/ideogramTitleFrame";
import { loadMaskArtifact } from "../src/main/inpainting/inpaintMaskArtifact";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { inpaintPatternPage } from "../src/main/inpainting/patternPage";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

const width = 512,
  height = 512;
const frame = { x: 128, y: 64, w: 256, h: 384 };
const at = (x: number, y: number) => y * width + x;
const inside = (i: number) => {
  const x = i % width,
    y = Math.floor(i / width);
  return (
    x >= frame.x &&
    x < frame.x + frame.w &&
    y >= frame.y &&
    y < frame.y + frame.h
  );
};
function reviewed(box = frame) {
  const page = makePage();
  page.width = width;
  page.height = height;
  page.analysisStatus = "completed";
  const block = page.blocks[0];
  block.sourceText = "星の王女は 夢を見た";
  block.translatedText = "별의 공주는 꿈을 꾸었다";
  block.textRole = "sound";
  block.rotationDeg = 0;
  block.bbox = pixelsToBbox(box, width, height);
  block.renderBbox = { ...block.bbox };
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "title",
        bbox: { ...block.bbox },
        detectorConfidence: 1,
        createdAt: page.createdAt,
      },
    ],
    resolvedRegions: [
      { regionId: "title", blockId: block.id, resolvedAt: page.updatedAt },
    ],
  };
  return { page, block };
}

function fixture(box = frame) {
  const { page, block } = reviewed(box);
  const c = createEmptyPatternMaskContext(width, height);
  const bounds = { x: 104, y: 40, w: 304, h: 432 };
  const owner = { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(1) };
  c.inpaintWindows = [{ x: 0, y: 0, w: width, h: height }];
  c.inpaintWindowMasks = [owner];
  c.inpaintWindowConstraints = [null];
  c.inpaintCompositeMasks = [owner];
  c.inpaintCompositeFeatherPx = [9];
  c.inpaintSpeechBubbleWindows = [false];
  c.inpaintWindowGroupIds = [[]];
  c.validationWindowMasks = [owner];
  c.validationBlockIds = [block.id];
  c.pageMask.fill(1);
  const o: Parameters<typeof framedTitleContext>[0] = {
    width,
    height,
    blockIds: [block.id],
    inputImagePath: page.imagePath,
    maskContext: c,
    toneReference: { page },
  };
  return { page, block, owner, c, o };
}

it("clips only the final ownership of a broad, reviewed title and leaves the model and validation inputs intact", () => {
  const { owner, c, o, block } = fixture();
  block.renderBboxSpace = "normalized_1000";
  const next = framedTitleContext(o);
  const clipped = next.inpaintWindowConstraints[0];
  assert(clipped);
  expect(clipped.bounds).toEqual(frame);
  expect(clipped.data).toHaveLength(frame.w * frame.h);
  expect(clipped.data.every(Boolean)).toBe(true);
  expect(next.inpaintWindowMasks[0].ideogramPrint).toBe("framed-title");
  expect(next.inpaintWindowMasks[0].data).toBe(owner.data);
  expect(next.validationWindowMasks[0]).toBe(owner);
  expect(next.inpaintCompositeMasks[0]).toBe(owner);
  expect(c.inpaintWindowConstraints).toEqual([null]);
  expect(owner).not.toHaveProperty("ideogramPrint");
});

type Case = ReturnType<typeof fixture>;
function unchanged(change: (a: Case) => void) {
  const input = fixture();
  change(input);
  expect(framedTitleContext(input.o)).toBe(input.c);
}

it("keeps the original policy on ordinary text, prior edits, exclusions and unapproved frames", () => {
  unchanged(({ o }) => delete o.toneReference);
  unchanged(({ o }) => (o.inputImagePath = "other.png"));
  unchanged(({ o }) => o.width++);
  unchanged(({ o }) => o.height++);
  unchanged(({ o }) => (o.workflowDialogueRunId = "translation"));
  unchanged(
    ({ o }) => (o.protectedMask = new Uint8Array(width * height).fill(1)),
  );
  unchanged(({ o }) => (o.blockIds = []));
  unchanged(({ page }) => page.blocks.push(makePage().blocks[0]));
  unchanged(({ page }) => (page.inpaintedImagePath = "earlier.png"));
  unchanged(({ page }) => delete page.soundEffectReview);
  unchanged(({ block }) => (block.textRole = "ordinary"));
  unchanged(({ block }) => (block.imageGenerationBlocked = "sexual"));
  unchanged(({ block }) => (block.inpaintExcluded = true));
  unchanged(({ block }) => (block.rotationDeg = 1));
  unchanged(({ block }) => (block.sourceText = "どん"));
  unchanged(({ block }) => (block.translatedText = ""));
  unchanged(({ block }) => (block.bboxSpace = "pixels"));
  unchanged(({ block }) => (block.renderBboxSpace = "pixels"));
  unchanged(({ block }) => delete block.renderBbox);
  unchanged(
    ({ block }) => (block.renderBbox = { ...block.bbox, x: block.bbox.x + 1 }),
  );
  unchanged(({ block }) => block.bbox.x++);
  for (const box of [
    { ...frame, x: frame.x + 0.3 },
    { ...frame, w: 384, h: 256 },
    { ...frame, w: 128, h: 192 },
  ]) {
    const { c, o } = fixture(box);
    expect(framedTitleContext(o)).toBe(c);
  }
});

it("never reassigns lettering masks, mastheads, grouped selections, missing coverage or constrained pixels", () => {
  unchanged(({ c }) => c.validationBlockIds.push("second"));
  unchanged(({ c }) => (c.validationBlockIds[0] = "other"));
  unchanged(({ c }) => c.inpaintWindows.push(frame));
  unchanged(({ c }) => c.inpaintWindowGroupIds[0].push("masthead"));
  unchanged(({ c }) => (c.inpaintSpeechBubbleWindows[0] = true));
  unchanged(({ c }) => (c.usesKoharuTypographyComposite = true));
  unchanged(({ c }) => (c.coverChecks = new Map()));
  unchanged(({ c, owner }) => (c.inpaintWindowConstraints[0] = owner));
  unchanged(({ c }) => (c.inpaintCompositeFeatherPx[0] = 0));
  unchanged(({ c }) => (c.inpaintCompositeMasks[0].ideogramPrint = "glow"));
  unchanged(({ c, owner }) => (c.validationWindowMasks[0] = { ...owner }));
  unchanged(({ c, owner }) => (c.inpaintWindowMasks[0] = { ...owner }));
  unchanged(({ c }) => (c.pageMask[at(202, 120)] = 0));
  unchanged(({ owner }) => (owner.data[80 * owner.bounds.w + 98] = 0));
  unchanged(({ owner }) => owner.data.fill(0));
});

function image(pixels: Buffer) {
  return nativeImage.createFromBitmap(pixels, { width, height }).toPNG();
}
function artwork(wash: boolean) {
  const source = Buffer.alloc(width * height * 4, 255);
  const predicted = Buffer.from(source);
  for (let i = 0; i < width * height; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const letter = inside(i) && x % 46 < 10 && y % 72 < 42;
    for (let c = 0; c < 3; c++) {
      const shade =
        50 + c * 44 + Math.round((x + y) / 18 + 12 * Math.sin(y / 21));
      source[4 * i + c] = letter ? 255 : shade;
      // The model invents an implausible ink colour only in its wider margin.
      predicted[4 * i + c] = inside(i) && !wash ? shade : 248;
    }
  }
  return { source, predicted };
}
function changedOutside(source: Buffer, result: Buffer) {
  for (let i = 0; i < width * height; i++)
    if (!inside(i) && source.readUInt32LE(4 * i) !== result.readUInt32LE(4 * i))
      return true;
  return false;
}

it.each(["approved", "protected", "washed"] as const)(
  "checks the actual %s pixels before committing a full Ideogram page",
  async (mode) => {
    const root = await mkdtemp(join(tmpdir(), "ideogram-framed-"));
    const { page, block } = reviewed();
    const { source, predicted } = artwork(mode === "washed");
    const protect = mode === "protected";
    const edit = vi.fn(async () => image(predicted));
    const inpaint = vi.fn(inpaintIdeogramCrop(edit));
    const engine: InpaintingEngine = {
      model: "ideogram-4.6-q4",
      backend: "cpu",
      runRootDir: root,
      runtimePath: "",
      async dispose() {},
      async inpaint(bitmap, width, height, mask, windows, options) {
        await runFluxInpaint(
          {
            bitmap,
            width,
            height,
            mask,
            windows,
            runRootDir: root,
            getWorker: () => ({ inpaint }),
            cropStrategy: "worker-resize",
            isolateWindowMasks: true,
            modelMaskIsTypography: true,
            runOptions: { ...options, maskPaddingPx: 0 },
          },
          { warn: vi.fn() },
        );
        expect(changedOutside(source, bitmap)).toBe(false);
      },
    };
    try {
      vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", join(root, "runtime.log"));
      await mkdir(join(root, "pages"));
      page.imagePath = join(root, "pages", "source.png");
      await writeFile(page.imagePath, image(source), { flag: "wx" });
      const protectedMask = protect
        ? new Uint8Array(width * height)
        : undefined;
      if (protectedMask) protectedMask[at(166, 84)] = 1;
      const result = await inpaintPatternPage(page, {
        blockIds: [block.id],
        inpaintingEngine: engine,
        typographySegmentation: {
          imageWidth: width,
          imageHeight: height,
          detections: [],
        },
        preserveExistingInpainting: true,
        protectedMask,
      });
      expect(edit).toHaveBeenCalledTimes(1);
      const request = inpaint.mock.calls[0][0];
      if (protect) {
        expect(request.compositeOwnership).toBeUndefined();
        expect(request.ideogramPrint).toBeUndefined();
      } else {
        expect(
          request.compositeOwnership?.every((v, i) => !!v === inside(i)),
        ).toBe(true);
      }
      if (mode !== "approved") {
        expect(result.blocksErased).toBe(0);
        expect(result.page.inpaintedImagePath).toBeUndefined();
        expect(result.page.inpaintMaskPath).toBeUndefined();
        return;
      }
      expect(result.erasedBlockIds).toEqual([block.id]);
      const { inpaintedImagePath, inpaintMaskPath } = result.page;
      assert(inpaintedImagePath && inpaintMaskPath);
      const saved = nativeImage.createFromPath(inpaintedImagePath).toBitmap();
      expect(changedOutside(source, saved)).toBe(false);
      expect(saved.equals(source)).toBe(false);
      const mask = await loadMaskArtifact(inpaintMaskPath, width, height);
      expect(mask.every((v, i) => !!v === inside(i))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);

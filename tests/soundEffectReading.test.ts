import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { assert, describe, expect, it, vi } from "vitest";
import {
  externalImageMask,
  imageFingerprint,
  withApprovedImageRedactions,
} from "../src/main/imageRedactionContext";
import {
  buildSoundEffectTranslationImages,
  resolveSoundEffectCropSize,
} from "../src/main/jobs/soundEffectTranslationImages";
import { isolateSoundReading } from "../src/main/jobs/soundEffectReading";
import type { TranslationOptions } from "../src/main/settings/appSettingsTypes";
import {
  getDefaultGemmaPresetForVramMode,
  getLegacyGemmaPresetForVramMode,
} from "../src/main/settings/gemmaModelPresets";
import type { MangaPage } from "../src/shared/libraryTypes";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../src/shared/pageWorkflowPolicy";
import {
  resolvePendingSoundEffectReviewRegions,
  type SoundEffectReview,
} from "../src/shared/soundEffectReview";
import type { BBox, TranslationBlock } from "../src/shared/textTypes";

const { loadSource } = vi.hoisted(() => ({ loadSource: vi.fn() }));
vi.mock("electron", () => ({
  nativeImage: {
    createFromPath: loadSource,
    createFromBuffer: loadSource,
    createFromBitmap: (data: Buffer, dimensions: typeof size) =>
      raster(dimensions, data),
  },
}));

function raster(dimensions: typeof size, data: Buffer) {
  return {
    getSize: () => dimensions,
    isEmpty: () => false,
    toBitmap: () => Buffer.from(data),
    toPNG: () =>
      PNG.sync.write(Object.assign(new PNG({ ...dimensions }), { data })),
  };
}

const options = {
  modelProvider: "gemma",
  modelSource: "huggingface",
  gemmaVramMode: "economy26b",
  ...getLegacyGemmaPresetForVramMode("economy26b"),
  sourceLanguage: "auto",
  targetLanguage: "ko",
} as TranslationOptions;
const rect = { x: 107, y: 157, w: 606, h: 546 };
const size = { width: rect.w, height: rect.h };
const bbox = { x: 160, y: 210, w: 500, h: 440 };
const when = "2026-01-01T00:00:00.000Z";

function fixture(imagePath = "test.png", adjusted = false) {
  const id = adjusted ? "FX001" : "manual-1";
  const review: SoundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [],
    resolvedRegions: [],
  };
  if (adjusted) {
    review.regions.push({
      id,
      detectorConfidence: 0.8,
      recognizedText: "old",
      bbox: { ...bbox, w: 100 },
    });
    review.regionOverrides.push({ regionId: id, bbox, updatedAt: when });
  } else {
    review.manualRegions.push({
      id,
      bbox,
      detectorConfidence: 1,
      createdAt: when,
    });
  }
  const page = {
    imagePath,
    width: 1000,
    height: 1000,
    soundEffectReview: review,
  } as MangaPage;
  const block = (id: string, sourceText: string, box: BBox) => {
    const b = {
      id,
      sourceText,
      bbox: box,
      bboxSpace: "normalized_1000",
      textRole: "ordinary",
    } as TranslationBlock;
    b.workflowOrigin = {
      geometryKey: workflowRegionKey(page, b),
      initialFontSize: 16,
    };
    return b;
  };
  page.blocks = [
    block("inside", adjusted ? "声だ" : "！？", {
      x: 385,
      y: 345,
      w: 35,
      h: 50,
    }),
    block("other", "そう", { x: 40, y: 50, w: 60, h: 40 }),
    block("more", "ハイ", { x: 380, y: 840, w: 50, h: 40 }),
  ];
  const [region] = resolvePendingSoundEffectReviewRegions(review, page.blocks);
  return { page, review, region };
}

// Six sloping strokes above and below a stripe that crosses the artwork.
// The small, solid ink patch falls inside the independently detected dialogue.
function draw(hollow = false, stripe = true, strokes = 6) {
  const data = Buffer.alloc(rect.w * rect.h * 4, 255);
  function ink(x: number, y: number) {
    const i = 4 * (y * rect.w + x);
    data.fill(0, i, i + 3);
  }
  if (stripe) {
    for (let y = 245; y < 346; y++) for (let x = 0; x < rect.w; x++) ink(x, y);
  }
  for (let y = 195; y < 222; y++) for (let x = 280; x < 304; x++) ink(x, y);
  const start = [74, 145, 216, 325, 410, 488];
  for (const [i, x] of start.slice(0, strokes).entries()) {
    for (let row = 0; row < 100; row++) {
      for (let col = 0; col < 34; col++) {
        if (!hollow || row < 2 || row >= 98 || col < 2 || col >= 32)
          ink(x + col + Math.floor(row / 4), (i < 3 ? 75 : 367) + row);
      }
    }
  }
  return data;
}

function pixel(data: Buffer, x: number, y: number) {
  const i = 4 * (y * rect.w + x);
  return [...data.subarray(i, i + 4)];
}

describe("local Gemma sound-effect reading", () => {
  it("changes only the local reading PNG and preserves approved source and redaction coordinates", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sfx-reading-"));
    const imagePath = join(dir, "page.png");
    const { page, region } = fixture(imagePath);
    const data = draw();
    const source = new PNG({ width: page.width, height: page.height });
    source.data.fill(255);
    for (let y = 0; y < rect.h; y++) {
      data.copy(
        source.data,
        4 * ((rect.y + y) * page.width + rect.x),
        4 * y * rect.w,
        4 * (y + 1) * rect.w,
      );
    }
    const original = PNG.sync.write(source);
    const crop = raster(size, data);
    loadSource.mockReturnValue({
      ...raster({ width: page.width, height: page.height }, source.data),
      resize: (s: typeof size) =>
        raster(s, Buffer.alloc(4 * s.width * s.height, 255)),
      crop: (r: typeof size) => {
        expect(r).toEqual({ x: rect.x, y: rect.y, ...size });
        return crop;
      },
    });
    const build = (run: string, p = page, opt?: TranslationOptions) =>
      buildSoundEffectTranslationImages(
        p,
        region,
        join(dir, run),
        async () => null,
        undefined,
        opt,
      );
    try {
      await writeFile(imagePath, original);
      const raw = await build("raw");
      const local = await build("local", page, options);
      const stale = await build("stale", { ...page, width: 999 }, options);
      expect(local.crop).toMatchObject(size);
      expect(
        (await readFile(local.context.path)).equals(
          await readFile(raw.context.path),
        ),
      ).toBe(true);
      expect((await readFile(stale.crop.path)).equals(crop.toPNG())).toBe(true);
      expect((await readFile(raw.crop.path)).equals(crop.toPNG())).toBe(true);
      expect(
        pixel(PNG.sync.read(await readFile(local.crop.path)).data, 290, 200),
      ).toEqual([255, 255, 255, 255]);
      await withApprovedImageRedactions(
        [
          {
            id: "page",
            name: "page.png",
            imagePath,
            width: 1000,
            height: 1000,
            fingerprint: await imageFingerprint(imagePath),
            strokes: [
              {
                shape: "square",
                size: 4,
                points: [{ x: rect.x + 290, y: rect.y + 200 }],
              },
            ],
          },
        ],
        async () => {
          const approved = await build("approved", page, options);
          expect(
            (await readFile(approved.crop.path)).equals(crop.toPNG()),
          ).toBe(true);
          const mask = externalImageMask(
            approved.crop.path,
            size.width,
            size.height,
          );
          expect(mask?.[200 * size.width + 290]).toBe(255);
          expect(mask?.[0]).toBe(0);
        },
      );
      expect((await readFile(imagePath)).equals(original)).toBe(true);
    } finally {
      loadSource.mockReset();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    "isolates large strokes without changing reviewed geometry (outline %s)",
    (outline) => {
      const { page, region } = fixture(undefined, outline);
      const stored = structuredClone(page);
      const data = draw(outline);
      const original = Buffer.from(data);
      const output = isolateSoundReading(page, region, options, rect, {
        ...size,
        toBitmap: () => data,
      });
      assert(output);
      expect(output).toHaveLength(data.length);
      expect(pixel(output, 103, 125)).toEqual([0, 0, 0, 255]);
      expect(pixel(output, 512, 411)).toEqual([0, 0, 0, 255]);
      for (const [x, y] of [
        [290, 200],
        [320, 255],
      ]) {
        expect(pixel(original, x, y)).toEqual([0, 0, 0, 255]);
        expect(pixel(output, x, y)).toEqual([255, 255, 255, 255]);
      }
      expect(data.equals(original)).toBe(true);
      expect(page).toEqual(stored);
      expect(region.recognizedText).toBeUndefined();
    },
  );

  it("leaves all other presets, language choices and providers untouched", () => {
    const { page, region } = fixture();
    const toBitmap = vi.fn();
    const variants: Partial<TranslationOptions>[] = [
      { modelProvider: "openai-api" },
      { modelSource: "local" },
      {
        gemmaVramMode: "minimum12b",
        ...getLegacyGemmaPresetForVramMode("minimum12b"),
      },
      getDefaultGemmaPresetForVramMode("economy26b"),
      { modelFile: "user.gguf" },
      { modelRepo: "user" },
      { mmprojFile: "user.gguf" },
      { mmprojRepo: "user" },
      { sourceLanguage: "ja" },
      { sourceLanguage: "en" },
      { sourceLanguage: "ko" },
      { sourceLanguage: "zh-Hans" },
      { targetLanguage: "en" },
    ];
    for (const variant of variants) {
      expect(
        isolateSoundReading(page, region, { ...options, ...variant }, rect, {
          ...size,
          toBitmap,
        }),
      ).toBeUndefined();
    }
    expect(toBitmap).not.toHaveBeenCalled();
  });

  it("requires a current pending user selection and independent Japanese OCR outside the selection", () => {
    const toBitmap = vi.fn();
    const variants: ((f: ReturnType<typeof fixture>) => void)[] = [
      ({ page }) => {
        page.soundEffectReview = undefined;
      },
      ({ review, region }) => {
        review.manualRegions = [];
        review.regions = [region];
      },
      ({ review, region }) => {
        review.dismissedRegionIds = [region.id];
      },
      ({ review, region }) => {
        review.resolvedRegions.push({
          regionId: region.id,
          blockId: "done",
          resolvedAt: when,
        });
      },
      ({ region }) => {
        region.bbox = { ...bbox, x: bbox.x + 1 };
      },
      ({ page }) => {
        page.blocks.shift();
      },
      ({ page }) => {
        page.blocks.pop();
      },
      ({ page }) => {
        page.blocks[2] = { ...page.blocks[1], id: "duplicate" };
      },
      ({ page }) => {
        page.blocks.push({ ...page.blocks[0], id: "second" });
      },
      ({ page }) => {
        page.blocks[0].textRole = "sound";
      },
      ({ page }) => {
        page.blocks[0].workflowOrigin = undefined;
      },
      ({ page }) => {
        page.blocks[0].bbox.x++;
      },
      ({ page }) => {
        page.blocks[0].imageGenerationBlocked = "sexual";
      },
      ({ page }) => {
        page.blocks[0].inpaintExcluded = true;
      },
      ({ page }) => {
        page.blocks[0].bboxSpace = "pixels";
      },
      ({ page }) => {
        page.blocks[1].sourceText = "漢字";
      },
      ({ page }) => {
        page.blocks[0].sourceText = "대사";
      },
      ({ page }) => {
        page.blocks[0].sourceText = "speech";
      },
      ({ page }) => {
        page.blocks[0].sourceText = "胶卷";
      },
      ({ page }) => {
        page.blocks[2].sourceText = "あA";
      },
      ({ page }) => {
        page.blocks[1].sourceText = " ";
      },
    ];
    for (const change of variants) {
      const f = fixture();
      change(f);
      expect(
        isolateSoundReading(f.page, f.region, options, rect, {
          ...size,
          toBitmap,
        }),
      ).toBeUndefined();
    }
    expect(toBitmap).not.toHaveBeenCalled();
  });

  it("falls back for ambiguity, transparency, blank backgrounds and unsupported raster sizes", () => {
    const { page, region } = fixture();
    const transparent = draw();
    transparent[3] = 0;
    for (const data of [
      Buffer.alloc(1),
      transparent,
      draw(false, false),
      draw(false, true, 4),
    ]) {
      expect(
        isolateSoundReading(page, region, options, rect, {
          ...size,
          toBitmap: () => data,
        }),
      ).toBeUndefined();
    }
    const toBitmap = vi.fn();
    expect(
      isolateSoundReading(page, region, options, rect, {
        ...size,
        width: rect.w + 1,
        toBitmap,
      }),
    ).toBeUndefined();
    expect(
      isolateSoundReading(
        page,
        region,
        options,
        { ...rect, w: 1200, h: 900 },
        { width: 1200, height: 900, toBitmap },
      ),
    ).toBeUndefined();
    expect(toBitmap).not.toHaveBeenCalled();
  });
});

const titleCrop = { x: 178, y: 278, w: 355, h: 225 };
const readingSize = { width: 606, height: 384 };
function receipt(page: MangaPage) {
  page.pageWorkflow = {
    runId: "982b8bc6-3709-4e00-af47-4638fc8d382b",
    planKey: "read",
    findings: [],
    steps: {
      ocr: {
        status: "completed",
        inputKey: "source",
        outputKey: workflowStageKey(page, "ocr"),
      },
    },
  };
}
function title(imagePath?: string) {
  const { page, review, region } = fixture(imagePath);
  // The last fractional column and row land just beyond the rounded crop.
  region.bbox = review.manualRegions[0].bbox = {
    x: 200.8,
    y: 300.75,
    w: 310.5,
    h: 180.5,
  };
  page.blocks.shift();
  page.blocks[0].sourceText = "音がする";
  page.analysisStatus = "idle";
  receipt(page);
  return { page, review, region };
}

// A light row of small print crossing the selection and separate coloured
// strokes below it. The sides are clear all the way through the selection.
function printed() {
  const { width, height } = readingSize;
  const data = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const k = 4 * (y * width + x);
      if (y < 60) {
        if (x % 30 < 14) data.fill(0, k, k + 3);
        else if (x % 30 === 14) data.fill(128, k, k + 3);
      } else if (x > 64 && x < 540) {
        const offset = (x + Math.floor(y / 8)) % 55;
        if (offset < 25) data.writeUInt32LE(0xff36c55b, k);
        else if (offset < 39) data.fill(0, k, k + 3);
      }
    }
  }
  return data;
}

type Title = ReturnType<typeof title>;
function isolate(
  f: Title,
  toBitmap: () => Buffer,
  crop = titleCrop,
  dimensions = readingSize,
) {
  return isolateSoundReading(f.page, f.region, options, crop, {
    ...dimensions,
    toBitmap,
  });
}

describe("enlarged title reading", () => {
  it("masks only padding and keeps every touched title pixel in the local crop", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sfx-title-"));
    const f = title(join(dir, "page.png"));
    const data = printed();
    const input = Buffer.from(data);
    const resize = vi.fn(() => raster(readingSize, data));
    const crop = vi.fn(() => ({ isEmpty: () => false, resize }));
    const source = new PNG({ width: 1000, height: 1000 });
    source.data.fill(255);
    const original = PNG.sync.write(source);
    loadSource.mockReturnValue({
      ...raster(source, source.data),
      resize: () => raster(source, source.data),
      crop,
    });
    const build = (name: string, opt?: TranslationOptions) =>
      buildSoundEffectTranslationImages(
        f.page,
        f.region,
        join(dir, name),
        async () => null,
        undefined,
        opt,
      );
    try {
      await writeFile(f.page.imagePath, original);
      const raw = await build("plain");
      const local = await build("local", options);
      expect(crop).toHaveBeenCalledTimes(2);
      expect(crop).toHaveBeenCalledWith({
        x: 178,
        y: 278,
        width: 355,
        height: 225,
      });
      expect(resize).toHaveBeenCalledTimes(2);
      expect(resize).toHaveBeenCalledWith({ ...readingSize, quality: "best" });
      expect(
        (await readFile(raw.context.path)).equals(
          await readFile(local.context.path),
        ),
      ).toBe(true);
      expect(
        PNG.sync.read(await readFile(raw.crop.path)).data.equals(input),
      ).toBe(true);
      expect(data.equals(input)).toBe(true);
      expect((await readFile(f.page.imagePath)).equals(original)).toBe(true);
      const expected = Buffer.alloc(input.length, 255);
      for (let y = 37; y < 349; y++) {
        const k = 4 * (y * 606 + 37);
        input.copy(expected, k, k, 4 * (y * 606 + 571));
      }
      expect(expected.equals(input)).toBe(false);
      expect(
        PNG.sync.read(await readFile(local.crop.path)).data.equals(expected),
      ).toBe(true);
    } finally {
      loadSource.mockReset();
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("keeps a long narrow 383-pixel crop at native size and enlarges the ordinary short crop", () => {
    expect(resolveSoundEffectCropSize(1220, 383)).toEqual({
      width: 1220,
      height: 383,
    });
    expect(resolveSoundEffectCropSize(550, 384)).toEqual({
      width: 550,
      height: 384,
    });
    expect(resolveSoundEffectCropSize(titleCrop.w, titleCrop.h)).toEqual(
      readingSize,
    );
  });

  const changes: [string, (f: Title) => void][] = [
    ["alternative detector", (f) => (f.review.producer = "hunyuan-regions-v1")],
    [
      "another manual region",
      (f) =>
        f.review.manualRegions.push({
          ...f.review.manualRegions[0],
          id: "other",
        }),
    ],
    [
      "another detection",
      (f) => f.review.regions.push({ ...f.region, id: "other" }),
    ],
    [
      "override",
      (f) =>
        f.review.regionOverrides.push({
          regionId: "other",
          bbox,
          updatedAt: when,
        }),
    ],
    [
      "resolved sibling",
      (f) =>
        f.review.resolvedRegions.push({
          regionId: "other",
          blockId: "old",
          resolvedAt: when,
        }),
    ],
    ["dismissed sibling", (f) => (f.review.dismissedRegionIds = ["other"])],
    ["recognition hint", (f) => (f.region.recognizedText = "ABC")],
    ["source ids", (f) => (f.region.sourceDetectionIds = ["first"])],
    ["detector confidence", (f) => (f.region.detectorConfidence = 0.9)],
    ["running page", (f) => (f.page.analysisStatus = "running")],
    ["missing OCR", (f) => (f.page.pageWorkflow = undefined)],
    ["edited source", (f) => (f.page.blocks[0].sourceText = "変わる")],
    ["blocked", (f) => (f.page.blocks[0].imageGenerationBlocked = "sexual")],
    [
      "foreign text",
      (f) => {
        f.page.blocks[0].sourceText += "Ａ";
        receipt(f.page);
      },
    ],
    [
      "unconfirmed script",
      (f) => {
        f.page.blocks[0].sourceText = "あ";
        receipt(f.page);
      },
    ],
    [
      "ambiguous script",
      (f) => {
        f.page.blocks[1].sourceText = "漢";
        receipt(f.page);
      },
    ],
    ["bad width", (f) => (f.region.bbox.w = -1)],
    ["too small", (f) => (f.region.bbox.h = 12)],
    ["missing margin", (f) => (f.region.bbox.y = 278)],
  ];
  it.each(changes)("skips %s before reading pixels", (_, change) => {
    const f = title();
    change(f);
    const toBitmap = vi.fn();
    expect(isolate(f, toBitmap)).toBeUndefined();
    expect(toBitmap).not.toHaveBeenCalled();
  });
  it("treats fractional overlap as a neighbour and repeated OCR boxes as one", () => {
    const f = title(),
      read = vi.fn(printed),
      { page } = f;
    const extra = { ...page.blocks[1], id: "extra", sourceText: "道" };
    page.blocks.push(extra);
    page.blocks[1].sourceText = "春だ";
    page.analysisStatus = "completed";
    receipt(page);
    expect(isolate(f, read)).toBeDefined();
    const block = page.blocks[1];
    function place(box: BBox) {
      block.bbox = box;
      block.workflowOrigin = {
        geometryKey: workflowRegionKey(page, block),
        initialFontSize: 16,
      };
      receipt(page);
    }
    place(page.blocks[0].bbox);
    expect(isolate(f, read)).toBeUndefined();
    place({ x: 511.2, y: 350, w: 56, h: 32 });
    expect(isolate(f, read)).toBeUndefined();
    place({ x: -1, y: 350, w: 56, h: 32 });
    expect(isolate(f, read)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("rejects invalid resize geometry before reading pixels", () => {
    const f = title(),
      read = vi.fn();
    for (const c of [
      { x: -1 },
      { y: -1 },
      { x: 900 },
      { y: 900 },
      { w: 0 },
      { h: 0 },
      { w: 800 },
      { h: 750 },
      { x: Infinity },
    ]) {
      expect(isolate(f, read, { ...titleCrop, ...c })).toBeUndefined();
    }
    expect(read).not.toHaveBeenCalled();
  });
  it("leaves the original input for unclear neighbouring print or clipped strokes", () => {
    const f = title();
    const alpha = printed();
    alpha[3] = 220;
    const blankAbove = printed().fill(255, 0, 4 * 606 * 37);
    const blankInside = printed().fill(255, 4 * 606 * 37, 4 * 606 * 60);
    const clipped = printed();
    clipped.writeUInt32LE(0xff00ff00, 4 * (606 * 100 + 570));
    const gray = printed();
    for (let k = 0; k < gray.length; k += 4)
      gray[k + 1] = gray[k + 2] = gray[k];
    for (const pixels of [
      Buffer.alloc(1),
      alpha,
      blankAbove,
      blankInside,
      clipped,
      gray,
    ]) {
      expect(isolate(f, () => pixels)).toBeUndefined();
    }
  });
});

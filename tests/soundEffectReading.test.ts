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
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import {
  fixture,
  draw,
  bbox,
  rect,
  size,
  options,
  when,
  printed,
  readingSize,
  title,
  receipt,
  titleCrop,
} from "./soundEffectReading.fixture";
import type { BBox } from "../src/shared/textTypes";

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

import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import * as rasterPng from "../src/main/runtimeSupport/rasterPng";
import { expect, it, vi } from "vitest";
import {
  readingEditProtection,
  RegionCropMasks,
} from "../src/main/regionEditProtection";
import { letteringBatchCrops } from "../src/main/pipeline/ideogramLetteringRaster";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import { imageNativeBoundary } from "./mcpImageNative.fixture";
import { resolveAppRuntimeDirectory } from "../src/main/runtimeModuleLoader";
import { loadSimplePageRuntime } from "../src/main/simplePageRuntime";
import { sourceRegionCrops } from "../src/main/pipeline/codexTypesettingRaster";
import { flattenImageRedaction } from "../src/main/imageRedactionPixels";
import {
  normalizedRegionToPixelRect,
  type PixelRect,
} from "../src/shared/region";
import { codexSourceContextRect } from "../src/shared/codexTypesettingMask";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { CodexPageReading } from "../src/shared/codexTypesettingTypes";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

it.each([
  [false, "png"],
  [true, "png"],
  [false, "WEBP"],
  [true, "webp"],
] as const)(
  "preserves every protected crop pixel (context=%s, format=%s)",
  async (context, format) => {
    const root = await mkdtemp(join(tmpdir(), "crop-efficiency-"));
    try {
      vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", join(root, "runtime.log"));
      const width = 120,
        height = 160;
      const image = new PNG({ width, height });
      const protection = new PNG({ width, height });
      protection.data.fill(255);
      for (let i = 0; i < width * height; i++) {
        image.data.set([i % 251, i % 167, i % 113, 255], i * 4);
        if (i % 7 === 0) protection.data[i * 4 + 3] = 254;
      }
      const imagePath = join(root, "source." + format);
      const bytes = PNG.sync.write(image);
      // Exercise the real WebP fallback, stopping at the FFmpeg boundary.
      const decode = vi
        .spyOn(
          loadSimplePageRuntime(resolveAppRuntimeDirectory()),
          "convertImageToPngBufferWithFfmpeg",
        )
        .mockResolvedValue(bytes);
      if (format === "png") await writeFile(imagePath, bytes);
      const page: MangaPage = {
        id: "p",
        name: "p",
        imagePath,
        width,
        height,
        dataUrl: "",
        blocks: [],
        analysisStatus: "idle",
        createdAt: "",
        updatedAt: "",
      };
      const region = {
        id: "r",
        action: "text" as const,
        sourceText: "字",
        translatedText: "글",
        sourceBbox: { x: 100, y: 200, w: 150, h: 100 },
        renderBbox: { x: 100, y: 200, w: 150, h: 100 },
        role: "ordinary" as const,
        direction: "horizontal" as const,
        background: "white" as const,
        reason: "",
      };
      const reading: CodexPageReading = {
        summary: "",
        regions: [
          region,
          {
            ...region,
            id: "kept",
            action: "keep",
            sourceBbox: { x: 230, y: 210, w: 200, h: 200 },
          },
        ],
        editProtection: {
          strokes: [],
          maskDataUrl: `data:image/png;base64,${PNG.sync.write(protection).toString("base64")}`,
        },
      };
      const rect = context
        ? codexSourceContextRect(region, page)
        : normalizedRegionToPixelRect(region.sourceBbox, page);
      const fullMask = readingEditProtection(reading, page, region.id);
      const croppedMask = readingEditProtection(reading, page, region.id, rect);
      if (!fullMask || !croppedMask)
        throw new Error("Expected protection masks");
      for (let y = 0; y < rect.h; y++)
        expect(croppedMask.subarray(y * rect.w, (y + 1) * rect.w)).toEqual(
          fullMask.subarray(
            (y + rect.y) * width + rect.x,
            (y + rect.y) * width + rect.x + rect.w,
          ),
        );
      const legacy = new PNG({ width, height });
      legacy.data = flattenImageRedaction(image.data, fullMask);
      const expected = new PNG({ width: rect.w, height: rect.h });
      PNG.bitblt(legacy, expected, rect.x, rect.y, rect.w, rect.h, 0, 0);
      const result = await sourceRegionCrops(
        [page],
        new Map([[page.id, reading]]),
        context,
      );
      expect(result).toHaveLength(1);
      if (format === "png") expect(decode).not.toHaveBeenCalled();
      else
        expect(decode).toHaveBeenCalledWith(imagePath, {
          abortSignal: undefined,
        });
      const actual = PNG.sync.read(
        Buffer.from(result[0].dataUrl.split(",")[1], "base64"),
      );
      expect(actual.data).toEqual(expected.data);
      expect([actual.width, actual.height]).toEqual([rect.w, rect.h]);
      expect(
        await sourceRegionCrops(
          [page],
          new Map([[page.id, { ...reading, editProtection: undefined }]]),
          context,
        ),
      ).toHaveLength(1);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);

function sampleMask(
  channel: number,
  { width, height, tagged } = { width: 32, height: 16, tagged: false },
) {
  const image = new PNG({ width, height });
  if (tagged) image.gamma = 1;
  image.data.fill(255);
  // One nearly-white color channel or alpha at the corner of a crop.
  const last = width * (height / 2 - 1) + width / 2 - 1;
  image.data[channel === 3 ? last * 4 + 3 : channel] = 254;
  const bytes = PNG.sync.write(image);
  return { bytes, url: "data:image/png;base64," + bytes.toString("base64") };
}

function letterRegion(id: string, x: number) {
  const box = { x, y: 0, w: 500, h: 500 };
  return {
    id,
    sourceText: "字",
    translatedText: "한글로바꿔보기",
    sourceBbox: box,
    renderBbox: box,
    action: "image" as const,
    role: "sound" as const,
    direction: "horizontal" as const,
    background: "artwork" as const,
    reason: "",
  };
}

function expectLetteringCrop(
  bytes: Buffer | undefined,
  image: PNG,
  rect: PixelRect,
  mask?: Uint8Array,
) {
  if (!bytes) throw new Error("Missing source or cleaned lettering crop");
  const expected = new PNG({ width: rect.w, height: rect.h });
  PNG.bitblt(image, expected, rect.x, rect.y, rect.w, rect.h, 0, 0);
  expect(PNG.sync.read(bytes).data).toEqual(
    mask ? flattenImageRedaction(expected.data, mask) : expected.data,
  );
}

it.each([
  { width: 32, height: 16, tagged: false },
  { width: 128, height: 128, tagged: false },
  { width: 32, height: 16, tagged: true },
])(
  "shares the correct mask only within an original/clean lettering batch ($width×$height, tagged=$tagged)",
  checkBatchMasks,
);

async function checkBatchMasks(size: {
  width: number;
  height: number;
  tagged: boolean;
}) {
  const root = await mkdtemp(join(tmpdir(), "lettering-crops-"));
  try {
    const [a, b, common] = [0, 3, 2].map((channel) =>
      sampleMask(channel, size),
    );
    const regions = [
      letterRegion("a", 0),
      letterRegion("b", 0),
      letterRegion("c", 500),
    ];
    const page = {
      ...makePage(),
      width: size.width,
      height: size.height,
      imagePath: join(root, "page.png"),
      inpaintedImagePath: join(root, "clean.png"),
      blocks: regions.map((r) => ({
        ...makeBlock(),
        id: r.id,
        translatedText: r.translatedText,
        bbox: r.sourceBbox,
        bboxSpace: "normalized_1000" as const,
        textRole: r.role,
      })),
    };
    const originals = [new PNG(page), new PNG(page)];
    for (const [i, path] of [
      page.imagePath,
      page.inpaintedImagePath,
    ].entries()) {
      const image = originals[i];
      for (let p = 0; p < page.width * page.height; p++)
        image.data.set([i * 50 + 7, p % 251, p % 101, p % 256], 4 * p);
      await writeFile(path, PNG.sync.write(image));
    }
    const reading: CodexPageReading = {
      summary: "",
      regions,
      editProtection: {
        strokes: [],
        maskDataUrl: common.url,
        regions: [
          { regionId: "a", maskDataUrl: a.url },
          { regionId: "b", maskDataUrl: b.url },
        ],
      },
    };
    const legacy: CodexPageReading = {
      ...reading,
      editProtection: { strokes: [], maskDataUrl: common.url },
    };
    // Count at the common decode boundary. Small rasters use portable
    // filters, larger ones may use Rust, and tagged PNGs go through pngjs.
    const read = vi.spyOn(rasterPng, "readRgbaPng");
    const fallback = vi.spyOn(PNG.sync, "read");
    const batches = await Promise.all(
      [reading, legacy].map((entry) =>
        letteringBatchCrops(page, page.blocks, entry),
      ),
    );
    for (const { bytes } of [a, b, common]) {
      expect(
        read.mock.calls.filter(([data]) => data.equals(bytes)),
      ).toHaveLength(1);
      if (size.tagged)
        expect(
          fallback.mock.calls.filter(([data]) => data.equals(bytes)),
        ).toHaveLength(1);
    }
    read.mockRestore();
    fallback.mockRestore();
    for (const [n, batch] of batches.entries()) {
      for (const [i, crop] of batch.entries()) {
        const region = regions[i];
        const rect = normalizedRegionToPixelRect(region.sourceBbox, page);
        const mask = readingEditProtection(
          [reading, legacy][n],
          page,
          region.id,
          rect,
        );
        expectLetteringCrop(crop.original, originals[0], rect, mask);
        expectLetteringCrop(crop.background, originals[1], rect, mask);
      }
    }
  } finally {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  }
}

it("never reuses exclusions after a crop moves, a mask changes, or the caller paints on its copy", () => {
  const entry = { regionId: "a", maskDataUrl: sampleMask(0).url };
  const reading: CodexPageReading = {
    summary: "",
    regions: [],
    editProtection: {
      strokes: [],
      maskDataUrl: entry.maskDataUrl,
      regions: [entry],
    },
  };
  const cache = new RegionCropMasks();
  const read = (x = 0, width = 32) =>
    readingEditProtection(
      reading,
      { width, height: 16 },
      "a",
      { x, y: 0, w: 16, h: 8 },
      cache,
    );
  read()?.fill(255);
  expect(read()?.[1]).toBe(0);
  expect(read(16)?.some(Boolean)).toBe(false);
  expect(read()?.[0]).toBe(255);
  entry.maskDataUrl = sampleMask(3).url;
  expect(read()?.[0]).toBe(0);
  expect(read()?.at(-1)).toBe(255);
  expect(() => read(0, 33)).toThrow("크기");
});

it.each(["profile", "invalid", "failure"])(
  "keeps the PNG redaction path on a %s color probe",
  async (mode) => {
    const root = await mkdtemp(join(tmpdir(), "crop-color-"));
    try {
      const image = new PNG({ width: 32, height: 16 });
      image.data.fill(51);
      const page = {
        ...makePage(),
        width: 32,
        height: 16,
        imagePath: join(root, "source.png"),
      };
      await writeFile(page.imagePath, PNG.sync.write(image));
      const original = imageNativeBoundary.createFromBuffer;
      const bitmap = vi.spyOn(imageNativeBoundary, "createFromBitmap");
      vi.spyOn(imageNativeBoundary, "createFromBuffer").mockImplementationOnce(
        (bytes) => {
          const source = original(bytes);
          const crop = source.crop.bind(source);
          source.crop = (rect) => {
            const result = crop(rect);
            if (rect.width !== 1 || rect.height !== 1) return result;
            if (mode === "failure") throw new Error("Probe unavailable");
            const color = new PNG({ width: 1, height: 1 });
            color.gamma = 1;
            result.toPNG = () =>
              mode === "profile" ? PNG.sync.write(color) : Buffer.alloc(0);
            return result;
          };
          return source;
        },
      );
      const reading = {
        summary: "",
        regions: [letterRegion("a", 0)],
        editProtection: { strokes: [], maskDataUrl: sampleMask(3).url },
      };
      const [result] = await sourceRegionCrops(
        [page],
        new Map([[page.id, reading]]),
      );
      expect(bitmap).not.toHaveBeenCalled();
      const actual = PNG.sync.read(
        Buffer.from(result.dataUrl.split(",")[1], "base64"),
      );
      expect(actual.data.subarray(-4)).toEqual(Buffer.alloc(4, 255));
      expect(actual.data.subarray(0, -4)).toEqual(
        Buffer.alloc(16 * 8 * 4 - 4, 51),
      );
    } finally {
      vi.restoreAllMocks();
      await rm(root, { recursive: true, force: true });
    }
  },
);

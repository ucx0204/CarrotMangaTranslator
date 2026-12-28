import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { orientStripImage } from "../src/main/stripOrientation";
import { workflowStageKey } from "../src/shared/pageWorkflowPolicy";
import { hashStableValue } from "../src/shared/blockFingerprint";
import {
  readCachedOcrHints,
  writeCachedOcrHints,
} from "../src/main/pipeline/ocrHintsCache";
import type { TranslationOptions } from "../src/main/appSettings";
import { makePage } from "./koharuTypographyMask.fixture";

it("invalidates only old empty strip detection receipts", () => {
  const page = { ...makePage(), width: 900, height: 9000, blocks: [] };
  const old = hashStableValue([page.imagePath, []]);
  const revision = workflowStageKey(page, "detect");
  expect(revision).not.toBe(old);
  expect(workflowStageKey({ ...page }, "detect")).toBe(revision);
  expect(workflowStageKey({ ...page, height: 1500 }, "detect")).toBe(old);
});

it.each([
  ["hayai", 9000, false],
  ["hunyuan", 9000, false],
  ["paddle-legacy", 9000, true],
  ["hayai", 1500, true],
] as const)(
  "keeps valid %s caches at height %i",
  async (ocrPipeline, height, reuse) => {
    const root = await mkdtemp(join(tmpdir(), "strip-hints-"));
    const path = join(root, "hints.json");
    const page = { ...makePage(), width: 900, height };
    const options = { ocrPipeline } as TranslationOptions;
    try {
      await writeCachedOcrHints(
        path,
        page,
        {
          hints: [],
          diagnostics: [],
          noTextDetected: true,
          textEvidenceCount: 0,
        },
        options,
      );
      expect(await readCachedOcrHints(path, page, options)).not.toBeNull();
      const old = JSON.parse(await readFile(path, "utf8")) as {
        stripRevision?: string;
      };
      delete old.stripRevision;
      await writeFile(path, JSON.stringify(old));
      expect(Boolean(await readCachedOcrHints(path, page, options))).toBe(
        reuse,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

// Minimal EXIF orientation tag followed by a single-component JPEG frame.
function header(width: number, height: number, orientation: number) {
  const bytes = Buffer.from(
    "ffd8ffe1001e45786966000049492a00080000000100120103000100000001000000ffc0000b080001000101011100ffd9",
    "hex",
  );
  bytes.writeUInt16LE(orientation, 30);
  bytes.writeUInt16BE(height, 39);
  bytes.writeUInt16BE(width, 41);
  return bytes;
}

it.each([
  [1, [1, 2, 3, 4]],
  [2, [2, 1, 4, 3]],
  [3, [4, 3, 2, 1]],
  [4, [3, 4, 1, 2]],
  [5, [1, 3, 2, 4]],
  [6, [3, 1, 4, 2]],
  [7, [4, 2, 3, 1]],
  [8, [2, 4, 1, 3]],
] as const)(
  "uses the same display axes as the library for EXIF %i",
  async (orientation, expected) => {
    const width = orientation >= 5 ? 4096 : 2,
      height = 8192 / width;
    const pixels = Buffer.alloc(width * height * 4);
    const corners = (w: number) => [0, w - 1, 8192 - w, 8191];
    corners(width).forEach((p, i) => pixels.writeUInt32LE(i + 1, p * 4));
    const original = Buffer.from(pixels);
    const raster = (data: Buffer, w: number, h: number) =>
      ({
        getSize: () => ({ width: w, height: h }),
        toBitmap: () => data,
        isEmpty: () => false,
      }) as Electron.NativeImage;
    const image = raster(pixels, width, height);
    image.crop = () => image;
    const nativeImage = {
      createFromBitmap: (data: Buffer, size: Electron.Size) =>
        raster(data, size.width, size.height),
    } as typeof Electron.nativeImage;
    const oriented = await orientStripImage(
      image,
      "page.jpg",
      nativeImage,
      header(width, height, orientation),
    );
    expect(oriented.getSize()).toEqual({ width: 2, height: 4096 });
    expect(
      corners(2).map((p) => oriented.toBitmap().readUInt32LE(4 * p)),
    ).toEqual(expected);
    expect(pixels.equals(original)).toBe(true);
  },
);

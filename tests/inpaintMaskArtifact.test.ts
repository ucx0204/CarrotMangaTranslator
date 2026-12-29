import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import type { MangaPage } from "../src/shared/libraryTypes";

vi.mock("electron", () => ({
  nativeImage: {
    createFromPath: vi.fn(),
    createFromBuffer: vi.fn(),
  },
}));

import {
  buildMaskFromBitmapDifference,
  encodeInpaintMaskPng,
  loadMaskArtifact,
  persistActualInpaintMask,
} from "../src/main/inpainting/inpaintMaskArtifact";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("inpaint mask artifact", () => {
  it("keeps persisted PNG bytes and the Koharu binary samples at both compression levels", () => {
    const width = 73,
      height = 91;
    const mask = Uint8Array.from({ length: width * height }, (_, i) =>
      i % 11 < 8 ? 0 : [1, 5, 255][i % 3],
    );
    const grayscale = Buffer.from(mask.map((v) => (v ? 255 : 0)));
    const legacy = new PNG({ width, height });
    legacy.data = grayscale;
    const expected = PNG.sync.write(legacy, {
      bitDepth: 8,
      colorType: 0,
      inputColorType: 0,
      inputHasAlpha: false,
    });
    expect(encodeInpaintMaskPng(mask, width, height)).toEqual(expected);
    const decoded = PNG.sync.read(encodeInpaintMaskPng(mask, width, height, 3));
    expect(decoded).toMatchObject({ width, height, depth: 8, colorType: 0 });
    const pixels = Buffer.alloc(4 * mask.length, 255);
    grayscale.forEach((value, i) => pixels.fill(value, 4 * i, 4 * i + 3));
    expect(decoded.data.equals(pixels)).toBe(true);
  });
  it("preserves the v4 threshold on each channel and honors frame offsets", () => {
    const width = 127,
      height = 403;
    const original = Buffer.alloc(width * height * 4 + 14, 127).subarray(3);
    const output = Buffer.alloc(width * height * 4 + 25, 127).subarray(7);
    const expected = new Uint8Array(width * height);
    for (let i = 0; i < expected.length; i++) {
      const distance = (i % 9) - 4;
      output[4 * i + (i % 4)] += distance;
      expected[i] = Number(distance > 2 || distance < -2);
    }
    output.fill(0, width * height * 4);
    const mask = buildMaskFromBitmapDifference(original, output, width, height);
    expect(mask.length).toBe(width * height);
    expect(Buffer.from(mask).equals(expected)).toBe(true);
    expect(original.every((v) => v === 127)).toBe(true);
    expect(() =>
      buildMaskFromBitmapDifference(
        original.subarray(0, width * height * 4 - 1),
        output,
        width,
        height,
      ),
    ).toThrow(/데이터/);
  });

  it("uses a conservative per-pixel difference threshold", () => {
    const original = Buffer.from([
      10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255,
    ]);
    const output = Buffer.from([
      12, 20, 30, 255, 13, 20, 30, 255, 10, 20, 30, 250,
    ]);
    expect([...buildMaskFromBitmapDifference(original, output, 3, 1)]).toEqual([
      0, 1, 1,
    ]);
  });

  it("writes and reloads an 8-bit full-page actual mask", async () => {
    const root = await makeTempDir();
    const page = makePage(join(root, "pages", "001.png"));
    const persisted = await persistActualInpaintMask({
      page,
      mask: Uint8Array.from([0, 1, 1, 0, 1, 0]),
      width: 3,
      height: 2,
      suffix: "actual",
    });
    expect(persisted.provenance).toBe("actual-mask");
    await expect(loadMaskArtifact(persisted.path, 3, 2)).resolves.toEqual(
      Uint8Array.from([0, 1, 1, 0, 1, 0]),
    );
  });

  it("rejects dimensions that do not match the pixel mask", async () => {
    const root = await makeTempDir();
    await expect(
      persistActualInpaintMask({
        page: makePage(join(root, "pages", "001.png")),
        mask: new Uint8Array(2),
        width: 2,
        height: 2,
        suffix: "bad",
      }),
    ).rejects.toThrow("크기");
  });
});

function makePage(imagePath: string): MangaPage {
  const timestamp = "2026-08-24T00:00:00.000Z";
  return {
    id: "page-1",
    name: "001.png",
    imagePath,
    dataUrl: "",
    width: 3,
    height: 2,
    blocks: [],
    analysisStatus: "completed",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

async function makeTempDir(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "mgt-inpaint-mask-"));
  tempDirs.push(path);
  return path;
}

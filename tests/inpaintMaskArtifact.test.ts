import { afterEach, describe, expect, it, vi } from "vitest";
import * as raster from "../src/main/runtimeSupport/nativeRaster";
import {
  readRgbaPng,
  tryReadMaskPng,
  tryWriteMaskPng,
  writeRgbaPng,
  writeWhiteRgbaPng,
} from "../src/main/runtimeSupport/rasterPng";
import { deflateSync, inflateSync } from "node:zlib";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { makePngChunk, makePngImage } from "./helpers/imageFixtures";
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
  vi.restoreAllMocks();
  await Promise.all(
    tempDirs
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

it("matches every byte of pngjs white canvases including single-pixel filter ties", () => {
  for (const [width, height] of [
    [1, 1],
    [1, 73],
    [91, 1],
    [2, 2],
    [177, 33],
    [224, 896],
    [832, 256],
  ]) {
    const image = new PNG({ width, height });
    image.data.fill(255);
    expect(writeWhiteRgbaPng(width, height).equals(PNG.sync.write(image))).toBe(
      true,
    );
  }
});

it("rejects empty, fractional and oversized white canvases before allocation", () => {
  for (const [width, height] of [
    [Number.NaN, 1],
    [3, 1.5],
    [0, 6],
    [6, 0],
    [-2, 1],
    [Number.MAX_SAFE_INTEGER, 1],
  ])
    expect(() => writeWhiteRgbaPng(width, height)).toThrow(RangeError);
});

it("propagates compression failure and builds the next white canvas independently", async () => {
  const failure = new Error("deflate failed");
  vi.resetModules();
  vi.doMock("node:zlib", async (original) => {
    const zlib = await original<typeof import("node:zlib")>();
    return {
      ...zlib,
      deflateSync: vi.fn(zlib.deflateSync).mockImplementationOnce(() => {
        throw failure;
      }),
    };
  });
  try {
    const codec = await import("../src/main/runtimeSupport/rasterPng");
    expect(() => codec.writeWhiteRgbaPng(21, 7)).toThrow(failure);
    const next = PNG.sync.read(codec.writeWhiteRgbaPng(7, 21));
    expect(next).toMatchObject({ width: 7, height: 21 });
    expect(next.data.every((channel) => channel === 255)).toBe(true);
  } finally {
    vi.doUnmock("node:zlib");
    vi.resetModules();
  }
});

it.each([3, 9])(
  "retains straight RGBA, invisible colors and gAMA bytes at compression level %i",
  (level) => {
    const width = 159,
      height = 121;
    const image = new PNG({ width, height });
    for (let i = 0; i < image.data.length; i++)
      image.data[i] = (i * 107 + (i >>> 5)) & 255;
    const expected = PNG.sync.write(image, { deflateLevel: level });
    const rows = inflateSync(expected.subarray(41, expected.length - 16));
    const filter = vi
      .spyOn(raster, "filterRgbaScanlines")
      .mockReturnValueOnce(rows)
      .mockReturnValue(undefined);
    expect(writeRgbaPng(image, level).equals(expected)).toBe(true);
    expect(filter.mock.calls[0][0]).toBe(image.data);
    expect(filter.mock.calls[0][1]).toBe(width);
    expect(writeRgbaPng(image, level).equals(expected)).toBe(true);
    if (level === 9) expect(writeRgbaPng(image).equals(expected)).toBe(true);
    filter.mockClear();
    image.gamma = 0.45455;
    const tagged = PNG.sync.write(image, { deflateLevel: level });
    expect(writeRgbaPng(image, level).equals(tagged)).toBe(true);
    expect(tagged.includes(Buffer.from("gAMA"))).toBe(true);
    expect(filter).not.toHaveBeenCalled();
  },
);

it.each([2, 6] as const)(
  "preserves the complete pngjs result for color type %i in one or several IDAT chunks",
  (colorType) => {
    const image = new PNG({ width: 135, height: 128 });
    for (let i = 0; i < image.data.length; i++)
      image.data[i] = i % 4 === 3 && i % 7 === 0 ? 0 : (97 * i + 51) % 256;
    const bytes = PNG.sync.write(image, { colorType, filterType: 4 });
    const payload = bytes.subarray(41, -16);
    const split = Buffer.concat([
      bytes.subarray(0, 33),
      makePngChunk("IDAT", payload.subarray(0, 7)),
      makePngChunk("IDAT", payload.subarray(7)),
      bytes.subarray(-12),
    ]);
    const expected = PNG.sync.read(bytes);
    expect(PNG.sync.read(split)).toEqual(expected);
    const portable = vi.spyOn(PNG.sync, "read");
    const native = vi
      .spyOn(raster, "unfilterColorScanlines")
      .mockImplementation((w, h, c, read) => {
        expect([w, h, c]).toEqual([135, 128, expected.bpp]);
        const rows = inflateSync(payload);
        expect(read(rows.length)).toEqual(rows);
        return Buffer.from(expected.data);
      });
    for (const input of [bytes, split]) {
      const saved = Buffer.from(input);
      expect(readRgbaPng(input)).toEqual(expected);
      expect(input.equals(saved)).toBe(true);
    }
    expect(native).toHaveBeenCalledTimes(2);
    expect(portable).not.toHaveBeenCalled();
  },
);

it("leaves tagged PNGs and shared inputs with the ordinary decoder", () => {
  const image = new PNG({ width: 128, height: 128, fill: true });
  const plain = PNG.sync.write(image);
  const shared = Buffer.from(new SharedArrayBuffer(plain.length));
  plain.copy(shared);
  image.gamma = 0.45455;
  const tagged = PNG.sync.write(image);
  const decode = vi.spyOn(raster, "unfilterColorScanlines");
  expect(readRgbaPng(shared)).toEqual(PNG.sync.read(plain));
  expect(readRgbaPng(tagged)).toEqual(PNG.sync.read(tagged));
  expect(() => readRgbaPng(Buffer.alloc(6))).toThrow();
  expect(decode).not.toHaveBeenCalled();
});

function colorPng(
  chunks: Buffer[],
  colorType = 6,
  depth = 8,
  interlace = 0,
  width = 1,
  height = 1,
) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = colorType;
  header[12] = interlace;
  return Buffer.concat([
    makePngImage(1, 1).subarray(0, 8),
    makePngChunk("IHDR", header),
    ...chunks,
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pixelChunk(samples: number[]) {
  return makePngChunk("IDAT", deflateSync(Buffer.from(samples)));
}

it("leaves palette, transparency, interlace, 16-bit and color metadata with pngjs", () => {
  const pixel = pixelChunk([0, 11, 22, 33, 0]);
  const inputs = [
    colorPng(
      [
        makePngChunk("PLTE", Buffer.from([11, 22, 33, 44, 55, 66])),
        makePngChunk("tRNS", Buffer.from([255, 87])),
        pixelChunk([0, 128]),
      ],
      3,
      1,
    ),
    colorPng(
      [
        makePngChunk("tRNS", Buffer.from([0, 11, 0, 22, 0, 33])),
        pixelChunk([0, 11, 22, 33]),
      ],
      2,
    ),
    colorPng(
      [
        pixelChunk([
          0, 1, 2, 3, 4, 0, 5, 6, 7, 8, 0, 9, 10, 11, 12, 13, 14, 15, 16,
        ]),
      ],
      6,
      8,
      1,
      2,
      2,
    ),
    colorPng([pixelChunk([0, 91, 64, 229, 8, 255, 0, 5, 9])], 6, 16),
    colorPng([makePngChunk("gAMA", Buffer.from([0, 0, 177, 143])), pixel]),
    colorPng([makePngChunk("sRGB", Buffer.from([0])), pixel]),
    colorPng([pixel, makePngChunk("tEXt", Buffer.from("name\0label"))]),
  ];
  const expected = inputs.map((bytes) => PNG.sync.read(bytes));
  expect(expected[0].data).toEqual(Buffer.from([44, 55, 66, 87]));
  expect(expected[1].data[3]).toBe(0);
  expect(expected[2].interlace).toBe(true);
  expect(expected[3].depth).toBe(16);
  expect(expected[4].gamma).toBe(0.45455);
  const ordinary = vi.spyOn(PNG.sync, "read");
  const native = vi.spyOn(raster, "unfilterColorScanlines");
  for (const [i, bytes] of inputs.entries()) {
    expect(readRgbaPng(bytes)).toEqual(expected[i]);
  }
  expect(ordinary).toHaveBeenCalledTimes(inputs.length);
  expect(native).not.toHaveBeenCalled();
});

it.each([0, 2, 6] as const)(
  "restores each grayscale, RGB or RGBA filter exactly without a native library (color type %i)",
  (colorType) => {
    const native = vi
      .spyOn(raster, "unfilterColorScanlines")
      .mockReturnValue(undefined);
    for (const [width, height] of [
      [1, 1],
      [1, 13],
      [51, 1],
      [39, 53],
      [130, 129],
    ]) {
      const image = new PNG({ width, height });
      for (let i = 0; i < image.data.length; i++) {
        image.data[i] =
          i % 4 === 3 && i % 5 === 0 ? 0 : (i * 79 + ((i * i) >> 3)) & 255;
      }
      for (const filterType of [-1, 0, 1, 2, 3, 4] as const) {
        const bytes = PNG.sync.write(image, { colorType, filterType });
        const saved = Buffer.from(bytes);
        const actual = readRgbaPng(bytes);
        const expected = PNG.sync.read(saved);
        expect(actual.data.equals(expected.data)).toBe(true);
        expect({ ...actual, data: null }).toEqual({ ...expected, data: null });
        expect(bytes.equals(saved)).toBe(true);
      }
    }
    expect(native).toHaveBeenCalledTimes(colorType === 0 ? 0 : 30);
  },
);

it("does not pass corrupt CRCs or broken compressed data to the color kernel", () => {
  const plain = PNG.sync.write(
    new PNG({ width: 128, height: 128, fill: true }),
  );
  const broken = Buffer.from(plain);
  broken[broken.length - 13] ^= 1;
  const malformed = Buffer.concat([
    plain.subarray(0, 33),
    makePngChunk("IDAT", Buffer.from([1, 2, 3])),
    plain.subarray(-12),
  ]);
  const short = colorPng([pixelChunk([0, 1, 2, 3])]);
  const excess = colorPng([pixelChunk([0, 1, 2, 3, 4, 5])]);
  const native = vi.spyOn(raster, "unfilterColorScanlines");
  const ordinary = vi.spyOn(PNG.sync, "read");
  expect(() => readRgbaPng(broken)).toThrow(/CRC/);
  expect(() => readRgbaPng(malformed)).toThrow();
  expect(() => readRgbaPng(short)).toThrow(/Incomplete/);
  expect(() => readRgbaPng(excess)).toThrow();
  expect(native).not.toHaveBeenCalled();
  expect(ordinary).not.toHaveBeenCalled();
});

it("refuses invalid dimensions and unknown row filters without a native library", () => {
  const native = vi
    .spyOn(raster, "unfilterColorScanlines")
    .mockReturnValue(undefined);
  const pixel = pixelChunk([0, 11, 22, 33, 44]);
  for (const [width, height] of [
    [0, 3],
    [1, 0],
    [2147483647, 3],
  ]) {
    const bytes = colorPng([pixel], 6, 8, 0, width, height);
    expect(() => readRgbaPng(bytes)).toThrow(/dimensions/);
  }
  expect(native).not.toHaveBeenCalled();
  const invalid = colorPng([pixelChunk([5, 11, 22, 33, 44])]);
  expect(() => readRgbaPng(invalid)).toThrow(/filter/);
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
  it.each([3, 9])(
    "preserves PNG bytes on the single-plane writer at level %i",
    async (level) => {
      const width = 193,
        height = 113;
      const mask = Uint8Array.from({ length: width * height }, (_, i) =>
        i % 509 < 18 ? 1 : 0,
      );
      const image = Object.assign(new PNG(), {
        width,
        height,
        data: Buffer.from(mask.map((v) => v * 255)),
      });
      const bytes = PNG.sync.write(image, {
        colorType: 0,
        inputColorType: 0,
        inputHasAlpha: false,
        bitDepth: 8,
        deflateLevel: level,
      });
      const rows = inflateSync(bytes.subarray(41, bytes.length - 16));
      const transform = vi
        .spyOn(raster, "transformMaskScanlines")
        .mockImplementation((length, w, supply, mode) => {
          expect(length).toBe(mask.length);
          expect(w).toBe(width);
          if (mode === "filter") {
            expect(supply).toBe(mask);
            return rows;
          }
          if (typeof supply !== "function")
            throw Error("inflate before checking the runtime");
          expect(Buffer.from(supply()).equals(rows)).toBe(true);
          return mask;
        });
      const saved = encodeInpaintMaskPng(mask, width, height, level);
      expect(saved.equals(bytes)).toBe(true);
      const file = join(await makeTempDir(), "saved.png");
      await writeFile(file, saved);
      expect(await loadMaskArtifact(file, width, height)).toBe(mask);
      expect(transform).toHaveBeenCalledTimes(2);
      for (const pos of [
        0,
        23,
        24,
        31,
        33,
        37,
        41,
        bytes.length - 16,
        bytes.length - 1,
      ]) {
        const broken = Buffer.from(bytes);
        broken[pos] ^= 1;
        expect(tryReadMaskPng(broken, width, height)).toBeUndefined();
      }
      expect(tryReadMaskPng(Buffer.alloc(2), width, height)).toBeUndefined();
      expect(tryReadMaskPng(bytes, width, height + 1)).toBeUndefined();
      expect(tryReadMaskPng(bytes, -1, height)).toBeUndefined();
      expect(tryWriteMaskPng(mask, width, height + 1, level)).toBeUndefined();
      expect(transform).toHaveBeenCalledTimes(2);
      transform.mockReturnValue(undefined);
      expect(
        encodeInpaintMaskPng(mask, width, height, level).equals(bytes),
      ).toBe(true);
      expect(
        Buffer.from(await loadMaskArtifact(file, width, height)).equals(mask),
      ).toBe(true);
      await expect(loadMaskArtifact(file, width + 1, height)).rejects.toThrow(
        "크기",
      );
      const damaged = Buffer.from(bytes);
      damaged[damaged.length - 16] ^= 1;
      await writeFile(file, damaged);
      await expect(loadMaskArtifact(file, width, height)).rejects.toThrow();
    },
  );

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

  it("unites repeated edits without modifying the prior artifact or the caller's selection", async () => {
    const root = await makeTempDir(),
      width = 191,
      height = 131;
    const page = { ...makePage(join(root, "pages", "001.png")), width, height };
    const old = Uint8Array.from({ length: width * height }, (_, i) =>
      i % 17 ? 0 : 1,
    );
    const added = Uint8Array.from(old, (_, i) => (i % 13 ? 0 : 128)),
      saved = added.slice();
    const first = await persistActualInpaintMask({
      page,
      mask: old,
      width,
      height,
      suffix: "first",
    });
    const merged = await persistActualInpaintMask({
      page: {
        ...page,
        inpaintMaskPath: first.path,
        maskProvenance: "retouch-updated",
      },
      mask: added,
      width,
      height,
      suffix: "second",
    });
    const check = async (path: string, expected: Uint8Array) => {
      const bytes = await loadMaskArtifact(path, width, height);
      expect(Buffer.from(bytes).equals(expected)).toBe(true);
    };
    expect(merged.provenance).toBe("retouch-updated");
    expect(Buffer.from(added).equals(saved)).toBe(true);
    await check(first.path, old);
    await check(
      merged.path,
      old.map((v, i) => Number(!!(v || saved[i]))),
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

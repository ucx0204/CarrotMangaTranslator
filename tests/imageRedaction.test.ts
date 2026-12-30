import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { PixelRect, PageSize } from "../src/shared/region";
import { tmpdir } from "node:os";
import { writeFileSync } from "node:fs";
import { PNG } from "pngjs";
import { nativeImage } from "electron";
import {
  rasterizeImageRedaction,
  flattenImageRedaction,
  projectImageRedactionCrop,
  restoreHiddenPixels,
} from "../src/main/imageRedactionPixels";
import {
  readImageRedactionState,
  saveImageRedactionPages,
  setImageRedactionEnabled,
} from "../src/main/imageRedactionStore";
import {
  imageFingerprint,
  readApprovedImageSourceSnapshot,
  requireImageRedactionReview,
  withApprovedImageRedactions,
  prepareExternalImageFile,
  registerImageRedactionCrop,
  externalImageMask,
  externalImageRegionIsHidden,
} from "../src/main/imageRedactionContext";
import type { ImageRedactionPage } from "../src/shared/imageRedaction";

// Deflate normally except when explicitly injecting damaged crop state.
vi.mock("node:zlib", async (load) => {
  const actual = await load<typeof import("node:zlib")>();
  return { ...actual, deflateSync: vi.fn(actual.deflateSync) };
});

// The native pixel/file adapter is replaced with the real PNG codec.
vi.mock("electron", async () => {
  const { readFileSync } = await import("node:fs");
  const { PNG } = await import("pngjs");
  const decode = (bytes: Buffer) => {
    const image = PNG.sync.read(bytes);
    return {
      isEmpty: () => false,
      getSize: () => ({ width: image.width, height: image.height }),
      toBitmap: () => image.data,
    };
  };
  return {
    nativeImage: {
      createFromPath: vi.fn((path: string) => decode(readFileSync(path))),
      createFromBuffer: vi.fn(decode),
      createFromBitmap: (
        data: Buffer,
        size: { width: number; height: number },
      ) => ({ toPNG: () => PNG.sync.write({ ...size, data } as PNG) }),
    },
  };
});
const roots: string[] = [];
it("restores full runs across row boundaries, including alpha, while keeping editable holes", () => {
  const pixels = 85;
  const original = Buffer.alloc(pixels * 4);
  for (let i = 0; i < original.length; i++) original[i] = (i * 107 + 43) % 256;
  const hidden = new Uint8Array(pixels);
  hidden.fill(1, 0, 8);
  hidden.fill(255, 9, 43);
  hidden.fill(17, 55);
  const working = Buffer.alloc(original.length, 88);
  const expected = Buffer.from(working);
  for (let i = 0; i < hidden.length; i++)
    if (hidden[i]) original.copy(expected, i * 4, i * 4, i * 4 + 4);
  restoreHiddenPixels(original, working, hidden);
  expect(working).toEqual(expected);
});

it("keeps the sequential pixel copy order if source and output views overlap", () => {
  const shared = Buffer.alloc(20);
  for (let i = 0; i < shared.length; i++) shared[i] = i;
  restoreHiddenPixels(
    shared.subarray(0, 16),
    shared.subarray(4),
    new Uint8Array([1, 1, 1, 0]),
  );
  expect([...shared]).toEqual([
    0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 16, 17, 18, 19,
  ]);
});

it("restores only excluded RGBA pixels with the existing native copy policy", () => {
  const original = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const working = Buffer.alloc(12, 91);
  restoreHiddenPixels(original, working);
  expect(working).toEqual(Buffer.alloc(12, 91));
  restoreHiddenPixels(original, working, new Uint8Array([0, 1, 0]));
  expect([...working]).toEqual([91, 91, 91, 91, 5, 6, 7, 8, 91, 91, 91, 91]);
  expect([...original]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "manga-redaction-test-"));
  roots.push(root);
  const path = join(root, "original.png");
  const png = new PNG({ width: 12, height: 12 });
  png.data.fill(37);
  await writeFile(path, PNG.sync.write(png));
  const page: ImageRedactionPage = {
    id: "page",
    name: "original.png",
    imagePath: path,
    width: 12,
    height: 12,
    fingerprint: await imageFingerprint(path),
    strokes: [
      {
        shape: "rectangle",
        size: 4,
        points: [
          { x: 4, y: 4 },
          { x: 8, y: 8 },
        ],
      },
    ],
  };
  return { root, page };
}
describe("manual image redaction", () => {
  it("keeps the original path when manual redaction is disabled", async () => {
    const { root, page } = await fixture();
    expect(await prepareExternalImageFile(page.imagePath, root)).toBe(
      page.imagePath,
    );
  });
  it.each(["width", "height"] as const)(
    "rejects an approved image whose %s no longer matches its mask coordinates",
    async (dimension) => {
      const { root, page } = await fixture();
      await withApprovedImageRedactions(
        [{ ...page, [dimension]: 24 }],
        async () => {
          await expect(
            prepareExternalImageFile(page.imagePath, root),
          ).rejects.toThrow("가리기 이미지 크기가 변경되었습니다.");
        },
      );
    },
  );
  it("redacts the approved bytes even when the source changes as decoding begins", async () => {
    const { root, page } = await fixture();
    const original = await readFile(page.imagePath);
    const replacement = new PNG({ width: 12, height: 12 });
    replacement.data.fill(180);
    const replacementBytes = PNG.sync.write(replacement);
    const decodePath = vi
      .mocked(nativeImage.createFromPath)
      .getMockImplementation();
    const decodeBuffer = vi
      .mocked(nativeImage.createFromBuffer)
      .getMockImplementation();
    if (!decodePath || !decodeBuffer)
      throw new Error("Missing native test decoder");
    vi.mocked(nativeImage.createFromPath).mockImplementationOnce((path) => {
      writeFileSync(page.imagePath, replacementBytes);
      return decodePath(path);
    });
    vi.mocked(nativeImage.createFromBuffer).mockImplementationOnce((bytes) => {
      writeFileSync(page.imagePath, replacementBytes);
      return decodeBuffer(bytes);
    });
    try {
      await withApprovedImageRedactions([page], async () => {
        const copy = await prepareExternalImageFile(page.imagePath, root);
        const output = PNG.sync.read(await readFile(copy));
        expect(output.data).toEqual(
          flattenImageRedaction(
            PNG.sync.read(original).data,
            rasterizeImageRedaction(page.width, page.height, page.strokes),
          ),
        );
        expect(await readFile(page.imagePath)).toEqual(replacementBytes);
      });
    } finally {
      vi.mocked(nativeImage.createFromPath)
        .mockReset()
        .mockImplementation(decodePath);
      vi.mocked(nativeImage.createFromBuffer)
        .mockReset()
        .mockImplementation(decodeBuffer);
    }
  });
  it("keeps the mask when Windows path decoding fails but the same file bytes are readable", async () => {
    const { root, page } = await fixture();
    const original = await readFile(page.imagePath);
    vi.mocked(nativeImage.createFromPath).mockReturnValueOnce({
      isEmpty: () => true,
    } as Electron.NativeImage);
    await withApprovedImageRedactions([page], async () => {
      const copy = await prepareExternalImageFile(page.imagePath, root);
      expect(nativeImage.createFromBuffer).toHaveBeenCalledWith(original);
      const result = PNG.sync.read(await readFile(copy));
      const mask = rasterizeImageRedaction(
        page.width,
        page.height,
        page.strokes,
      );
      expect(result.data).toEqual(
        flattenImageRedaction(PNG.sync.read(original).data, mask),
      );
      expect(await readFile(page.imagePath)).toEqual(original);
    });
  });
  it("stops redaction decoding when its approved job is cancelled", async () => {
    const { root, page } = await fixture();
    const controller = new AbortController();
    await withApprovedImageRedactions(
      [page],
      async () => {
        controller.abort();
        await expect(
          prepareExternalImageFile(page.imagePath, root),
        ).rejects.toThrow();
      },
      controller.signal,
    );
  });
  it("clears hidden RGB and alpha, preserving every other source byte", () => {
    const input = Buffer.alloc(10 * 10 * 4, 23);
    const mask = rasterizeImageRedaction(10, 10, [
      {
        shape: "rectangle",
        size: 2,
        points: [
          { x: 7, y: 7 },
          { x: 2, y: 2 },
        ],
      },
    ]);
    const output = flattenImageRedaction(input, mask);
    for (let pixel = 0; pixel < 100; pixel++)
      expect([...output.subarray(pixel * 4, pixel * 4 + 4)]).toEqual(
        Array(4).fill(mask[pixel] ? 255 : 23),
      );
    expect(input.every((value) => value === 23)).toBe(true);
    expect(() => flattenImageRedaction(Buffer.alloc(3), mask)).toThrow();
  });
  it.each(["round", "square"] as const)(
    "fills sparse %s strokes without gaps",
    (shape) => {
      const mask = rasterizeImageRedaction(30, 10, [
        {
          shape,
          size: 4,
          points: [
            { x: 2, y: 5 },
            { x: 28, y: 5 },
          ],
        },
      ]);
      for (let x = 2; x < 28; x++) expect(mask[5 * 30 + x]).toBe(255);
      expect(mask[0]).toBe(0);
    },
  );
  it("keeps enabled state and masks across concurrent narrow saves", async () => {
    const { root, page } = await fixture();
    expect((await readImageRedactionState(root)).enabled).toBe(false);
    await Promise.all([
      setImageRedactionEnabled(true, root),
      saveImageRedactionPages([page], root),
    ]);
    const saved = await readImageRedactionState(root);
    expect(saved).toEqual({
      enabled: true,
      pages: {
        [page.imagePath]: {
          fingerprint: page.fingerprint,
          strokes: page.strokes,
        },
      },
    });
    await writeFile(join(root, "image-redactions.json"), "broken");
    await expect(readImageRedactionState(root)).rejects.toThrow();
  });
  it("sends a flattened copy, rejects unreviewed paths and edits, and deletes only the temporary copy", async () => {
    const { root, page } = await fixture();
    await setImageRedactionEnabled(true, root);
    await expect(
      prepareExternalImageFile(page.imagePath, root),
    ).rejects.toThrow();
    const original = await readFile(page.imagePath);
    let copy = "";
    await withApprovedImageRedactions([page], async () => {
      copy = await prepareExternalImageFile(page.imagePath, root);
      expect(copy).not.toBe(page.imagePath);
      const decoded = PNG.sync.read(await readFile(copy));
      expect([
        ...decoded.data.subarray((5 * 12 + 5) * 4, (5 * 12 + 5) * 4 + 4),
      ]).toEqual([255, 255, 255, 255]);
      expect(decoded.data[0]).toBe(37);
      expect(await prepareExternalImageFile(page.imagePath, root)).toBe(copy);
      await expect(
        prepareExternalImageFile(join(root, "unreviewed.png"), root),
      ).rejects.toThrow();
      await writeFile(page.imagePath, Buffer.from("changed"));
      await expect(
        prepareExternalImageFile(page.imagePath, root),
      ).rejects.toThrow();
      await writeFile(page.imagePath, original);
    });
    await expect(readFile(copy)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(page.imagePath)).toEqual(original);
  });
  it("maps masks to resized crops and holds the whole intersecting SFX", async () => {
    const { root, page } = await fixture();
    const crop = join(root, "crop.png");
    await writeFile(crop, "crop");
    await withApprovedImageRedactions([page], async () => {
      expect(
        externalImageRegionIsHidden(page, { x: 300, y: 300, w: 400, h: 400 }),
      ).toBe(true);
      expect(
        externalImageRegionIsHidden(page, { x: 0, y: 0, w: 100, h: 100 }),
      ).toBe(false);
      await registerImageRedactionCrop(
        crop,
        page.imagePath,
        { x: 2, y: 2, w: 8, h: 8 },
        { width: 4, height: 4 },
      );
      const mask = externalImageMask(crop, 4, 4);
      expect(mask?.some(Boolean)).toBe(true);
      expect(() => externalImageMask(crop, 5, 4)).toThrow();
    });
  });
});

function referenceCropMask(
  source: Uint8Array,
  page: PageSize,
  rect: PixelRect,
  size: PageSize,
) {
  // Independent per-output-pixel policy from the original transmission path.
  const output = new Uint8Array(size.width * size.height);
  for (let y = 0; y < size.height; y++) {
    const top = Math.max(
      0,
      rect.y + Math.floor((y * rect.h) / size.height) - 3,
    );
    const bottom = Math.min(
      page.height,
      rect.y + Math.ceil(((y + 1) * rect.h) / size.height) + 3,
    );
    for (let x = 0; x < size.width; x++) {
      const left = Math.max(
        0,
        rect.x + Math.floor((x * rect.w) / size.width) - 3,
      );
      const right = Math.min(
        page.width,
        rect.x + Math.ceil(((x + 1) * rect.w) / size.width) + 3,
      );
      for (let row = top; row < bottom; row++) {
        const offset = row * page.width;
        if (source.subarray(offset + left, offset + right).some(Boolean)) {
          output[y * size.width + x] = 255;
          break;
        }
      }
    }
  }
  return output;
}

describe("approved crop masks", () => {
  it("keeps 3px on every side through non-integer resizing, one-pixel crops and edge clipping", () => {
    const page = { width: 23, height: 19 };
    const source = new Uint8Array(page.width * page.height);
    for (const [x, y, v] of [
      [0, 0, 255],
      [2, 7, 17],
      [20, 15, 1],
      [10, 16, 3],
      [22, 18, 255],
    ])
      source[y * page.width + x] = v;
    for (const rect of [
      { x: 0, y: 0, w: 23, h: 19 },
      { x: 3, y: 2, w: 16, h: 11 },
      { x: 5, y: 7, w: 1, h: 1 },
      { x: 6, y: 7, w: 1, h: 1 },
      { x: 22, y: 4, w: 1, h: 15 },
      { x: 7, y: 18, w: 16, h: 1 },
    ]) {
      for (const size of [
        { width: 1, height: 1 },
        { width: 8, height: 6 },
        { width: 47, height: 41 },
      ]) {
        const mask = projectImageRedactionCrop(source, page, rect, size);
        const expected = referenceCropMask(source, page, rect, size);
        expect(mask).toEqual(expected.some(Boolean) ? expected : null);
      }
    }
    expect(() =>
      projectImageRedactionCrop(
        source.subarray(1),
        page,
        { x: 0, y: 0, w: 23, h: 19 },
        page,
      ),
    ).toThrow();
  });
  it("keeps opaque coverage through the final run and never overwrites source bytes", () => {
    const src = Buffer.from(Array.from({ length: 84 }, (_, i) => i));
    const before = Buffer.from(src),
      expected = Buffer.from(src);
    const mask = new Uint8Array(21);
    mask.fill(1, 0, 8);
    mask.fill(12, 9, 13);
    mask.fill(255, 15);
    for (let i = 0; i < mask.length; i++)
      if (mask[i]) expected.fill(255, i * 4, i * 4 + 4);
    expect(flattenImageRedaction(src, mask)).toEqual(expected);
    expect(src).toEqual(before);
    expect(() => flattenImageRedaction(src.subarray(1), mask)).toThrow();
  });
  it("keeps empty approvals strict about identity, size, valid geometry, and transmission copies", async () => {
    const { root, page } = await fixture();
    const blank = { ...page, strokes: [] };
    const box = { x: 0, y: 0, w: 1000, h: 1000 };
    const crop = join(root, "child.png");
    const original = await readFile(page.imagePath);
    await writeFile(crop, original);
    expect(externalImageMask(page.imagePath, 12, 12)).toBeUndefined();
    expect(externalImageRegionIsHidden(blank, box)).toBe(false);
    await registerImageRedactionCrop(crop, page.imagePath, {
      x: 0,
      y: 0,
      w: 12,
      h: 12,
    });
    await withApprovedImageRedactions([blank], async () => {
      expect(externalImageRegionIsHidden(blank, box)).toBe(false);
      expect(() =>
        externalImageRegionIsHidden({ ...blank, width: 13 }, box),
      ).toThrow();
      expect(() => externalImageMask(crop, 12, 12)).toThrow();
      await expect(
        registerImageRedactionCrop(crop, page.imagePath, {
          x: 0,
          y: 0,
          w: 12,
          h: 13,
        }),
      ).rejects.toThrow();
      await expect(
        registerImageRedactionCrop(
          crop,
          page.imagePath,
          { x: 0, y: 0, w: 12, h: 12 },
          { width: 0, height: 12 },
        ),
      ).rejects.toThrow();
      expect(() => externalImageMask(crop, 12, 12)).toThrow();
      await registerImageRedactionCrop(crop, page.imagePath, {
        x: 0,
        y: 0,
        w: 12,
        h: 12,
      });
      expect(externalImageMask(crop, 12, 12)).toEqual(new Uint8Array(144));
      const copy = await prepareExternalImageFile(crop, root);
      expect(copy).not.toBe(crop);
      expect(PNG.sync.read(await readFile(copy)).data).toEqual(
        PNG.sync.read(original).data,
      );
      await writeFile(crop, "changed");
      await expect(prepareExternalImageFile(crop, root)).rejects.toThrow(
        "변경",
      );
    });
    await withApprovedImageRedactions(
      [{ ...blank, width: 200000 }],
      async () => {
        expect(() => externalImageMask(page.imagePath, 200000, 12)).toThrow();
      },
    );
  });
  it("keeps the approved original and nested crops private when a mask consumer edits its own copy", async () => {
    const { root, page } = await fixture();
    const crop = join(root, "expanded.png"),
      nested = join(root, "nested.png");
    const image = new PNG({ width: 257, height: 256 });
    image.data.fill(73);
    const encoded = PNG.sync.write(image);
    await writeFile(crop, encoded);
    await writeFile(nested, "nested");
    const rect = { x: 0, y: 0, w: 12, h: 12 };
    const size = { width: image.width, height: image.height };
    const approved = rasterizeImageRedaction(12, 12, page.strokes);
    const expected = referenceCropMask(approved, page, rect, size);
    await withApprovedImageRedactions([page], async () => {
      externalImageMask(page.imagePath, 12, 12)?.fill(0);
      expect(
        externalImageRegionIsHidden(page, { x: 300, y: 300, w: 400, h: 400 }),
      ).toBe(true);
      await registerImageRedactionCrop(crop, page.imagePath, rect, size);
      const mask = externalImageMask(crop, size.width, size.height);
      expect(mask?.every((v, i) => v === expected[i])).toBe(true);
      mask?.fill(0);
      const nestedSize = { width: 13, height: 11 };
      const childRect = { x: 0, y: 0, w: size.width, h: size.height };
      await registerImageRedactionCrop(nested, crop, childRect, nestedSize);
      expect(externalImageMask(nested, 13, 11)).toEqual(
        referenceCropMask(expected, size, childRect, nestedSize),
      );
      const copy = await prepareExternalImageFile(crop, root);
      const result = PNG.sync.read(await readFile(copy));
      expect(
        result.data.equals(flattenImageRedaction(image.data, expected)),
      ).toBe(true);
    });
    expect((await readFile(crop)).equals(encoded)).toBe(true);
  });
  it("rejects missing approval data and damaged compressed masks before making any external copy", async () => {
    const { root, page } = await fixture();
    const crop = join(root, "protected.png");
    const image = new PNG({ width: 256, height: 256 });
    image.data.fill(48);
    await writeFile(crop, PNG.sync.write(image));
    const lost = { ...page };
    Reflect.deleteProperty(lost, "strokes");
    await withApprovedImageRedactions([lost], async () => {
      await expect(
        prepareExternalImageFile(page.imagePath, root),
      ).rejects.toThrow("가리기");
    });
    const empty = deflateSync(new Uint8Array(65536));
    const broken = Buffer.from(empty);
    broken[broken.length - 1] ^= 1;
    for (const bad of [broken, deflateSync(new Uint8Array(17))]) {
      await withApprovedImageRedactions([page], async () => {
        vi.mocked(deflateSync).mockReturnValueOnce(bad);
        await registerImageRedactionCrop(
          crop,
          page.imagePath,
          { x: 0, y: 0, w: 12, h: 12 },
          { width: 256, height: 256 },
        );
        expect(() => externalImageMask(crop, 256, 256)).toThrow();
        await expect(prepareExternalImageFile(crop, root)).rejects.toThrow();
      });
    }
    await expect(
      readdir(join(root, "external-image-copies")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("image approval lifetime", () => {
  it.each(["complete", "fail"] as const)(
    "revokes reads, registrations and inherited callbacks when a request ends (%s)",
    async (outcome) => {
      const { root, page } = await fixture();
      const crop = join(root, "crop.png");
      await writeFile(crop, await readFile(page.imagePath));
      const rect = { x: 0, y: 0, w: 12, h: 12 };
      let resume!: () => void;
      const gate = new Promise<void>((resolve) => {
        resume = resolve;
      });
      let pending!: Promise<PromiseSettledResult<unknown>[]>;
      let delayed!: Promise<PromiseSettledResult<unknown>[]>;
      const run = withApprovedImageRedactions([page], async () => {
        pending = Promise.allSettled([
          registerImageRedactionCrop(crop, page.imagePath, rect),
          readApprovedImageSourceSnapshot(page.imagePath),
        ]);
        delayed = gate.then(() =>
          Promise.allSettled([
            requireImageRedactionReview(root),
            readApprovedImageSourceSnapshot(page.imagePath),
            prepareExternalImageFile(crop, root),
            registerImageRedactionCrop(crop, page.imagePath, rect),
          ]),
        );
        if (outcome === "fail") throw new Error("stopped");
      });
      if (outcome === "fail") await expect(run).rejects.toThrow("stopped");
      else await run;
      resume();
      for (const result of [...(await pending), ...(await delayed)]) {
        expect(result).toMatchObject({
          status: "rejected",
          reason: expect.objectContaining({
            message: expect.stringContaining("종료"),
          }),
        });
      }
      expect(
        await readApprovedImageSourceSnapshot(page.imagePath),
      ).toBeUndefined();
    },
  );
  it("cleans each prepared copy when a crop path is reused, even after cancellation", async () => {
    const { root, page } = await fixture();
    const crop = join(root, "same.png");
    const original = await readFile(page.imagePath);
    await writeFile(crop, original);
    const controller = new AbortController();
    const copies = new Set<string>();
    await withApprovedImageRedactions(
      [page],
      async () => {
        for (let i = 0; i < 2; i++) {
          await registerImageRedactionCrop(crop, page.imagePath, {
            x: 0,
            y: 0,
            w: 12,
            h: 12,
          });
          const copy = await prepareExternalImageFile(crop, root);
          copies.add(copy);
          expect(copy).toBe(await prepareExternalImageFile(crop, root));
          expect(
            PNG.sync.read(await readFile(copy)).data[4 * (6 * 12 + 5)],
          ).toBe(255);
        }
        const inflight = readApprovedImageSourceSnapshot(crop);
        controller.abort(new Error("cancelled"));
        await expect(inflight).rejects.toThrow("cancelled");
        await expect(prepareExternalImageFile(crop, root)).rejects.toThrow(
          "cancelled",
        );
      },
      controller.signal,
    );
    expect(copies.size).toBe(2);
    expect(await readdir(join(root, "external-image-copies"))).toEqual([]);
    expect(await readFile(page.imagePath)).toEqual(original);
    expect(await readFile(crop)).toEqual(original);
  });
});

import {
  recordCompositeChanges,
  unchangedMargin,
  protectUnowned,
  narrowToCondition,
} from "../src/main/inpainting/fluxChangeStats";
import { paperScene, plane } from "./fixtures/dialoguePaper";
import { levelWhitePaper } from "../src/main/inpainting/dialogueWhitePaper";
import { contourEnds } from "../src/main/inpainting/dialogueContourTrace";
import { nativeImage } from "electron";
import { withNativeCropStencil } from "../src/main/inpainting/fluxCropIO";
import {
  retainedRim,
  visibleGuide,
} from "../src/main/inpainting/ideogramCaptionResidue";
import { copiedSound } from "../src/main/inpainting/qwenVerifiedEdit";
import { expect, it } from "vitest";
import { deepStrictEqual } from "node:assert/strict";
import { PNG } from "pngjs";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import { encodePageBitmap } from "../src/main/runtimeSupport/nativeImagePng";
import {
  readRgbaPng,
  tryWritePagePng,
} from "../src/main/runtimeSupport/rasterPng";
import { compare, useRuntime } from "./nativeRasterCompare.fixture";

export function verifyPageStages() {
  it("preserves subpixel tangents and the decision to abstain on crowded axes", () => {
    const width = 246,
      height = 227,
      box = { x: 16, y: 18, w: 207, h: 177 };
    const page = Buffer.alloc(4 * width * height, 255);
    const put = (x: number, y: number, shade: number) => {
      const p = 4 * (y * width + x);
      page.fill(shade, p, p + 3);
    };
    for (let i = 0; i < 122; i++) {
      const edge = 23 + i * 0.31,
        y = Math.floor(edge);
      put(i + 39, y, 7 + Math.round((edge - y) * 108));
      put(i + 39, y + 1, 1);
      put(i + 39, y + 2, 128 - Math.round((edge - y) * 110));
      put(180, i + 25, 0);
      put(179, i + 25, 61);
    }
    const run = () =>
      [false, true, "local" as const].map((tips) =>
        contourEnds(page, { width, height }, box, 18, tips),
      );
    const result = compare(["contourTips"], run);
    expect(result[0].length).toBeGreaterThanOrEqual(4);
    page.fill(255);
    for (let y = 6; y < 210; y += 5)
      for (let x = 22; x < 190; x++) put(x, y, 0);
    expect(compare(["contourTips"], run)).toEqual([[], [], []]);
  });

  it("keeps only proven white substrate, including one measured dip, and leaves protected neighbours alone", () => {
    const word = { x: 75, y: 80, w: 88, h: 100 };
    const { page, b, bitmap, paint, width, height, segmentation } =
      paperScene(word);
    const changed = new Uint8Array(width * height),
      protectedMask = changed.slice();
    const owner = plane(word),
      measured = plane({ x: 47, y: 61, w: 141, h: 170 });
    paint(97, 94, 18, 59, 6);
    paint(118, 102, 1, 1, 248);
    const sample = (reject: boolean) => {
      const result = Buffer.from(bitmap);
      for (let y = 94; y < 153; y++)
        for (let x = 97; x <= 118; x++) {
          const i = y * width + x;
          result.fill(
            x === 118 && y >= 101 && y <= 103 ? 242 : 248,
            4 * i,
            4 * i + 3,
          );
          changed[i] = 1;
        }
      const first = 94 * width + 97;
      protectedMask[first] = 1;
      if (reject) result[4 * (first + 5)] = 201;
      levelWhitePaper({
        page,
        block: b,
        owner,
        measured,
        changed,
        protectedMask,
        original: bitmap,
        result,
        segmentation,
        active: [b.id],
      });
      return [
        result[4 * first],
        result[4 * (first + 1)],
        result[4 * (102 * width + 118)],
      ];
    };
    const run = () => [sample(false), sample(true)];
    const expected = compare(["whiteEdges"], run);
    expect(expected).toEqual([
      [248, 255, 255],
      [248, 248, 242],
    ]);
    const legacy = useRuntime({ paperFringe: acquireRaster()?.paperFringe });
    try {
      expect(compare(["paperFringe"], run)).toEqual(expected);
    } finally {
      legacy.mockRestore();
    }
  });

  it("scores copied print and lettering outside the bubble consistently", () => {
    const width = 141,
      height = 135,
      n = width * height;
    const original = Buffer.alloc(4 * n, 255);
    for (let i = 0; i < n; i++)
      if (i % 6 < 3) original.fill(28, 4 * i, 4 * i + 3);
    const source = nativeImage.createFromBitmap(original, { width, height }),
      owner = new Uint8Array(n).fill(255);
    const wide = withNativeCropStencil(
      { width, height, source, original },
      owner.slice(),
    );
    const narrow = {
      ...wide,
      stencil: Uint8Array.from(owner, (_, i) => Number(i > n / 2)),
    };
    const changed = Buffer.from(original);
    changed.fill(32, 0, 3);
    const plain = Buffer.alloc(4 * n, 255),
      filled = Buffer.alloc(4 * n, Buffer.from([153, 153, 153, 255]));
    expect(
      compare(["copiedSound", "visibleGuide", "retainedRim"], () => [
        copiedSound(wide, original, owner),
        copiedSound(wide, changed, owner),
        copiedSound(wide, plain, owner),
        visibleGuide(wide, filled),
        visibleGuide(wide, plain),
        retainedRim(narrow, owner, changed),
        retainedRim(narrow, owner, plain),
      ]),
    ).toEqual(["unchanged", "copied", false, true, false, true, false]);
  });
  it("limits paper repairs to their owners and includes the alpha byte in actual changes", () => {
    const width = 35,
      n = width * 47,
      original = Buffer.alloc(4 * n, 66);
    const owner = new Uint8Array(n).fill(255, 4, n - 3);
    const stencil = new Uint8Array(n).fill(1, (n / 3) | 0, ((n * 2) / 3) | 0);
    const stats = compare(
      ["recordChanges", "unchangedMargin", "protectCrop", "narrowPaper"],
      () => {
        const bitmap = Buffer.from(original);
        bitmap[3]++;
        bitmap[105] += 3;
        bitmap[4 * n - 1]--;
        const changed = new Uint8Array(n);
        recordCompositeChanges(changed, original, bitmap, width);
        protectUnowned(width, original, owner, bitmap);
        const active = unchangedMargin(width, original, owner, bitmap, stencil);
        const inputs = { width, original, stencil };
        const accepted = narrowToCondition(inputs, owner, bitmap);
        const altered = Buffer.from(bitmap);
        altered[24] = 255;
        expect(narrowToCondition(inputs, owner, altered)).toBeUndefined();
        return { changed, accepted, active };
      },
    );
    expect(stats.changed[0]).toBe(1);
    expect(stats.changed.at(-1)).toBe(1);
    expect(stats.active?.[26]).toBe(255);
    expect(stats.accepted?.equals(original)).toBe(true);
    const tiny = {
      width: 8,
      height: 8,
      original: Buffer.alloc(256),
      stencil: new Uint8Array(64),
    };
    expect(narrowToCondition(tiny, tiny.stencil, tiny.original)).toBe(
      tiny.original,
    );
    expect(
      unchangedMargin(
        8,
        tiny.original,
        tiny.stencil,
        tiny.original,
        tiny.stencil,
      ),
    ).toBeUndefined();
    const small = withNativeCropStencil(
      {
        ...tiny,
        source: nativeImage.createFromBitmap(tiny.original, {
          width: 8,
          height: 8,
        }),
      },
      tiny.stencil,
    );
    expect(visibleGuide(small, tiny.original)).toBe(false);
    expect(retainedRim(small, tiny.stencil, tiny.original)).toBe(false);
  });

  it("records single-level differences without erasing a prior partial mask", () => {
    const api = acquireRaster(),
      n = 35 * 47,
      origin = Buffer.alloc(4 * n, 66),
      after = Buffer.from(origin);
    const mask = new Uint8Array(n);
    const expected = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (i % 11 === 0) mask[i] = 128;
      if (i % 13 === 0 || i === n - 1) after[4 * i + (i % 4)]++;
      expected[i] = mask[i] || Number(i % 13 === 0 || i === n - 1);
    }
    expect(api?.recordChanges?.(35, origin, after, mask)).toBe(1);
    deepStrictEqual(mask, expected);
    const allowed = new Uint8Array(n).fill(1, 10, n - 1),
      guard = mask.slice();
    expect(api?.restrictOwner?.(35, new Uint8Array(n), allowed, guard)).toBe(1);
    expect(api?.widerOwner?.(35, mask, guard)).toBe(0);
    expect(api?.protectCrop?.(35, origin, guard, after)).toBe(1);
    expect(after[0]).toBe(66);
    expect(after.at(-1)).toBe(66);
    const copy = Buffer.from(after),
      trim = new Uint8Array(n);
    expect(api?.unchangedMargin?.(35, origin, copy, allowed, guard, trim)).toBe(
      1,
    );
    expect(trim.every((v, i) => v === Number(!!(allowed[i] && guard[i])))).toBe(
      true,
    );
    expect(api?.narrowPaper?.(35, origin, mask, new Uint8Array(n), copy)).toBe(
      1,
    );
    expect(copy.equals(origin)).toBe(true);
  });
  it("keeps exact grayscale, a single tinted pixel, and the transparency fallback", async () => {
    const size = { width: 181, height: 147 };
    const page = new PNG(size);
    const data = page.data;
    for (let i = 0; i < data.length; i += 4) {
      data.fill(((i * 77) ^ (i >>> 6)) & 255, i, i + 3);
      data[i + 3] = 255;
    }
    const bgra = Buffer.from(data);
    for (const type of [0, 2]) {
      if (type === 2) {
        data[data.length - 4] ^= 1;
        bgra[bgra.length - 2] ^= 1;
      }
      const before = Buffer.from(bgra);
      const bytes = await encodePageBitmap(bgra, size, () => "page");
      const png = PNG.sync.read(bytes);
      expect(png.colorType).toBe(type);
      expect(png.data.equals(data)).toBe(true);
      expect(bgra.equals(before)).toBe(true);
      deepStrictEqual(readRgbaPng(bytes), png);
      if (type === 0) compare(["grayRgba"], () => readRgbaPng(bytes));
    }
    bgra[bgra.length - 1] = 254;
    expect(
      await tryWritePagePng(bgra, size.width, size.height),
    ).toBeUndefined();
    const bytes = await encodePageBitmap(bgra, size, () => "alpha");
    expect(PNG.sync.read(bytes).data.at(-1)).toBe(254);
  });
  it("refuses incompatible colour layouts and overlapping row writes", () => {
    const runtime = acquireRaster();
    const src = Buffer.alloc(4 * 40, 255),
      rows = Buffer.alloc(44);
    expect(runtime?.pageChannels?.(10, src)).toBe(1);
    expect(runtime?.pageChannels?.(11, src)).toBeUndefined();
    expect(runtime?.pageChannels?.(10, src.subarray(1))).toBeUndefined();
    expect(
      runtime?.pageScanlines?.(10, src, src.subarray(0, 44)),
    ).toBeUndefined();
    expect(runtime?.pageScanlines?.(10, src, rows)).toBe(1);
    src[src.length - 2] = 254;
    expect(runtime?.pageScanlines?.(10, src, rows)).toBeUndefined();
    const frame = Buffer.alloc(160, 7);
    rows[11] = 5;
    expect(runtime?.grayRgba?.(10, rows, frame)).toBeUndefined();
    expect(frame.every((v) => v === 7)).toBe(true);
  });
}

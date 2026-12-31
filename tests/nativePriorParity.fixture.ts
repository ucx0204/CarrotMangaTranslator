import { prepareOpaqueCropInputs } from "../src/main/inpainting/fluxCropIO";
import { it, expect } from "vitest";
import { compare } from "./nativeRasterCompare.fixture";
import {
  priorTensors,
  priorBitmap,
  jacketTensor,
  jacketLines,
} from "../src/main/inpainting/qwenFloatPixels";
import { survivingJacketLines } from "../src/main/inpainting/qwenJacketVerifier";
import {
  applyPriorMask,
  packPriorMask,
  tryPriorGraph,
  tryFrameSolidMask,
  compactJacket,
} from "../src/main/runtimeSupport/nativeModelFrame";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";

const dims = [1, 3, 512, 512];
function artwork(width: number, height: number, edge: number) {
  const image = Buffer.alloc(width * height * 4);
  const mask = Buffer.alloc(image.length);
  for (let i = 0; i < width * height; i++) {
    image[i * 4] = i % 253;
    image[i * 4 + 1] = (i * 29) % 255;
    image[i * 4 + 2] = (i * 31) % 256;
    image[i * 4 + 3] = i % 251;
    mask[i * 4] = Math.floor(i / width) === edge ? (i % 3 === 0 ? 9 : 255) : 8;
  }
  const bitmap = Buffer.from(image);
  packPriorMask(width, bitmap, mask);
  const [rgb, holes] = priorTensors({ width, height, bitmap });
  const restored = Buffer.from(priorBitmap(rgb.data, dims, { width, height }));
  const blended = Buffer.from(image);
  applyPriorMask(width, mask, restored, blended);
  return {
    rgb: Buffer.from(rgb.data.buffer),
    holes: Buffer.from(holes.data.buffer),
    blended,
    restored,
    bitmap,
  };
}

export function verifyPriorStages() {
  it("keeps separately owned source pixels and skips an intermediate native mask image", async () => {
    const width = 113,
      height = 60;
    const localMask = new Uint8Array(width * height);
    localMask[width + 3] = 127;
    const bitmap = Buffer.alloc(width * height * 4, 255);
    bitmap[0] = 30;
    const crop = await prepareOpaqueCropInputs(
      {
        paddedBounds: { x: 1, y: 4, w: width, h: height },
        processSize: { width, height },
        localMask,
      },
      bitmap,
    );
    expect(crop?.inkBounds).toEqual({ x: 3, y: 1, w: 1, h: 1 });
    localMask.fill(0);
    bitmap.fill(0);
    expect(crop?.stencil[width + 3]).toBe(255);
    expect(crop?.original[0]).toBe(30);
  });

  it("transports BGR and coverage without changing reflected or replicated edge inputs", () => {
    for (const [w, h, row] of [
      [1, 1, 0],
      [8, 97, 46],
      [169, 40, 39],
      [511, 121, 0],
      [512, 512, 350],
    ]) {
      const { restored } = compare(
        ["priorPack", "priorTensors", "priorCrop", "priorApply"],
        () => artwork(w, h, row),
      );
      expect(restored.length).toBe(w * h * 4);
    }
  });

  it("checks padded pixels and preserves double precision at fractional byte boundaries", () => {
    const data = new Float32Array(3 * 512 * 512);
    for (let i = 0; i < data.length; i++) data[i] = ((i % 261) - 2.5) / 255;
    compare(["priorCrop"], () =>
      priorBitmap(data, dims, { width: 103, height: 41 }),
    );
    data[0] = Number.NaN;
    expect(() => priorBitmap(data, dims, { width: 1, height: 1 })).toThrow(
      "출력값",
    );
    expect(() =>
      priorBitmap(data.subarray(1), dims, { width: 1, height: 1 }),
    ).toThrow("출력 크기");
    expect(tryPriorGraph(207482607, Buffer.alloc(100))).toBeUndefined();
    const header = Buffer.alloc(3489071);
    header.set(
      Buffer.from("080812077079746f7263681a05322e372e303ad4ddf762", "hex"),
    );
    expect(
      acquireRaster()?.priorGraph?.(
        207482607,
        header,
        Buffer.alloc(header.length),
      ),
    ).toBeUndefined();
  });

  it("sends just one plane for neutral artwork and refuses even a last coloured pixel", () => {
    const width = 127,
      height = 41;
    const gray = Uint8Array.from({ length: width * height }, (_, i) => i % 256);
    const bitmap = Buffer.alloc(gray.length * 4, 255);
    for (let i = 0; i < gray.length; i++)
      bitmap.fill(gray[i], i * 4, i * 4 + 3);
    const compact = compactJacket(width, bitmap);
    expect(compact).toEqual(gray);
    const channels = compare(["jacketPlanes"], () =>
      jacketTensor({ width, height, bitmap: compact }),
    );
    expect(channels).toEqual(jacketTensor({ width, height, bitmap }));
    bitmap[bitmap.length - 2] ^= 1;
    expect(compactJacket(width, bitmap)).toBe(bitmap);
  });
  it("converts any nonzero native-sized mask into a separate 0/255 byte plane and exact half-open bounds", () => {
    const mask = new Uint8Array(13 * 7);
    expect(tryFrameSolidMask(13, mask)?.inkBounds).toBeNull();
    mask[18] = 1;
    mask[84] = 130;
    mask[27] = 127;
    const before = mask.slice();
    const result = tryFrameSolidMask(13, mask);
    expect(result?.stencil).toEqual(mask.map((x) => (x ? 255 : 0)));
    expect(result?.inkBounds).toEqual({ x: 1, y: 1, w: 6, h: 6 });
    expect(mask).toEqual(before);
    expect(tryFrameSolidMask(4, mask)).toBeUndefined();
  });
  it("keeps exact channel values and returns the same small line boxes in descending area order", () => {
    const width = 124,
      height = 81;
    const bitmap = Uint8Array.from(
      { length: width * height * 4 },
      (_, i) => (i + Math.floor(i / 13)) % 256,
    );
    const data = new Float32Array(width * height);
    const target = { width: 341, height: 131 };
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if ((x < 8 && y < 8) || (x >= 8 && x < 14 && y >= 8 && y < 17))
          data[y * width + x] = 0.92;
        if (
          x > 54 &&
          x < 85 &&
          y > 20 &&
          y < 67 &&
          (x % 7 === 0 || y % 5 === 0)
        )
          data[y * width + x] = 0.76;
        if (x >= 100 && y >= 60) data[y * width + x] = 0.44;
      }
    }
    data[6 * width + 8] = 0.15;
    const lines = compare(["jacketPlanes", "jacketLines"], () => ({
      tensor: jacketTensor({ bitmap, width, height }),
      lines: jacketLines(data, [1, 1, height, width], target),
    })).lines;
    expect(lines).toHaveLength(2);
    const mask = new Uint8Array(target.width * target.height);
    mask.fill(255, 0, 35 * target.width);
    const extra = { x: 293, y: 92, w: 25, h: 36 };
    const residual = compare(["jacketSurvivors"], () =>
      survivingJacketLines(
        lines,
        [...lines, extra],
        mask,
        target.width,
        target.height,
      ),
    );
    expect(residual[0]).toBe(1);
    expect(residual.at(-1)).toBe(0);
    expect(jacketLines(Float32Array.of(NaN), [1, 1, 1, 1], target)).toEqual([]);
  });
}

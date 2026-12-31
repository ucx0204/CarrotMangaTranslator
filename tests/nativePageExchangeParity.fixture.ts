import { registerTypesettingPatch } from "../src/main/pipeline/codexTypesettingRegistration";
import { type CodexPageRegion } from "../src/shared/codexTypesettingTypes";
import { CodexEraseMaskError } from "../src/shared/codexTypesettingMask";
import {
  tryBackgroundWeights,
  tryRegistrationReport,
  tryRepairTone,
  tryRepairOpacity,
  tryRepairSeed,
} from "../src/main/runtimeSupport/nativeRegistration";
import { createCodexBackgroundBlend } from "../src/shared/codexTypesettingBlend";
import { matchCodexRepairTone } from "../src/main/inpainting/codexRepairTone";
import { codexRepairDifference } from "../src/main/inpainting/codexRepairDifference";
import { PNG } from "pngjs";
import { assert, expect, it, vi } from "vitest";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import { tryWriteGrayPreview } from "../src/main/runtimeSupport/rasterPng";
import { compare, useRuntime } from "./nativeRasterCompare.fixture";

export function verifyPageExchangeStages() {
  verifyRepairStages();
  verifyRegistrationReport();
  it("keeps the grayscale preview PNG byte-for-byte on odd strides, including late colour and alpha", () => {
    const image = new PNG({ width: 173, height: 79 });
    for (let i = 0; i < image.data.length; i += 4) {
      image.data.fill((i * 13 + (i >> 5)) & 255, i, i + 3);
      image.data[i + 3] = 255;
    }
    const original = Buffer.from(image.data);
    const preview = () =>
      compare(["previewGray"], () => tryWriteGrayPreview(image));
    const bytes = preview();
    assert.isDefined(bytes);
    expect(PNG.sync.read(bytes).data.equals(original)).toBe(true);
    expect(image.data.equals(original)).toBe(true);
    for (const end of [1, 2, 3, 4]) {
      image.data[image.data.length - end] ^= 1;
      expect(preview()).toBeUndefined();
      original.copy(image.data);
    }
  });
  it("requires nonoverlapping and exact frame buffers before writing", () => {
    const kernel = acquireRaster()?.previewGray;
    assert.isDefined(kernel);
    const source = Buffer.alloc(64 * 32 * 4, 255);
    const dest = new Uint8Array(65 * 32).fill(31);
    expect(kernel(64, source, dest.subarray(1))).toBeUndefined();
    expect(kernel(64, source.subarray(1), dest)).toBeUndefined();
    expect(kernel(64, source, source.subarray(0, dest.length))).toBeUndefined();
    expect(dest.every((v) => v === 31)).toBe(true);
    expect(source.every((v) => v === 255)).toBe(true);
    const color = acquireRaster()?.controlColor;
    assert.isDefined(color);
    expect(
      color(64, source, Uint32Array.of(0, 0, 65, 32, 65, 1), dest),
    ).toBeUndefined();
    expect(dest.every((v) => v === 31)).toBe(true);
  });
}

function verifyRepairStages() {
  it("leaves short, shared and incompatible pixel planes to the host", () => {
    const pixels = {
      width: 47,
      height: 57,
      data: Buffer.alloc(47 * 57 * 4, 223),
    };
    const mask = new Uint8Array(47 * 57).fill(1);
    const short = mask.subarray(2);
    const shared = new Uint8Array(new SharedArrayBuffer(mask.byteLength));
    const bounds = { x: 3, y: 3, w: 47, h: 57 };
    const tiny = { x: 0, y: 0, w: 7, h: 7 };
    expect(
      tryRepairTone({ ...pixels, width: 57, height: 47 }, pixels, mask),
    ).toBeUndefined();
    expect(tryRepairTone(pixels, pixels, shared)).toBeUndefined();
    expect(tryRepairSeed(pixels, pixels, mask, short)).toBeUndefined();
    expect(tryRepairSeed(pixels, pixels, shared)).toBeUndefined();
    expect(
      tryRepairOpacity(47, short, mask, mask, undefined, 4),
    ).toBeUndefined();
    expect(tryRepairOpacity(47, mask, mask, mask, short, 4)).toBeUndefined();
    expect(
      tryBackgroundWeights({ bounds, data: mask }, tiny, 5, 3),
    ).toBeUndefined();
    expect(
      tryBackgroundWeights({ bounds, data: short }, bounds, 5, 3),
    ).toBeUndefined();
    expect(
      tryBackgroundWeights({ bounds, data: mask }, { ...bounds, x: 4 }, 5, 3),
    ).toBeUndefined();
  });
  it.each([
    [1, 1711],
    [127, 125],
    [190, 81],
    [317, 219],
  ])(
    "preserves both repair scales, calibration and edge weights at %i by %i",
    (width, height) => {
      const n = width * height;
      const source = Buffer.alloc(4 * n + 1).subarray(1);
      let state = 27;
      for (let i = 0; i < source.length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        source[i] = state >>> 19;
      }
      const before = { width, height, data: source };
      const after = {
        width,
        height,
        data: Buffer.from(
          source.map((v, k) => (k % 9 === 0 ? 255 - v : (v + 23) & 255)),
        ),
      };
      const mask = Uint8Array.from({ length: n }, (_, i) =>
        i % 137 < 54 ? 127 : 0,
      );
      const painted = Uint8Array.from(mask, (v, i) =>
        v && i % 13 === 0 ? 255 : 0,
      );
      const selection = Uint8Array.from(mask, (v, i) => v || i % 5);
      const result = compare(
        ["repairSeed", "repairOpacity", "repairTone"],
        () => {
          const tone = matchCodexRepairTone(before, after, mask);
          return {
            tone,
            change: codexRepairDifference(
              before,
              tone.output,
              mask,
              painted,
              selection,
            ),
            auto: codexRepairDifference(before, after, mask),
          };
        },
      );
      expect(
        result.change.opacity.every((a, i) =>
          mask[i] ? !painted[i] || a === 1 : a === 0,
        ),
      ).toBe(true);
      expect(
        result.tone.output.data.every(
          (v, i) => i % 4 !== 3 || v === after.data[i],
        ),
      ).toBe(true);
    },
  );

  it("does not invent calibration evidence or turn an empty seed into a change", () => {
    const size = { width: 64, height: 64 };
    const source = { ...size, data: Buffer.alloc(64 * 64 * 4, 202) };
    const all = new Uint8Array(64 * 64).fill(1);
    const result = compare(
      ["repairSeed", "repairOpacity", "repairTone"],
      () => ({
        tone: matchCodexRepairTone(source, source, all),
        diff: codexRepairDifference(source, source, all),
      }),
    );
    expect(result.diff.changedPixels).toBe(0);
    expect(result.diff.thresholds).toEqual({ fine: 24, coarse: 14 });
    expect(result.tone.curves.map((row) => row.length)).toEqual([2, 2, 2]);
  });

  it("blends cropped, disconnected text behind foreground shapes before checking protected overlaps", () => {
    const page = { width: 1471, height: 2021 };
    const box = { x: 4, y: 943, w: 230, h: 57 };
    const region: CodexPageRegion = {
      id: "title",
      action: "text",
      role: "sound",
      sourceText: "ドン",
      translatedText: "쾅",
      sourceBbox: box,
      renderBbox: box,
      background: "artwork",
      direction: "horizontal",
      reason: "loud",
      erasePolygons: [
        [
          { x: 10, y: 20 },
          { x: 520, y: 30 },
          { x: 100, y: 940 },
        ],
        [
          { x: 720, y: 490 },
          { x: 975, y: 730 },
          { x: 620, y: 990 },
        ],
      ],
      occlusionPolygons: [
        [
          { x: 40, y: 900 },
          { x: 90, y: 970 },
          { x: 53, y: 999 },
        ],
      ],
    };
    const run = () =>
      createCodexBackgroundBlend(region, page, [], tryBackgroundWeights);
    const blend = compare(["backgroundWeights"], run);
    expect(blend.data.some((v) => v > 0 && v < 1)).toBe(true);
    const keep: CodexPageRegion = {
      ...region,
      id: "keep",
      action: "keep",
      sourceBbox: { x: 0, y: 943, w: 3, h: 5 },
    };
    expect(() =>
      createCodexBackgroundBlend(region, page, [keep], tryBackgroundWeights),
    ).toThrow(CodexEraseMaskError);
  });
}

function verifyRegistrationReport() {
  const width = 59,
    height = 47;
  const crop = { x: 7, y: 5, w: 32, h: 27 };
  function scene() {
    const data = Buffer.alloc(width * height * 4, 255);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = (i * 31) ^ (i >> 6);
      data[i + 1] = i >> 1;
      data[i + 2] = i >> 5;
    }
    return { width, height, data };
  }
  it("retains the host's subpixel error sums with disconnected mask boundaries and translucent support", () => {
    const original = scene(),
      other = scene();
    const permission = new Uint8Array(width * height);
    for (let i = 57; i < permission.length; i += 53) {
      permission[i] = i % 2 ? 1 : 255;
      other.data[i * 4] ^= 96;
    }
    other.data[4 * (11 * width + 15) + 3] = 0;
    const result = compare(["registrationReport"], () =>
      registerTypesettingPatch(original, other, crop, permission),
    );
    expect(result.opaque).toBe(false);
    expect(result.maskBoundary?.samples).toBeGreaterThan(0);
  });
  it("matches the legacy fitter on full frames, including no preserved context", () => {
    const original = scene(),
      other = scene();
    const frame = { x: 0, y: 0, w: width, h: height };
    const run = () => registerTypesettingPatch(original, other, frame);
    const report = compare(["registrationReport"], run);
    expect(report.boundary.sides).toEqual([null, null, null, null]);
    expect(report.samples).toBe(0);
    const api = acquireRaster();
    assert.isDefined(api?.fitRegistration);
    const fit = vi.fn(api.fitRegistration);
    const binding = useRuntime({ fitRegistration: fit });
    try {
      expect(run()).toEqual(report);
      expect(fit).toHaveBeenCalledOnce();
    } finally {
      binding.mockRestore();
    }
  });
  it("leaves unsupported row counts and an invalid returned transform on the portable path", () => {
    const image = { width: 4, height: 512, data: Buffer.alloc(4 * 512 * 4) };
    expect(
      tryRegistrationReport(image, image, { x: 0, y: 0, w: 2, h: 8 }),
    ).toBeUndefined();
    const binding = useRuntime({ registrationReport: () => 1 });
    try {
      expect(tryRegistrationReport(scene(), scene(), crop)).toBeUndefined();
    } finally {
      binding.mockRestore();
    }
  });
}

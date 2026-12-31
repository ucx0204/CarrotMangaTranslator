import { deepStrictEqual } from "node:assert/strict";
import { assert, expect, it } from "vitest";
import type { ComicPageDetection } from "../src/main/bubbleLayout/contracts";
import { detectVerticalStrip } from "../src/main/bubbleLayout/stripDetection";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import { useRuntime } from "./nativeRasterCompare.fixture";

function stripImage(flat: boolean) {
  const width = 160;
  return {
    getSize: () => ({ width, height: 4800 }),
    crop: ({ height }: Electron.Rectangle) => ({
      getSize: () => ({ width, height }),
      toBitmap: () => {
        const data = Buffer.alloc(3 + width * height * 4).subarray(3);
        for (let y = 0; y < height; y++) {
          const offset = y * width * 4;
          data[offset] = 255; // Outermost scanner border.
          data[offset + 12 + (y % 3)] = flat ? 16 : 17;
          data[offset + 15] = y; // Vary alpha independently.
        }
        return data;
      },
    }),
  } as Electron.NativeImage;
}

function stripDetection(first: number, last: number): ComicPageDetection {
  const width = 33;
  const height = 65;
  const logits = new Float32Array(width * height + 1).subarray(1).fill(-0);
  if (first >= 0) {
    logits[first * width + width - 1] = 1;
    logits[last * width] = 0.01;
  }
  return {
    label: "text",
    labelId: 0,
    score: 0.94,
    box: [20, 320, 40, 480],
    mask: { width, height, logits },
  };
}

export function verifyStripGeometry() {
  it("keeps box-only detections in page coordinates and rejects a result from a different strip size", async () => {
    const detection = { ...stripDetection(-1, -1), mask: undefined };
    const original = detection.box.slice();
    const run = (shift: number) =>
      detectVerticalStrip(stripImage(true), async (crop) => ({
        imageWidth: crop.getSize().width + shift,
        imageHeight: crop.getSize().height,
        detections: [detection],
      }));
    await expect(run(1)).rejects.toThrow(/크기/);
    const result = await run(0);
    expect(result.detections.length).toBeGreaterThan(1);
    expect(result.detections.every((d) => !d.mask)).toBe(true);
    expect(result.detections[1].box[1]).toBeGreaterThan(detection.box[1]);
    expect(detection.box).toEqual(original);
  });

  it("matches forced cuts, flat gutters and retained logit halos without aliasing the full source", async () => {
    const lib = acquireRaster();
    assert(lib?.stripGutter && lib.stripRows);
    const { stripGutter, stripRows } = lib;
    const detections = [
      stripDetection(-1, -1),
      stripDetection(0, 0),
      stripDetection(3, 41),
      stripDetection(64, 64),
    ];
    const render = (flat: boolean) =>
      detectVerticalStrip(stripImage(flat), async (crop) => ({
        imageWidth: crop.getSize().width,
        imageHeight: crop.getSize().height,
        detections,
      }));
    const runtime = useRuntime({});
    let gutters = 0,
      rows = 0;
    try {
      for (const flat of [false, true]) {
        runtime.mockReturnValue(null);
        const portable = await render(flat);
        runtime.mockReturnValue({
          ...lib,
          stripGutter(...args) {
            const result = stripGutter(...args);
            assert(result !== undefined);
            expect(result > 0).toBe(flat);
            gutters++;
            return result;
          },
          stripRows(...args) {
            const status = stripRows(...args);
            expect(status).toBe(1);
            rows++;
            return status;
          },
        });
        const actual = await render(flat);
        deepStrictEqual(actual, portable);
        expect(
          actual.detections.slice(0, 4).map((d) => d.mask?.height),
        ).toEqual([1, 2, 42, 3]);
        for (const [i, item] of detections.entries()) {
          expect(item.mask?.strip).toBeUndefined();
          expect(actual.detections[i].mask?.logits.buffer).not.toBe(
            item.mask?.logits.buffer,
          );
        }
        runtime.mockReturnValue({
          ...lib,
          stripGutter: () => 99999,
          stripRows: () => 1,
        });
        deepStrictEqual(await render(flat), portable);
      }
      expect(gutters).toBeGreaterThan(0);
      expect(rows).toBeGreaterThan(0);
    } finally {
      runtime.mockRestore();
    }
  });
}

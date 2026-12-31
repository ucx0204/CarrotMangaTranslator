import { assert, expect, it } from "vitest";
import type { PNG } from "pngjs";
import {
  isolatedInk,
  measureEchoInk,
  sharedPen,
} from "../src/main/pipeline/ideogramLetteringEchoInk";
import { echoTracks } from "../src/main/pipeline/ideogramLetteringEchoTracks";
import { box, raster } from "./soundPanels.fixture";
import { compare, useRuntime } from "./nativeRasterCompare.fixture";

const pen = { dx: -0.07, dy: 0.12, hollow: false, sharp: 0.7 };

function measure(src: PNG, clean: PNG, count: number) {
  return compare(["echoInk", "echoTracks", "isolateInk"], () => {
    const sample = measureEchoInk(src, clean, true);
    assert(sample?.nib);
    const { points, field } = sample;
    const tracks = echoTracks(points, count, pen, src);
    const ref = isolatedInk(src, field.mask, { width: 151, height: 133 });
    return {
      ...sample,
      points:
        points instanceof Uint32Array
          ? points
          : Uint32Array.from(points, ({ x, y }) => x + y * src.width),
      tracks,
      reference: ref.data,
    };
  });
}

export function verifyEchoStages() {
  it("keeps both flanks, breadth-first tie order and cropped strokes in the writing frame", () => {
    const src = raster(304, 212),
      clean = raster(304, 212);
    for (const x of [0, 267])
      for (const y of [12, 111]) box(src, x, y, 37, 77, 17);
    for (const image of [src, clean]) box(image, 117, 26, 8, 89, 27);
    const sample = measure(src, clean, 4);
    expect(sample.field.retained).toBe(8 * 89);
    expect(sample.tracks?.split).toBe(true);
    expect(sample.tracks?.vertical).toBe(true);
    expect(sample.tracks?.poses.map((p) => p.cx > 152)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    const stub = useRuntime({ echoTracks: () => undefined });
    try {
      expect(echoTracks(sample.points, 4, pen, src)).toEqual(sample.tracks);
    } finally {
      stub.mockRestore();
    }
  });

  it("uses the actual removed outline, excludes retained line art and samples narrow rails", () => {
    const src = raster(197, 173),
      clean = raster(197, 173);
    for (const x of [10, 52, 94, 136]) {
      box(src, x, 16, 21, 135, 11);
      box(src, x + 3, 19, 15, 129, 252);
    }
    const sample = measure(src, clean, 4);
    expect(sample.hollow).toBe(true);
    expect(sample.nib?.through).toBe(0);
    const shared = compare(["echoInk", "isolateInk"], () => {
      const brush = sharedPen(src, clean);
      return brush && { brush: brush.brush, reference: brush.reference.data };
    });
    expect(shared?.brush.hollow).toBe(true);
    expect(
      compare(["echoInk"], () => measureEchoInk(src, src, true)),
    ).toBeUndefined();
    for (let i = 0; i < 1000; i++) src.data[4 * i] = 39;
    expect(
      compare(["echoInk"], () => measureEchoInk(src, clean, false)),
    ).toBeUndefined();
  });

  it("preserves clipping and insufficient band vetoes at the support threshold", () => {
    const size = { width: 143, height: 67 };
    const points = Uint32Array.from(
      { length: 455 },
      (_, i) => 17 + (i % 35) + size.width * (16 + Math.floor(i / 35)),
    );
    const run = () => echoTracks(points, 9, pen, size);
    expect(compare(["echoTracks"], run)).toBeUndefined();
  });
}

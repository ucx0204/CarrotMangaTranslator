import { describe, expect, it, vi } from "vitest";
import { reviewBalloonMarks } from "../src/main/bubbleLayout/balloonMarks";
import type {
  ComicPageDetection,
  ComicPageDetectionResult,
} from "../src/main/bubbleLayout/contracts";
import { detectKoharuPageLayout } from "../src/main/bubbleLayout/detector";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";

const size = 512,
  center = 120;
function text(x = 120): ComicPageDetection {
  const logits = new Float32Array(128 * 128);
  for (let i = 25; i < 35; i++)
    logits.fill(1, i * 128 + x / 4 - 5, i * 128 + x / 4 + 5);
  return {
    label: "text",
    labelId: 0,
    score: 0.33,
    box: [x - 20, 100, x + 20, 140],
    mask: { logits, width: 128, height: 128 },
  };
}
function page(first = text()): ComicPageDetectionResult {
  return {
    imageWidth: size,
    imageHeight: size,
    detections: [first, text(260)],
  };
}
function ink(test: (x: number, y: number) => boolean, turn = 0) {
  const pixels = Buffer.alloc(size * size * 4, 255);
  for (let y = -20; y < 20; y++)
    for (let x = -20; x < 20; x++) {
      const u = x + 0.5,
        v = y + 0.5;
      if (
        test(
          u * Math.cos(turn) + v * Math.sin(turn),
          v * Math.cos(turn) - u * Math.sin(turn),
        )
      ) {
        const i = 4 * ((center + y) * size + center + x);
        pixels.fill(0, i, i + 3);
      }
    }
  return pixels;
}
function curve(x: number, y: number) {
  const a = Math.abs(x),
    b = Math.abs(y);
  return a <= 17 && b <= 17 && Math.abs(Math.hypot(17 - a, 17 - b) - 14) < 1.7;
}
describe("emotion marks in automatic Japanese dialogue", () => {
  it.each([0, 0.33, 0.67, 1.12])(
    "keeps the original mask and stable ID for review at %s rad",
    (angle) => {
      const original = page();
      const reviewed = reviewBalloonMarks(original, ink(curve, angle));
      expect(reviewed.detections[0].reviewAsDrawing).toBe(true);
      expect(reviewed.detections[0].mask).toBe(original.detections[0].mask);
      expect(reviewed.detections[1]).toBe(original.detections[1]);
      const prior = buildHayaiRegionManifest(original);
      expect(prior.dialogueRegions).toHaveLength(2);
      const next = buildHayaiRegionManifest(reviewed);
      expect(next.dialogueRegions).toMatchObject([
        { sourceDetectionIds: ["T002"] },
      ]);
      expect(next.effectRegions).toMatchObject([
        { sourceDetectionIds: ["T001"] },
      ]);
    },
  );
  it("recognizes three arcs but keeps punctuation, opposing curves, enclosed letters and speed lines", () => {
    const original = page();
    expect(
      reviewBalloonMarks(
        original,
        ink((x, y) => curve(x, y) && (x < 0 || y < 0)),
      ),
    ).not.toBe(original);
    for (const raster of [
      ink((x, y) => curve(x, y) && x < 0),
      ink(
        (x, y) =>
          (Math.abs(x) < 2 && Math.abs(y) < 11) ||
          (Math.abs(y) < 2 && x >= 0 && x < 9),
      ),
      ink((x, y) => Math.abs(Math.abs(x) - 10) < 2 && Math.abs(y) < 18),
      ink((x, y) => curve(x, y) || (Math.abs(x) < 1 && Math.abs(y) < 17)),
      ink((x, y) => Math.abs(Math.hypot(x, y) - 16) < 2),
      ink(
        (x, y) =>
          Math.abs(Math.hypot(Math.abs(x), Math.abs(y)) - 17) < 2 &&
          Math.min(Math.abs(x), Math.abs(y)) > 1,
      ),
      ink((x, y) => Math.hypot(Math.abs(x) - 10, Math.abs(y) - 10) < 3),
      ink(
        (x, y) =>
          Math.min(Math.abs(x), Math.abs(y)) > 3 &&
          Math.abs(Math.abs(x) + Math.abs(y) - 20) < 1.2,
      ),
    ])
      expect(reviewBalloonMarks(original, raster)).toBe(original);
  });
  it("keeps confident, large, clipped, invalid and non-text regions", () => {
    const pixels = ink(curve);
    for (const patch of [
      { score: 0.7 },
      { label: "bubble", labelId: 2 },
      { box: [-5, 0, 28, 32] },
      { box: [490, 490, 530, 530] },
      { box: [90, 90, 150, 150] },
      { box: [110, 110, 120, 120] },
      { box: [80, 100, 160, 140] },
      { box: [0, 0, 140, 130] },
    ] satisfies Partial<ComicPageDetection>[]) {
      const original = page({ ...text(), ...patch });
      expect(reviewBalloonMarks(original, pixels)).toBe(original);
    }
  });
  it.each([true, false])(
    "shares the detector result without changing cached, transparent or manual results (wasm %s)",
    async (wasm) => {
      const raw = page(),
        pixels = ink(curve);
      const source: Partial<Electron.NativeImage> = {
        getSize: () => ({ width: size, height: size }),
        toBitmap: vi.fn(() => pixels),
      };
      const image = source as Electron.NativeImage;
      const deps = {
        loadImage: async () => image,
        resolveBackend: () =>
          wasm ? ("wasm-worker" as const) : ("native" as const),
        prepareImage: () => ({
          imageWidth: size,
          imageHeight: size,
          isOpaque: pixels[3] === 255,
          rgbChw: new Float32Array(3),
        }),
        runWasmInference: async () => raw,
        runNativeInference: async () => raw,
      };
      const opts = {
        imagePath: "test.png",
        modelPath: "detector.onnx",
        reviewLettering: true,
      };
      expect(
        (await detectKoharuPageLayout(opts, deps)).detections[0]
          .reviewAsDrawing,
      ).toBe(true);
      expect(
        await detectKoharuPageLayout({ ...opts, reviewLettering: false }, deps),
      ).toBe(raw);
      expect(
        await detectKoharuPageLayout({ ...opts, originalCrop: image }, deps),
      ).toBe(raw);
      expect(raw.detections[0]).not.toHaveProperty("reviewAsDrawing");
      pixels[3] = 254;
      expect((await detectKoharuPageLayout(opts, deps)).detections).toBe(
        raw.detections,
      );
    },
  );
});

describe("three radiating emphasis strokes", () => {
  function fanFixture(slopes = [-0.56, 0, 0.56], wide = false, weight = 2.6) {
    const region = text();
    region.box = wide ? [100, 108, 140, 132] : [108, 100, 132, 140];
    const draw = ink((x, y) => {
      const [u, v] = wide ? [y, x] : [x, y];
      return slopes.some(
        (s, i) =>
          Math.abs(u) < 5 && Math.abs(v - (i - 1) * 12 - s * u) < weight,
      );
    });
    return { original: page(region), draw };
  }
  it.each([true, false])(
    "sends only the confirmed fan to the effects picker, wide=%s",
    (wide) => {
      for (const slopes of [
        [-0.56, 0, 0.56],
        [0.52, 0.07, -0.51],
      ]) {
        const { original, draw } = fanFixture(slopes, wide);
        const after = reviewBalloonMarks(original, draw);
        expect(after.detections[0].reviewAsDrawing).toBe(true);
        expect(after.detections[0].mask).toBe(original.detections[0].mask);
        expect(after.detections[1]).toBe(original.detections[1]);
        expect(original.detections[0].reviewAsDrawing).toBeUndefined();
      }
    },
  );
  it("preserves parallel script strokes, repeated dots, thin lines and asymmetric marks", () => {
    for (const [angles, weight] of [
      [[0, 0, 0], 2.4],
      [[0.33, 0.23, 0.4], 2.5],
      [[-0.36, 0.2, -0.5], 2.5],
      [[-0.52, 0, 0.52], 0.82],
      [[0, 0, 0], 4.6],
      [[-0.56, 0, 0.2], 2.5],
      [[-0.4, 0.38, 0.83], 2.4],
    ] as [number[], number][]) {
      const { original, draw } = fanFixture(angles, false, weight);
      expect(reviewBalloonMarks(original, draw)).toBe(original);
    }
  });
  it("does not reassign confident print or a fan interleaved with another mark", () => {
    const { original, draw } = fanFixture();
    original.detections[0].score = 0.92;
    expect(reviewBalloonMarks(original, draw)).toBe(original);
    original.detections[0].score = 0.33;
    for (let y = 113; y < 127; y++)
      for (let x = 110; x < 113; x++)
        draw.fill(0, 4 * (y * size + x), 4 * (y * size + x) + 3);
    expect(reviewBalloonMarks(original, draw)).toBe(original);
  });
});
function pairedShapes(
  petals = 5,
  diagonal = true,
  rotate = 0,
  second = petals,
) {
  const size = 1024,
    w = 76,
    bitmap = Buffer.alloc(4 * size * size, 255);
  const d = text();
  d.box = [80, 80, 80 + w, 80 + w];
  const source = { ...page(d), imageWidth: size, imageHeight: size };
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) {
      for (const [cx, cy, count] of [
        [19, diagonal ? 55 : 38, petals],
        [56, diagonal ? 20 : 38, second],
      ]) {
        const u = x + 0.5 - cx,
          v = y + 0.5 - cy;
        const theta = Math.atan2(v, u);
        if (
          Math.abs(
            Math.hypot(u, v) - (11.6 + 4.2 * Math.cos(count * theta + rotate)),
          ) > 1.32
        )
          continue;
        const at = 4 * ((y + 80) * size + x + 80);
        bitmap.fill(12, at, at + 3);
      }
    }
  return { bitmap, source };
}
it("keeps paired floral decorations out of OCR without removing their review masks", () => {
  for (const [a, b, turn] of [
    [5, 5, 0.4],
    [6, 5, 0.7],
    [7, 6, 0],
  ]) {
    const { source, bitmap } = pairedShapes(a, true, turn, b);
    const next = reviewBalloonMarks(source, bitmap);
    expect(next.detections[0].reviewAsDrawing).toBe(true);
    expect(source.detections[0].reviewAsDrawing).toBeUndefined();
    expect(next.detections[0].mask).toBe(source.detections[0].mask);
    expect(buildHayaiRegionManifest(next).effectRegions).toHaveLength(1);
  }
});
it("leaves paired circles, aligned print, uneven loops and open tails alone", () => {
  for (const test of [
    pairedShapes(0),
    pairedShapes(4),
    pairedShapes(8),
    pairedShapes(5, false),
    pairedShapes(5, true, 0, 2),
  ]) {
    expect(reviewBalloonMarks(test.source, test.bitmap)).toBe(test.source);
  }
  const { bitmap, source } = pairedShapes();
  for (let y = 0; y < 38; y++) {
    const i = 4 * ((y + 80) * 1024 + 136);
    bitmap.fill(255, i, i + 4);
  }
  expect(reviewBalloonMarks(source, bitmap)).toBe(source);
});
it("a wide central knot on thin ends cannot establish the slope of an emphasis mark", () => {
  const d = text();
  d.box = [108, 100, 132, 140];
  const source = page(d);
  const f = ink(
    (x, y) =>
      (Math.abs(x) < 2 && Math.abs(y) < 6) ||
      (Math.abs(x) < 6 && Math.abs(y) < 0.6),
  );
  expect(reviewBalloonMarks(source, f)).toBe(source);
});
it("does not presume a tiny paired loop is a decoration", () => {
  const d = text();
  d.box = [109, 109, 131, 131];
  const source = page(d);
  const bitmap = ink(
    (x, y) => Math.abs(Math.hypot(Math.abs(x) - 5, y) - 3) < 0.72,
  );
  expect(reviewBalloonMarks(source, bitmap)).toBe(source);
});

import { assert, expect, it, vi } from "vitest";
import { deepStrictEqual } from "node:assert/strict";
import { QwenRepeatedGlyphs } from "../src/main/inpainting/qwenRepeatedGlyphs";
import { decoratedBalloonPaper } from "../src/main/inpainting/decoratedBalloonPaper";
import { reviewPaperRinging } from "../src/main/inpainting/flatDialoguePaper";
import { decoratedColumn, printedLabel } from "./paperColumn.fixture";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import { registerEnclosedType } from "../src/main/inpainting/qwenDetectedPrintEdge";
import { hasDetectedLettering } from "../src/main/inpainting/detectedLettering";
import {
  completePairedStops,
  measurePanelCrossingPrint,
} from "../src/main/inpainting/qwenPanelCrossingPrint";
import { verifyPaperGradientStages } from "./nativePaperGradientParity.fixture";
import { verifyWorkflowPrintStages } from "./nativeWorkflowPrintParity.fixture";
import { paperScene, plane } from "./fixtures/dialoguePaper";
import { dottedPaperColumn } from "./screenedDialoguePaper.fixture";
import {
  compare,
  useRuntime as setRuntime,
  width,
  frame as grid,
  word,
} from "./nativeRasterCompare.fixture";

function missingGlyph(gap: number, vertical: boolean, anchors: number) {
  const n = 164;
  const bitmap = Buffer.alloc(4 * n * n, 255);
  const data = new Uint8Array(n * n);
  const p = (x: number, y: number) => (vertical ? x * n + y : y * n + x);
  for (const left of [39, 63, 87]) {
    for (let y = 50; y < 68; y++) {
      for (let x = left; x < left + 18; x++) {
        if (y > 53 && y < 64 && (x < left + 7 || x >= left + 11)) continue;
        const i = p(x, y);
        bitmap.fill(17, 4 * i, 4 * i + 3);
        if (left < 39 + anchors * 24) data[i] = 255;
      }
    }
  }
  data[p(87 - gap, 50)] = 1;
  data[p(87 - gap, 51)] = 1;
  const mask = { bounds: { x: 0, y: 0, w: n, h: n }, data };
  const size = { width: n, height: n };
  const logits = Float32Array.from(data, (v) => (v ? 10 : -10));
  const selection = { x: 28, y: 28, w: 90, h: 90 };
  return () =>
    new QwenRepeatedGlyphs(bitmap, size, {
      imageWidth: n,
      imageHeight: n,
      detections: [
        {
          label: "text",
          labelId: 1,
          score: 1,
          box: [0, 0, n, n],
          mask: { ...size, logits },
        },
      ],
    }).complete(mask, selection);
}

export function verifyPaperDetailStages() {
  verifyPaperGradientStages();
  verifyWorkflowPrintStages();
  it("reviews only faint registration sites in order and honours the detector veto", () => {
    const original = Buffer.alloc(4 * width * width, 255);
    const ink = new Uint8Array(width * width);
    const points = [
      [32, 32],
      [64, 50],
      [70, 88],
    ];
    for (const [x, y] of points) {
      const i = y * width + x;
      ink[i] = 1;
      original.fill(17, 4 * i, 4 * i + 3);
      original.fill(239, 4 * (i + 4), 4 * (i + 4) + 3);
    }
    const result = compare(["ringingSites"], () => {
      const data = ink.slice(),
        pixels = new Uint8Array(3 * data.length).fill(255);
      const visits: number[][] = [];
      reviewPaperRinging(
        { original, stride: width, bounds: grid, data, pixels, ink },
        word,
        (i, x, y) => {
          visits.push([i, x, y, data[32 * width + 36]]);
          return y !== 50;
        },
      );
      return { visits, data };
    });
    expect(result.visits).toEqual(
      points.map(([x, y], j) => [y * width + x + 4, x + 4, y, Number(j > 0)]),
    );
    expect(result.data[50 * width + 68]).toBe(0);
    expect(result.data[88 * width + 74]).toBe(1);
  });
  it.each([true, false])(
    "checks the whole detached run and preserves adjacent ink (reverse %s)",
    (reverse) => {
      const s = printedLabel(reverse);
      const run = () => compare(["detachedReading"], s.measure);
      const patch = run();
      assert(patch);
      expect(patch.pixels[0]).toBe(reverse ? 0 : 255);
      // The end comma is weakly detected but its baseline is confirmed.
      const { bounds: r, data } = patch;
      const at = (x: number, y: number) => data[(y - r.y) * r.w + x - r.x];
      if (reverse) expect(at(223, 115)).toBe(1);
      else expect(at(84, 161)).toBe(0);
      const mark = reverse ? 255 : 0;
      s.paint(109, 117, 1, 8, mark);
      expect(run()).toBeUndefined();
      s.paint(109, 117, 1, 8, 255 - mark);
      if (reverse) s.text[s.index(220, 111)] = -10;
      else s.effect.box[2] = 103.25;
      expect(run()).toBeUndefined();
    },
  );

  it.each([true, false])(
    "isolates the printed column from a separate drawing (question %s)",
    (question) => {
      const s = decoratedColumn("ideogram", 3, question);
      const run = () =>
        compare(["decoratedReading"], () => decoratedBalloonPaper(s.o, s.b));
      const patch = run();
      assert(patch);
      expect(patch.data.length).toBe(patch.bounds.w * patch.bounds.h);
      s.paint(128, 103, 4, 5, 130);
      expect(run()).toBeUndefined();
      s.paint(128, 103, 4, 5, 255);
      s.bitmap[4 * (107 * s.width + 141)] = 160;
      expect(run()).toBeUndefined();
    },
  );
  it.each([false, true])(
    "borrows the instance for aligned glyphs but still requires two references (vertical %s)",
    (vertical) => {
      const run = missingGlyph(6, vertical, 2);
      const current = compare(["glyphCandidates"], run);
      expect(current?.bounds).toEqual({
        x: vertical ? 47 : 84,
        y: vertical ? 84 : 47,
        w: 24,
        h: 24,
      });
      expect(
        compare(["glyphCandidates"], missingGlyph(7, vertical, 2)),
      ).toBeUndefined();
      expect(
        compare(["glyphCandidates"], missingGlyph(6, vertical, 1)),
      ).toBeUndefined();
      const runtime = acquireRaster();
      assert(runtime);
      const printedGlyphs = vi.fn(runtime.printedGlyphs);
      const old = setRuntime({
        ...runtime,
        glyphCandidates: undefined,
        printedGlyphs,
      });
      try {
        deepStrictEqual(run(), current);
        expect(printedGlyphs).toHaveBeenCalledTimes(2);
      } finally {
        old.mockRestore();
      }
    },
  );
  it.each([
    { pitch: 8.9, rotation: 0, replace: true },
    { pitch: 9.1, rotation: 0, replace: false },
    { pitch: 9.7, rotation: 0.03, replace: true },
    { pitch: 9.7, rotation: -0.04, replace: true },
  ])(
    "checks a fixed three-pixel knockout with dot pitch $pitch and rotation $rotation",
    ({ pitch, rotation, replace }) => {
      const s = dottedPaperColumn(pitch, Math.PI / 4 + rotation);
      const source = Buffer.from(s.bitmap);
      const ink = s.patch.data.slice();
      const run = () => compare(["dottedReading"], s.run);
      expect(run() !== s.patch).toBe(replace);
      expect(s.bitmap.equals(source)).toBe(true);
      expect(s.patch.data).toEqual(ink);
      const i = s.data.findIndex(Boolean);
      s.patch.data[i] = 0;
      expect(run()).toBe(s.patch);
      s.patch.data[i] = 1;
      s.bitmap[4 * s.at(s.bounds.x, s.bounds.y) + 3] = 254;
      expect(run()).toBe(s.patch);
    },
  );
  it("corroborates both sides of a panel rule before extending the selected stroke", () => {
    const s = paperScene({ x: 155, y: 127, w: 47, h: 127 });
    s.paint(162, 130, 7, 37, 18);
    s.paint(176, 190, 6, 18, 42);
    s.paint(0, 134, 158, 5, 23);
    s.paint(173, 134, 240, 5, 23);
    const instance = plane({ x: 151, y: 141, w: 50, h: 77 }, 0);
    for (let y = 0; y < 25; y++)
      instance.data.fill(79, 50 * y + 11, 50 * y + 18);
    for (let y = 49; y < 67; y++)
      instance.data.fill(99, 50 * y + 25, 50 * y + 30);
    const run = () =>
      compare(["panelCrossing"], () =>
        measurePanelCrossingPrint(s.bitmap, s.page, s.word, instance),
      );
    const found = run();
    expect(found).toBeDefined();
    if (!found) return;
    const { x, y, w } = found.bounds;
    for (const [u, v] of [
      [165, 130],
      [172, 136],
      [181, 197],
    ])
      expect(found.data[(v - y) * w + u - x]).toBe(1);
    s.paint(173, 134, 240, 5, 255);
    expect(run()).toBeUndefined();
  });

  it("requires two distinct punctuation stops at the selected stem tips", () => {
    const s = paperScene({ x: 153, y: 128, w: 36, h: 96 });
    s.paint(161, 198, 5, 16, 32);
    s.paint(172, 199, 5, 15, 32);
    s.paint(162, 216, 3, 3, 32);
    s.paint(173, 216, 3, 3, 32);
    s.paint(182, 214, 2, 9, 32);
    const instance = plane({ x: 157, y: 194, w: 26, h: 20 }, 255);
    const run = () =>
      compare(["pairedStops"], () =>
        completePairedStops(s.bitmap, s.page, s.word, instance),
      );
    expect(run()?.bounds).toEqual({ x: 160, y: 214, w: 18, h: 7 });
    s.paint(173, 216, 3, 3, 255);
    expect(run()).toBeUndefined();
  });

  it("counts nonzero detector samples once at the brush and title thresholds", () => {
    for (const [style, w, h, limit] of [
      ["brush", 95, 145, 5000],
      ["display", 90, 100, 4300],
    ] as const) {
      const mask = plane({ x: 0, y: 0, w, h }, 0);
      mask.data.fill(255, 1, limit);
      expect(hasDetectedLettering(mask, style)).toBe(false);
      mask.data[mask.data.length - 1] = 7;
      expect(hasDetectedLettering(mask, style)).toBe(true);
      expect(
        hasDetectedLettering(plane({ ...mask.bounds, w: w - 1 }), style),
      ).toBe(false);
    }
  });
  it("recognizes owners without projecting and still checks ink outside the intersection", () => {
    const s = paperScene({ x: 100, y: 120, w: 52, h: 80 });
    const instance = plane({ x: 96, y: 102, w: 62, h: 108 }, 0);
    const owner = plane({ x: 99, y: 110, w: 70, h: 106 }, 253);
    s.b.bubbleLayout = s.layout;
    const options = {
      ...s.selection,
      block: s.b,
      regionMask: owner,
      fallbackConstraint: owner,
      sourceRect: s.word,
    };
    const run = () =>
      registerEnclosedType(options, { instance, core: instance }, owner);
    instance.data[25 * 62 + 26] = 88;
    expect(compare(["balloonOwned"], run)).toBe(owner);
    instance.data[25 * 62 + 2] = 1;
    expect(compare(["balloonOwned", "extendPrint"], run)).toBe(owner);
    instance.data[25 * 62 + 2] = 0;
    instance.data[0] = 255;
    expect(compare(["balloonOwned", "extendPrint"], run)).toBe(owner);
  });
}

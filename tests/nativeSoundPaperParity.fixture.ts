import { screenedEffect } from "../src/main/pipeline/ideogramLetteringHalftone";
import { screen, imprint } from "./letteringScreen.fixture";
import { PNG } from "pngjs";
import { deepStrictEqual } from "node:assert/strict";
import { assert, it, expect, vi } from "vitest";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import {
  compare,
  size,
  width,
  height,
  n,
  useRuntime as setRuntime,
} from "./nativeRasterCompare.fixture";
import { printedStroke } from "../src/main/pipeline/ideogramLetteringPenAxis";
import {
  soundExtent,
  soundClusters,
  splitRun,
  localPress,
} from "../src/main/pipeline/ideogramLetteringSoundClusters";
import { titleIslands } from "../src/main/pipeline/ideogramLetteringNumeralShape";
import { visitPrintedInk } from "../src/main/pipeline/ideogramLetteringStroke";
import { letteringOnPaper } from "../src/main/pipeline/ideogramLetteringSoundRetouch";
import {
  printSoundInk,
  restoreSoundInk,
  reviewedSoundInk,
} from "../src/main/pipeline/ideogramLetteringSoundInk";
import { keylineInk } from "../src/main/pipeline/ideogramLetteringSoundKeyline";
import { makeBlock } from "./unifiedInpaintingUiFixtures";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";

function sheet(value = 255) {
  const a = new PNG({ width, height });
  a.data.fill(Buffer.from([value, value, value, 255]));
  return a;
}
function rectangle(
  a: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  value: number,
) {
  const pixel = Buffer.from([value, value, value, 255]);
  for (let j = y; j < y + h; j++)
    a.data.fill(pixel, 4 * (j * width + x), 4 * (j * width + x + w));
}

export function verifySoundPaperStages() {
  it("leaves a flat black title without an invented screen texture", () => {
    const paper = sheet();
    rectangle(paper, 14, 16, 40, 92, 5);
    rectangle(paper, 70, 22, 39, 96, 5);
    expect(
      compare(["inkPrints"], () => screenedEffect(paper, "쿵쾅")),
    ).toBeUndefined();
  });
  it("keeps the measured screen on rotated, connected and vertical effects", () => {
    for (const vertical of [false, true]) {
      const src = imprint({
        vertical,
        connected: !vertical,
        period: vertical ? 6.8 : 5.5,
      });
      const flat = screen(vertical);
      const options = { width: src.width, height: src.height };
      const paper = new PNG({ ...options });
      paper.data.fill(255);
      const render = () =>
        [src, flat].map((image) => {
          const plan = screenedEffect(image, "콰앙", image, paper);
          if (!plan) throw new Error("missing screen placement");
          const layers = [undefined, flat].map((texture) => {
            const layer = new PNG({ ...options });
            for (let i = 0; i < layer.width * layer.height; i++) {
              layer.data[4 * i + 3] =
                (i % layer.width) % 70 < 19 ||
                Math.floor(i / layer.width) % 85 < 20
                  ? 0
                  : 255;
            }
            return plan.display(layer, texture).data;
          });
          return { cells: plan.cells, layers };
        });
      const combined = compare(
        [
          "inkPrints",
          "screenTilt",
          "screenPaper",
          "screenDotSample",
          "screenImprint",
        ],
        render,
      );
      const runtime = acquireRaster();
      assert(runtime?.screenMask && runtime.screenSample);
      const screenMask = vi.fn(runtime.screenMask),
        screenSample = vi.fn(runtime.screenSample);
      const previous = setRuntime({
        ...runtime,
        inkPrints: undefined,
        screenMask,
        screenSample,
      });
      try {
        deepStrictEqual(render(), combined);
        // Older libraries expose only the separated mask and sample stages.
        // A coloured source must not be interpreted as a monochrome screen.
        const tinted = new PNG({ ...options });
        src.data.copy(tinted.data);
        tinted.data.set([10, 160, 240, 255]);
        expect(screenedEffect(tinted, "콰앙")).toBeUndefined();
        expect(screenMask.mock.results.at(-1)?.value).toBe(0);
        for (const stage of [screenMask, screenSample]) {
          expect(stage.mock.results.some(({ value }) => value === 1)).toBe(
            true,
          );
        }
      } finally {
        previous.mockRestore();
      }
    }
  });
  it("splits lettering with equal coordinates in stable order on both tracks", () => {
    for (const count of [2, 3, 5, 8]) {
      for (const vertical of [false, true]) {
        const points = Array.from({ length: 483 }, (_, i) => ({
          x: (i % 15) + (i % 4 === 1 ? 80 : 0),
          y: ((i * 51) % 23) * 3.1,
        }));
        compare(
          ["soundExtent", "soundClusters", "soundRun", "soundPress"],
          () => {
            return {
              extents: [0, 0.025, 0.1, 0.414].map((t) =>
                soundExtent(points, t),
              ),
              cells: soundClusters(points, count, vertical, size),
              groups: splitRun(points, vertical ? "y" : "x", count, size).map(
                (g) => g.map((p) => points.indexOf(p)),
              ),
              press: [0, 20, 500].map((y) =>
                localPress(points, y, 19.5, 75.6, 90),
              ),
            };
          },
        );
      }
    }
  });

  it("preserves island centres, ordered subsamples and detailed printed strokes", () => {
    const src = sheet();
    const mask = new Uint8Array(n);
    for (const x of [4, 62]) {
      rectangle(src, x, 10, 48, 86, 10);
      rectangle(src, x + 6, 15, 36, 76, 244);
      rectangle(src, x + 8, 100, 30, 8, 5);
    }
    for (let i = 0; i < n; i++) mask[i] = 255 - src.data[i * 4 + 1];
    const block = toPlainSoundEffectBlock({
      ...makeBlock(),
      textColor: "#111111",
      sourceText: "トン",
      translatedText: "두둥",
    });
    compare(
      [
        "titleIslands",
        "printedStroke",
        "printedNegatives",
        "counterShape",
        "screenInterior",
        "letterInk",
      ],
      () => {
        const samples: ReturnType<typeof printedStroke>[] = [];
        visitPrintedInk(src, (q, k) => {
          samples.push(printedStroke(src, q, k));
        });
        const review = reviewedSoundInk(block, src, src);
        return {
          samples,
          parts: titleIslands(mask, width, 16),
          hollow: review?.hollow,
          pen: review?.pen,
        };
      },
    );
  });

  it("separates erased white keylines from black art and ignores stationary borders", () => {
    for (const removed of [true, false]) {
      const src = sheet(7),
        paper = sheet(7);
      for (const x of [19, 78]) {
        rectangle(src, x - 5, 23, 38, 80, 252);
        rectangle(src, x, 28, 28, 70, 7);
      }
      if (!removed) paper.data.set(src.data);
      const result = compare(["keylineInk"], () => {
        const ink = keylineInk(src, paper);
        return ink && [ink.src.data, ink.clean.data];
      });
      expect(Boolean(result)).toBe(removed);
    }
  });

  it("compares the proof separately from the display layer and restores halftone dots", () => {
    compare(["dotGuide", "restoreDots", "soundPrint", "soundProof"], () => {
      const raw = sheet(240),
        guide = sheet(5),
        layer = sheet(255);
      rectangle(raw, 10, 10, 108, 108, 24);
      for (let y = 14; y < 110; y += 6)
        for (let x = 14; x < 110; x += 6) rectangle(raw, x, y, 2, 2, 175);
      for (let i = 0; i < n; i++) layer.data[4 * i + 3] = i % 8 ? 255 : 0;
      const plain = letteringOnPaper(layer, guide);
      expect(restoreSoundInk(guide, sheet(255))).toBeUndefined();
      const apply = restoreSoundInk(guide, raw);
      expect(apply).toBeTypeOf("function");
      apply?.(layer);
      const dotted = Buffer.from(layer.data);
      for (let i = 0; i < n; i++)
        layer.data[4 * i + 3] = (i % width) % 28 < 8 ? 0 : 190 + (i % 66);
      printSoundInk(layer, { hollow: true, rim: 2.25, tone: 10, pen: 3.75 });
      return {
        guide: raw.data,
        dotted,
        print: layer.data,
        plain: plain.data,
        proof: letteringOnPaper(layer).data,
      };
    });
  });
}

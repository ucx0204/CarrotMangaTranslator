import { deepStrictEqual } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { PNG } from "pngjs";
import { assert, beforeAll, describe, expect, it, vi } from "vitest";
import * as binding from "../src/main/runtimeSupport/nativeRasterBinding";
import {
  erodeBinaryMask,
  distanceFromMaskBoundary,
} from "../src/main/bubbleLayout/bubbleDistanceTransform";
import { fillEnclosedMaskHoles } from "../src/main/bubbleLayout/bubbleMaskComponents";
import { refineBubbleSafeMask } from "../src/main/bubbleLayout/bubbleMaskRefinement";
import { createBubbleMaskOwnershipResolver } from "../src/main/bubbleLayout/bubbleMaskOwnership";
import { clipRegionsToOwnershipPartition } from "../src/main/bubbleLayout/bubbleRegionPartition";
import { refineKoharuBubbleMask } from "../src/main/bubbleLayout/koharuMaskRefinement";
import { visitMaskRuns } from "../src/main/maskRowRuns";
import { prepareFontMatchingBlockViews } from "../src/main/pipeline/fontMatchingPagePixelPreprocessing";
import { prepareFontExpressionSupport } from "../src/main/pipeline/fontMatchingExpressionSupport";
import { prepareFontTextureSupport } from "../src/main/pipeline/fontMatchingTextureSupport";
import { prepareCrossScriptProxySupport } from "../src/main/pipeline/fontMatchingCrossScriptProxySupport";
import { buildSourceFontCoreMask } from "../src/main/pipeline/sourceFontSizeRaster";
import { grow } from "../src/main/pipeline/ideogramLetteringPixels";
import {
  followLetteringInk,
  alignLetteringStrokes,
} from "../src/main/pipeline/ideogramLetteringAlignment";
import {
  registerTypesettingPatch,
  compositeRegisteredPatch,
} from "../src/main/pipeline/codexTypesettingRegistration";
import {
  createPoissonDomain,
  solvePoissonChannel,
} from "../src/main/inpainting/retouchPoisson";
import { QwenRepeatedGlyphs } from "../src/main/inpainting/qwenRepeatedGlyphs";
import { measuredPrintedKeyline } from "../src/main/inpainting/qwenPrintedKeyline";
import { recoverQwenPigment } from "../src/main/inpainting/qwenPrintedPigment";
import { measureQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { measureFlatDialoguePaper } from "../src/main/inpainting/flatDialoguePaper";
import { nativeKoharuTextInstance } from "../src/main/inpainting/koharuTypographyMask";
import { projectWindowMask } from "../src/main/inpainting/bubbleLayoutConstraintMask";
import { mergeMaskIntoPage } from "../src/main/inpainting/maskGeometry";
import {
  compositeGeneratedPageWithWindowMasks,
  blendGeneratedPage,
} from "../src/main/inpainting/pageMaskComposite";
import {
  buildLocalMask,
  maskBoundsInRect,
  compositeFluxOutput,
} from "../src/main/inpainting/imageRaster";

// Redirect only the development binary lookup. Keep the production Koffi
// signatures and all application paths intact, even in a clean test shard.
vi.mock("node:path", async (original) => {
  const path = await original<typeof import("node:path")>();
  return {
    ...path,
    join: (...args: string[]) =>
      args.length === 2 &&
      args[1] === "../../app-runtime" &&
      path.basename(args[0]) === "runtimeSupport"
        ? path.resolve("tools/carrot-raster/target/release")
        : path.join(...args),
  };
});

type Kernel = keyof NonNullable<ReturnType<typeof binding.acquireRaster>>;
function compare<T>(kernels: Kernel[], run: () => T) {
  const lib = binding.acquireRaster();
  assert(lib);
  const use = vi.spyOn(binding, "acquireRaster");
  try {
    use.mockReturnValue(null);
    const portable = run();
    const used = new Set<string>();
    use.mockReturnValue(
      new Proxy(lib, {
        get(target, key, receiver) {
          const method = Reflect.get(target, key, receiver);
          if (typeof method !== "function") return method;
          return (...args: unknown[]) => {
            const status = method(...args);
            if (status !== -1) used.add(String(key));
            return status;
          };
        },
      }),
    );
    const result = run();
    for (const k of kernels) expect(used.has(k), k).toBe(true);
    deepStrictEqual(result, portable);
    return result;
  } finally {
    use.mockRestore();
  }
}

const width = 128,
  height = 128,
  size = { width, height },
  n = width * height;
const frame = { x: 0, y: 0, w: width, h: height };
const word = { x: 24, y: 24, w: 80, h: 80 };
const ink = Uint8Array.from({ length: n }, (_, i) => {
  const x = i % width,
    y = Math.floor(i / width);
  return Number(
    x >= 30 &&
      x < 99 &&
      y >= 30 &&
      y < 99 &&
      x % 24 < 17 &&
      y % 24 < 18 &&
      (x % 24 < 6 || y % 24 < 6 || y % 24 > 13),
  );
});
function raster() {
  const bgra = Buffer.alloc(n * 4 + 3, 255).subarray(3);
  for (let i = 0; i < n; i++) if (ink[i]) bgra.fill(17, i * 4, i * 4 + 3);
  return bgra;
}
const box = { x: 125, y: 125, w: 750, h: 750 };
const supported =
  (process.platform === "win32" && process.arch === "x64") ||
  (process.platform === "darwin" && process.arch === "arm64");
describe.runIf(supported)(
  "built raster library through the application",
  () => {
    beforeAll(() => {
      execFileSync(
        "cargo",
        [
          "build",
          "--release",
          "--locked",
          "--offline",
          "--target-dir",
          "target",
        ],
        {
          cwd: resolve("tools/carrot-raster"),
          windowsHide: true,
          stdio: "pipe",
        },
      );
      expect(binding.acquireRaster()?.maskComponents).toBeTypeOf("function");
    }, 120000);

    it("preserves row visitation, diagonal connectivity and balloon ownership", () => {
      const m = Uint8Array.from(ink, (_, i) =>
        Number(Math.hypot((i % width) - 65, Math.floor(i / width) - 63) < 55),
      );
      const owners = [
        { x: 36, y: 42, w: 16, h: 42 },
        { x: 77, y: 44, w: 16, h: 42 },
      ];
      const mask = {
        ...size,
        logits: Float32Array.from(m, (on) => (on ? 1 : -1)),
      };
      const prompt = {
        imageWidth: width,
        imageHeight: height,
        bubbleBox: frame,
        promptBoxes: owners,
        fontSizePx: 18,
        outlineWidthPx: 2,
        policy: "balanced" as const,
      };
      compare(
        [
          "maskComponents",
          "balloonMask",
          "balloonDistances",
          "ownershipField",
          "partitionMask",
          "balloonFlood",
          "instanceMask",
        ],
        () => {
          const rows: unknown[] = [];
          for (const k of [4, 8] as const)
            visitMaskRuns(ink, width, height, k, 1, (runs, area, rect) =>
              rows.push([[...runs], area, rect]),
            );
          const ownership = createBubbleMaskOwnershipResolver(width, height)(
            mask,
            owners[0],
            [owners[1]],
          );
          const parts = clipRegionsToOwnershipPartition(
            [
              {
                ...size,
                mask: m,
                area: m.reduce((a, b) => a + b, 0),
                bounds: frame,
              },
            ],
            {
              ownerBox: owners[0],
              competingOwnerBoxes: [owners[1]],
              competingBubbleBoxes: [],
              clipBox: frame,
              scope: "full",
              gapPx: 1,
              ownerCount: 2,
              maskOwnership: ownership,
              sharedGroupId: "twins",
            },
          );
          const bitmap = raster();
          for (let i = 0; i < n; i++)
            if (!m[i]) bitmap.fill(20, 4 * i, 4 * i + 3);
          return {
            rows,
            parts,
            ownership,
            eroded: erodeBinaryMask(m, width, height, 1),
            filled: fillEnclosedMaskHoles(m, width, height),
            distances: distanceFromMaskBoundary(m, width, height),
            safe: refineBubbleSafeMask({
              ...prompt,
              bitmap,
              repairOriginalTextInk: true,
            }),
            refined: refineKoharuBubbleMask({
              ...prompt,
              mask,
              sourceEraseMask: true,
            }),
          };
        },
      );
    });

    it("keeps RGB tensors, source font size, OCR glyph support, expression and texture cells identical", () => {
      const page = { ...size, bgra: raster() };
      const data = compare(
        [
          "fontCore",
          "fontMorphology",
          "fontInk",
          "fontForeground",
          "fontView",
          "expressionCells",
          "textureCells",
          "glyphSupport",
        ],
        () => ({
          block: prepareFontMatchingBlockViews(page, box),
          size: buildSourceFontCoreMask(page, box),
          expression: prepareFontExpressionSupport(page, box),
          texture: prepareFontTextureSupport(page, box),
          glyphs: prepareCrossScriptProxySupport(page, box, {
            contractVersion: "font-matching-source-glyph-input-v1",
            source: "semantic_ocr_geometry_and_count_only",
            direction: "vertical",
            lines: [],
            fallbackGlyphCount: 3,
          }),
        }),
      );
      expect(data.block?.pixelValues.length).toBe(224 * 224 * 9);
      expect(data.expression?.count).toBeGreaterThan(0);
    });

    it("preserves paper decisions, printed glyphs and empty screens", () => {
      const bitmap = raster();
      const tone = Uint8Array.from(ink, (x) => (x ? 17 : 255));
      const detection = {
        box: [0, 0, width, height] as [number, number, number, number],
        label: "text" as const,
        labelId: 1 as const,
        score: 1,
        mask: { ...size, logits: Float32Array.from(ink, (p) => (p ? 1 : -1)) },
      };
      const run = (bg: Buffer, t: Uint8Array) => {
        const classifier = new QwenRepeatedGlyphs(bg, size, {
          imageWidth: width,
          imageHeight: height,
          detections: [detection],
        });
        return {
          key: measuredPrintedKeyline(frame, ink, Float32Array.from(t), true),
          pigment: recoverQwenPigment(t, width, height),
          repeated: classifier.complete({ bounds: frame, data: ink }, word),
          text: nativeKoharuTextInstance(detection, size),
          flat: measureFlatDialoguePaper(bg, width, frame, word),
          gradient: measureQwenPaperGradient(bg, width, frame, word),
        };
      };
      compare(
        [
          "printedKeyline",
          "printedPigment",
          "printedGlyphs",
          "flatDialogue",
          "fitPaper",
        ],
        () => [
          run(bitmap, tone),
          run(Buffer.alloc(4 * n, 255), new Uint8Array(n).fill(255)),
        ],
      );
    });

    it("matches page and local masks, including binary and overlapping feathered blends", () => {
      const patch = { bounds: frame, data: ink },
        rect = { x: 14, y: 20, w: 82, h: 86 };
      const generated = Buffer.from(
        Uint8Array.from({ length: n * 4 }, (_, i) => (i * 17 + 13) % 251),
      );
      compare(
        [
          "projectMask",
          "maskBounds",
          "square",
          "blendBinary",
          "alphaLayer",
          "blendSparse",
          "blendPatch",
        ],
        () => {
          const page = new Uint8Array(n);
          mergeMaskIntoPage(page, width, frame, ink);
          const local = projectWindowMask(patch, rect);
          const binary = raster(),
            mixed = raster(),
            flux = raster();
          blendGeneratedPage(binary, generated, ink);
          compositeGeneratedPageWithWindowMasks({
            ...size,
            bitmap: mixed,
            generated,
            compositeMasks: [patch, { bounds: rect, data: local }],
            compositeFeatherPx: [2, 6],
          });
          compositeFluxOutput(
            flux,
            generated,
            ink,
            width,
            frame,
            3,
            rect,
            undefined,
            true,
          );
          return {
            page,
            local,
            full: buildLocalMask(ink, width, frame, 2),
            bounds: maskBoundsInRect(ink, width, frame),
            binary,
            mixed,
            flux,
          };
        },
      );
    });

    it("preserves lettering and registered patch pixels at the edge of the edit", () => {
      const pixels = Uint8Array.from(ink, (on) => on * 255);
      compare(
        [
          "alignInk",
          "followInk",
          "growAlpha",
          "fitRegistration",
          "compositeRegistered",
        ],
        () => {
          const guide = new PNG(size),
            layer = new PNG(size);
          guide.data.set(raster());
          for (let i = 0; i < n; i++)
            layer.data[4 * i + 3] = pixels[(i + 1) % n];
          alignLetteringStrokes(guide, layer, 232);
          const base = { ...size, data: raster() },
            other = { ...size, data: raster() };
          other.data.fill(31, 4 * (width * 55 + 50), 4 * (width * 55 + 65));
          const fit = registerTypesettingPatch(base, other, word, ink);
          compositeRegisteredPatch(
            base,
            other,
            word,
            { x: 0, y: 0 },
            fit.transform,
            ink,
          );
          return {
            layer: layer.data,
            follow: followLetteringInk(pixels, pixels, width, 5),
            outline: grow(pixels, width, height, 3),
            fit,
            result: base.data,
          };
        },
      );
    });

    it("retains solved channels and resumes if the native module is lost after planning", () => {
      const points = Int32Array.from(
        { length: 42 * 32 },
        (_, i) => (Math.floor(i / 42) + 4) * width + (i % 42) + 9,
      );
      const boundary = (p: number) => ((p * 37) % 255) / 255;
      const create = () => createPoissonDomain(points, width);
      const solve = (domain: ReturnType<typeof create>) =>
        solvePoissonChannel(domain, boundary, () => {});
      const expected = compare(["poissonPlan", "poissonStep"], () =>
        solve(create()),
      );
      const level = create();
      expect(level.plan).toBeDefined();
      const use = vi.spyOn(binding, "acquireRaster").mockReturnValue(null);
      try {
        deepStrictEqual(solve(level), expected);
      } finally {
        use.mockRestore();
      }
    });
  },
);

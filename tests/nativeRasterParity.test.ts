import { verifyNaturalLines } from "./nativeNaturalLinesParity.fixture";
import { verifyPageContextParity } from "./nativePageContextParity.fixture";
import { verifyRepairChecksParity } from "./nativeRepairChecksParity.fixture";
import { verifyInkSurfaceParity } from "./nativeInkResizeParity.fixture";
import { verifyBalloonLayoutStages } from "./nativeBalloonLayoutParity.fixture";
import { verifyPaperEdgesStages } from "./nativePaperEdgesParity.fixture";
import { verifyInkRenderStages } from "./nativeInkRenderParity.fixture";
import { verifyPageExchangeStages } from "./nativePageExchangeParity.fixture";
import { verifyBalloonOpacity } from "./nativeBalloonOpacityParity.fixture";
import { verifyRegisteredPaperStages } from "./nativeRegisteredPaperParity.fixture";
import { verifyDisplayPalette } from "./nativeDisplayPaletteParity.fixture";
import { verifyDialogueFields } from "./nativeDialogueFieldsParity.fixture";
import { verifyDetectorTileStages } from "./nativeDetectorTileParity.fixture";
import { verifyEditorLayersStages } from "./nativeEditorLayersParity.fixture";
import { verifyPrintedStrokesStages } from "./nativePrintedStrokesParity.fixture";
import { verifyEditSelectionStages } from "./nativeEditSelectionParity.fixture";
import { verifyModelResizeStages } from "./nativeModelResizeParity.fixture";
import { verifyFlatCandidateStages } from "./nativeFlatCandidateParity.fixture";
import { verifyOwnedCropStages } from "./nativeOwnedCropParity.fixture";
import { verifyReadingProofStages } from "./nativeReadingProofParity.fixture";
import { verifyReadingGeometryStages } from "./nativeReadingGeometryParity.fixture";
import { verifyPaperDetailStages } from "./nativePaperDetailParity.fixture";
import { verifyInkShapeStages } from "./nativeInkShapeParity.fixture";
import { verifyTitleStockStages } from "./nativeTitleStockParity.fixture";
import { verifySavedSoundStages } from "./nativeSavedSoundParity.fixture";
import { verifyBrushStages } from "./nativeBrushParity.fixture";
import { verifyConditionStages } from "./nativeConditionParity.fixture";
import { verifyPriorStages } from "./nativePriorParity.fixture";
import { verifyReadingLayoutStages } from "./nativeReadingLayoutParity.fixture";
import { verifyPaperRepairStages } from "./nativePaperRepairParity.fixture";
import { verifyLetterArtStages } from "./nativeLetterArtParity.fixture";
import { verifyDialogueStages } from "./nativeDialogueParity.fixture";
import { verifyBubbleStages } from "./nativeBubbleParity.fixture";
import { verifyPaperChecksStages } from "./nativePaperChecksParity.fixture";
import { verifyMirroredStages } from "./nativeMirroredParity.fixture";
import { verifyRingingStages } from "./nativeRingingParity.fixture";
import { verifyVoiceStages } from "./nativeVoiceParity.fixture";
import { verifyPsdStages } from "./nativePsdParity.fixture";
import { verifySoundPaperStages } from "./nativeSoundPaperParity.fixture";
import { verifyGlyphStages } from "./nativeGlyphParity.fixture";
import { verifyModelStages } from "./nativeModelParity.fixture";
import { verifyPageStages } from "./nativePageParity.fixture";
import { verifyFrameStages } from "./nativeFrameParity.fixture";
import { verifySourceStages } from "./nativeSourceParity.fixture";
import { verifySurfaceStages } from "./nativeSurfaceParity.fixture";
import { verifyClearanceStages } from "./nativeClearanceParity.fixture";
import { verifyWaveStages } from "./nativeWaveParity.fixture";
import { verifyWindowStages } from "./nativeWindowParity.fixture";
import { verifyLetteringStages } from "./nativeLetteringParity.fixture";
import { verifyArtworkStages } from "./nativeArtworkParity.fixture";
import { verifyScreenStages } from "./nativeScreenParity.fixture";
import { verifyCaptionStages } from "./nativeCaptionParity.fixture";
import {
  rasterSampledRetouch,
  retouchPatchChanged,
  applyRetouchPatch,
  updateRetouchDifferenceMask,
} from "../src/main/inpainting/sampledRetouchRaster";
import {
  applyRetouchEllipse,
  applyRetouchRectangle,
  applyRetouchStroke,
  buildMaskFromStrokes,
} from "../src/main/inpainting/rasterMasks";
import {
  compare,
  width,
  height,
  size,
  n,
  frame,
  word,
  ink,
  raster,
} from "./nativeRasterCompare.fixture";
import { verifyPaperStages } from "./nativePaperParity.fixture";
import { deepStrictEqual } from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { PNG } from "pngjs";
import { beforeAll, describe, expect, it, vi } from "vitest";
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
import { visitMaskRuns, cropMaskRuns } from "../src/main/maskRowRuns";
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
vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));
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

const box = { x: 125, y: 125, w: 750, h: 750 };
const supported =
  (process.platform === "win32" && process.arch === "x64") ||
  (process.platform === "darwin" && process.arch === "arm64");
describe.runIf(supported)(
  "built raster library through the application",
  () => {
    // A cold release build can take several minutes alongside the coverage workers.
    beforeAll(async () => {
      await promisify(execFile)(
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
          timeout: 300_000,
        },
      );
      expect(binding.acquireRaster()?.maskComponents).toBeTypeOf("function");
    }, 330_000);

    it("crops unsorted component spans in page coordinates without spilling across rows", () => {
      const rect = { x: 13, y: 11, w: 80, h: 88 };
      const runs = Array.from({ length: 88 }, (_, i) => {
        const row = (98 - i) * width;
        return [row + 13 + (i % 9), row + 93 - (i % 5)];
      }).flat();
      const result = compare(["cropRuns"], () =>
        cropMaskRuns(runs, width, rect),
      );
      expect(result.reduce((sum, v) => sum + v, 0)).toBe(
        runs.reduce((sum, v, i) => sum + (i % 2 ? v : -v), 0),
      );
    });

    it("keeps exact model planes on a non-square colour crop, including the context at a page edge", () => {
      const bgra = raster();
      for (let i = 0; i < n; i++) if (ink[i]) bgra[4 * i + 2] = 51;
      const page = { ...size, bgra };
      expect(
        compare(["cropBgra", "cropGlyph", "fontPlanes"], () =>
          prepareFontMatchingBlockViews(page, { x: 0, y: 20, w: 902, h: 975 }),
        ),
      ).not.toBeNull();
    });

    it("keeps the existing font resampler when a runtime lacks the newer sampling method", () => {
      const lib = binding.acquireRaster();
      if (!lib || !lib.fontView) throw Error("Missing font view kernel");
      const page = { ...size, bgra: raster() };
      const expected = prepareFontMatchingBlockViews(page, box);
      expect(expected).not.toBeNull();
      const fontView = vi.fn(lib.fontView);
      const legacy = { ...lib, fontView };
      delete legacy.fontAxis;
      delete legacy.fontPlanes;
      const sample = vi.fn(lib.fontSamples);
      const stub = vi
        .spyOn(binding, "acquireRaster")
        .mockReturnValue({ ...legacy, fontSamples: sample });
      try {
        deepStrictEqual(prepareFontMatchingBlockViews(page, box), expected);
        expect(sample).toHaveBeenCalled();
      } finally {
        stub.mockRestore();
      }
      delete legacy.fontSamples;
      const use = vi.spyOn(binding, "acquireRaster").mockReturnValue(legacy);
      try {
        deepStrictEqual(prepareFontMatchingBlockViews(page, box), expected);
        expect(fontView).toHaveBeenCalled();
      } finally {
        use.mockRestore();
      }
    });
    verifyBalloonLayoutStages();
    verifyNaturalLines();
    verifyPaperEdgesStages();
    verifyInkRenderStages();
    verifyPageExchangeStages();
    verifyPageContextParity();
    verifyRepairChecksParity();
    verifyInkSurfaceParity();
    verifyPaperStages();
    verifyFrameStages();
    verifyPageStages();
    verifyRegisteredPaperStages();
    verifyDisplayPalette();
    verifyBalloonOpacity();
    verifyDialogueFields();
    verifyDetectorTileStages();
    verifyEditorLayersStages();
    verifyPrintedStrokesStages();
    verifyEditSelectionStages();
    verifyModelResizeStages();
    verifyFlatCandidateStages();
    verifyOwnedCropStages();
    verifyReadingProofStages();
    verifyReadingGeometryStages();
    verifyPaperDetailStages();
    verifyInkShapeStages();
    verifyTitleStockStages();
    verifySavedSoundStages();
    verifyBrushStages();
    verifyConditionStages();
    verifyPriorStages();
    verifyReadingLayoutStages();
    verifyPaperRepairStages();
    verifyLetterArtStages();
    verifyDialogueStages();
    verifyBubbleStages();
    verifyPaperChecksStages();
    verifyMirroredStages();
    verifyRingingStages();
    verifyVoiceStages();
    verifyPsdStages();
    verifySoundPaperStages();
    verifyGlyphStages();
    verifyModelStages();
    verifySourceStages();
    verifySurfaceStages();
    verifyClearanceStages();
    verifyWaveStages();
    verifyWindowStages();
    verifyLetteringStages();
    verifyArtworkStages();
    verifyScreenStages();
    verifyCaptionStages();

    it("shares the same geometry for manual masks, MCP shapes, painting and restoration", () => {
      const points = [
        { x: 0, y: 0 },
        { x: 63, y: 111 },
        { x: 64, y: 11 },
        { x: 121, y: 11 },
        { x: 121, y: 11 },
      ];
      const ellipse = {
        kind: "ellipse" as const,
        start: { x: 126.5, y: 90 },
        end: { x: 83.3, y: 77.5 },
      };
      const rectangle = {
        kind: "rectangle" as const,
        start: { x: -4, y: 77 },
        end: { x: 14.5, y: 144 },
      };
      const paint = { r: 116, g: 38, b: 94 };
      for (const radius of [2, 7, 35, 180]) {
        const mask = compare(["drawMask"], () =>
          buildMaskFromStrokes([{ points, radiusPx: radius }], width, height, [
            ellipse,
            rectangle,
          ]),
        );
        const image = compare(["retouch"], () => {
          const bitmap = Buffer.alloc(n * 4);
          applyRetouchStroke(
            bitmap,
            bitmap,
            width,
            height,
            points,
            radius,
            "paint",
            paint,
          );
          applyRetouchEllipse(
            bitmap,
            bitmap,
            width,
            height,
            ellipse,
            "paint",
            paint,
          );
          applyRetouchRectangle(
            bitmap,
            bitmap,
            width,
            height,
            rectangle,
            "paint",
            paint,
          );
          return bitmap;
        });
        deepStrictEqual(
          mask,
          Uint8Array.from(mask, (_, i) => Number(image[i * 4 + 2] === 116)),
        );
        compare(["retouch"], () => {
          const restored = Buffer.from(image),
            source = Buffer.from(image);
          for (let i = 0; i < source.length; i++) source[i] = (i * 27) % 251;
          applyRetouchStroke(
            restored,
            source,
            width,
            height,
            points,
            radius,
            "restore",
            null,
          );
          applyRetouchEllipse(
            restored,
            source,
            width,
            height,
            ellipse,
            "restore",
            null,
          );
          return restored;
        });
      }
    });

    it("preserves clone and heal strokes across tile seams on partially transparent art", () => {
      const w = 323,
        h = 285;
      const raw = Uint8Array.from(
        { length: w * h * 4 },
        (_, i) => ((i * 1301 + Math.floor(i / 7)) % 263) & 255,
      );
      const current = Uint8Array.from(
        raw,
        (v, i) => v ^ (i % 4 === 3 ? 0 : 23),
      );
      const stroke = {
        radiusPx: 8,
        points: [
          { x: 208, y: 252 },
          { x: 260.25, y: 255.6 },
          { x: 274.7, y: 259.6 },
          { x: 210, y: 252.1 },
        ],
      };
      for (const mode of ["clone", "heal"] as const) {
        const settings = {
          source: "current" as const,
          offset: { x: 14, y: -16 },
          opacity: 0.713,
          hardness: 0.52,
        };
        const run = () => {
          const dst = current.slice();
          const src = mode === "clone" ? dst : raw;
          let checks = 0;
          const patch = rasterSampledRetouch(
            dst,
            src,
            w,
            h,
            stroke,
            settings,
            mode,
            () => {
              checks++;
            },
          );
          expect(retouchPatchChanged(dst, patch)).toBe(true);
          applyRetouchPatch(dst, patch);
          expect(retouchPatchChanged(dst, patch)).toBe(false);
          const mask = new Uint8Array(w * h),
            full = mask.slice();
          updateRetouchDifferenceMask(current, dst, mask, patch.positions, 255);
          updateRetouchDifferenceMask(current, dst, full, undefined, 255);
          deepStrictEqual(mask, full);
          // Poisson checks cancellation between native batches and between
          // portable iterations. Both paths must poll throughout this stroke.
          expect(checks).toBeGreaterThan(70);
          return { patch, dst, mask };
        };
        compare(
          [
            "sampleTile",
            "sampleBlend",
            "sampleApply",
            "sampleChanged",
            "sampleDifference",
          ],
          run,
        );
      }
    });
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
          "layoutRegions",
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
          "cropBgra",
          "cropGlyph",
          "fontCore",
          "fontMorphology",
          "fontInk",
          "fontForeground",
          "fontPlanes",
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
          "glyphCandidates",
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
          "registrationReport",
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

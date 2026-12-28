import { expect, it } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { measureIdeogramDisplay } from "../src/main/inpainting/ideogramDisplayInk";
import {
  completeClippedBrush,
  separateSoundReading,
} from "../src/main/inpainting/ideogramBrushEdges";
import { resolvePrintSelection } from "../src/main/inpainting/ideogramOutline";
import { resolvePatternFluxCompositePlan } from "../src/main/inpainting/patternFluxCompositePlan";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import {
  selectedInkPlan,
  type FluxPlanOptions,
} from "../src/main/inpainting/qwenSelectedPlan";
import type { PixelRect } from "../src/main/inpainting/maskGeometry";
import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";

type RGB = [number, number, number];
function fill(bounds: PixelRect) {
  return { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(1) };
}
function example() {
  const width = 900,
    height = 1200;
  const sourceRect = { x: 80, y: 60, w: 640, h: 170 };
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.textRole = "sound";
  const { x, y, w, h } = sourceRect;
  block.bbox = {
    x: (x / width) * 1000,
    y: (y / height) * 1000,
    w: (w / width) * 1000,
    h: (h / height) * 1000,
  };
  const bitmap = Buffer.alloc(
    4 * width * height,
    Buffer.from([30, 30, 30, 255]),
  );
  const options = {
    width,
    height,
    sourceRect,
    page,
    block,
    bitmap,
    conditionOnTypography: true,
    fallbackConstraint: null,
    regionMask: fill({ x: 60, y: 40, w: 680, h: 210 }),
    segmentation: { imageWidth: width, imageHeight: height, detections: [] },
  } satisfies FluxPlanOptions;
  const face = new Uint8Array(w * h);
  for (let row = 20; row < h - 20; row++)
    for (let col = 20; col < w; col += 100)
      face.fill(1, row * w + col, row * w + Math.min(w, col + 35));
  const d = distanceToMask(face, w, h);
  function color(fn: (radius: number, x: number, y: number) => RGB) {
    for (let i = 0; i < face.length; i++) {
      const y = Math.floor(i / w),
        x = i % w;
      bitmap.set(
        fn(d[i], x, y),
        4 * ((sourceRect.y + y) * width + sourceRect.x + x),
      );
    }
  }
  const mask = (pad: number) => ({
    bounds: sourceRect,
    data: Uint8Array.from(d, (v) => Number(v <= pad)),
  });
  return { options, color, mask };
}

it("preserves common plans for dialogue, explicit ownership, disabled measurement and transparent selections", () => {
  const { options: o, color } = example();
  color((d) => (d <= 12 ? [240, 243, 251] : [77, 32, 150]));
  const compare = (args: FluxPlanOptions) => {
    const got = resolvePrintSelection(args, true);
    const before = resolvePatternFluxCompositePlan(args);
    expect(got.modelMask.bounds).toEqual(before.modelMask.bounds);
    expect(Buffer.from(got.modelMask.data).equals(before.modelMask.data)).toBe(
      true,
    );
    expect(got.featherPx).toBe(before.featherPx);
  };
  compare({ ...o, block: { ...o.block, textRole: "ordinary" } });
  compare({ ...o, regionOnly: true });
  compare({ ...o, outlinedReading: o.regionMask });
  compare({ ...o, selectedBalloonConstraint: o.regionMask });
  compare({ ...o, conditionOnTypography: false });
  const old = resolvePrintSelection(o, false);
  expect(old.modelMask.bounds).toEqual(
    resolvePatternFluxCompositePlan(o).modelMask.bounds,
  );
  o.bitmap[4 * (o.width * o.sourceRect.y + o.sourceRect.x) + 3] = 0;
  expect(
    measureIdeogramDisplay(o, selectedInkPlan(o.regionMask)),
  ).toBeUndefined();
});

it("finds a repeated coloured face with a bright rim and reserves a smaller independent imprint", () => {
  const { options: o, color } = example();
  color((d, x, y) => {
    if (x >= 70 && x <= 78 && y >= 24 && y <= 120) return [130, 130, 130];
    if (!d) return [190, 120, 20];
    if (d <= 11) return [110, 211, 235];
    return [33, 32, 29];
  });
  const before = Buffer.from(o.bitmap);
  const got = measureIdeogramDisplay(o, selectedInkPlan(o.regionMask));
  expect(got?.constraint?.bounds).toEqual(o.sourceRect);
  if (!got?.constraint) return;
  expect(readWindowMaskPixel(got.compositeMask, 100, 100)).toBe(1);
  expect(readWindowMaskPixel(got.compositeMask, 143, 100)).toBe(1);
  expect(readWindowMaskPixel(got.constraint, 154, 100)).toBe(0);
  expect(readWindowMaskPixel(got.constraint, 145, 46)).toBe(0);
  expect(before.equals(o.bitmap)).toBe(true);
});

it("includes the light fringe of dark letters, omitting marks at the selection boundary", () => {
  const { options: o, color, mask } = example();
  color((d, x, y) =>
    x > 70 && x < 79 && y < 2
      ? [252, 251, 255]
      : !d
        ? [18, 13, 77]
        : d < 11
          ? [247, 251, 255]
          : [125, 44, 28],
  );
  const got = measureIdeogramDisplay(o, selectedInkPlan(mask(0)));
  expect(got?.constraint?.bounds).toEqual(o.sourceRect);
  if (!got) return;
  expect(readWindowMaskPixel(got.modelMask, 93, 95)).toBe(1);
  expect(got.featherPx).toBeGreaterThan(0);
  color(() => [180, 150, 120]);
  expect(measureIdeogramDisplay(o, selectedInkPlan(mask(0)))).toBeUndefined();
});

it("keeps the full run of white lettering, including thin tinted detail outside a partial shadow", () => {
  const { options: o, color, mask } = example();
  color((d, x, y) =>
    !d
      ? [255, 255, 255]
      : y === 165 && x > 156 && x < 606
        ? [198, 255, 248]
        : [117, 44, 15],
  );
  const partial = mask(0);
  partial.data.fill(0, Math.floor(partial.data.length / 3));
  const got = measureIdeogramDisplay(o, selectedInkPlan(partial));
  expect(got).toBeDefined();
  if (got) {
    expect(readWindowMaskPixel(got.compositeMask, 600, 190)).toBe(1);
    expect(readWindowMaskPixel(got.compositeMask, 440, 225)).toBe(1);
  }
});

it("reduces the feathered zone of a detected flat pigment only inside the existing constraints", () => {
  const { options: o, color, mask } = example();
  color((d) =>
    !d ? [238, 110, 12] : d <= 6 ? [245, 249, 252] : [124, 132, 142],
  );
  const before = {
    ...selectedInkPlan(mask(5), mask(24)),
    usesTypographySegmentation: true,
    featherPx: 23,
    constraint: mask(40),
  };
  const got = measureIdeogramDisplay(o, before);
  expect(got?.featherPx).toBeLessThan(before.featherPx);
  if (got?.constraint) {
    expect(readWindowMaskPixel(got.constraint, 87, 177)).toBe(1);
    expect(readWindowMaskPixel(got.constraint, 146 + 19, 177)).toBe(0);
    expect(
      got.compositeMask.data.every(
        (v, i) => !v || !!before.compositeMask.data[i],
      ),
    ).toBe(true);
  }
});

it("separates an independent narrow reading only at a safe distance from a dominant sound", () => {
  const { options: o } = example();
  const sound = makeFilledDetection("onomatopoeia", 1, [82, 60, 500, 230]);
  const word = makeFilledDetection("text", 0, [640, 110, 658, 186]);
  const input = {
    ...o,
    segmentation: { ...o.segmentation, detections: [sound, word] },
  };
  expect(separateSoundReading(input).segmentation?.detections).toEqual([sound]);
  expect(input.segmentation.detections).toHaveLength(2);
  word.box = [510, 110, 528, 186];
  expect(separateSoundReading(input)).toBe(input);
  input.segmentation.detections.push(sound);
  expect(separateSoundReading(input)).toBe(input);
});

it("repairs a flat clipped brush end on dark stock without crossing the selection or a transparent edge", () => {
  const { options: o } = example();
  const core = fill({ x: 99, y: 80, w: 70, h: 98 }),
    wide = fill({ x: 95, y: 80, w: 90, h: 112 });
  const plan = selectedInkPlan({ ...core, measuredBrush: true }, wide);
  expect(completeClippedBrush(o, plan)).toBeUndefined();
  for (let y = 72; y < 81; y++)
    for (let x = 111; x < 125; x++)
      o.bitmap.fill(255, 4 * (y * o.width + x), 4 * (y * o.width + x) + 3);
  const got = completeClippedBrush(o, plan);
  expect(got?.modelMask).toBe(plan.modelMask);
  if (got) {
    expect(readWindowMaskPixel(got.compositeMask, 116, 72)).toBe(1);
    expect(readWindowMaskPixel(got.compositeMask, 116, 59)).toBe(0);
    expect(readWindowMaskPixel(wide, 116, 72)).toBe(0);
  }
  o.bitmap[(72 * o.width + 114) * 4 + 3] = 0;
  expect(completeClippedBrush(o, plan)).toBeUndefined();
});

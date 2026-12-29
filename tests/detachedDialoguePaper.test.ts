import { expect, it } from "vitest";
import { measureDetachedDialogue } from "../src/main/inpainting/detachedDialoguePaper";
import {
  collectPaperGradient,
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { paperScene, plane } from "./fixtures/dialoguePaper";
import {
  automaticQwenPaper,
  makeFilledDetection,
} from "./koharuTypographyMask.fixture";

function printedLabel(reverse: boolean) {
  const scene = paperScene({ x: 80, y: 90, w: 148, h: 98 });
  const {
    b,
    word,
    paint,
    page,
    width,
    height,
    bitmap,
    segmentation,
    selection,
  } = scene;
  const index = (x: number, y: number) => y * width + x;
  const text = scene.detect("text", word, false);
  const owner = plane({ x: 70, y: 80, w: 172, h: 118 });
  const paper = reverse ? 0 : 255,
    ink = 255 - paper;
  const effect = makeFilledDetection("onomatopoeia", 1, [69, 143, 94, 212]);
  if (reverse) {
    paint(76, 81, 161, 122, paper);
    // White decoration on the dark background, outside the reading.
    paint(77, 110, 3, 6, ink);
    b.sourceDirection = "horizontal";
    b.sourceText = "月刊コミックス、発売開始";
  } else {
    b.bubbleLayout = scene.layout;
    selection.bubbleLayoutConstraintBlockIds = [b.id];
    selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
    segmentation.detections.push(effect);
    // A partly overlapping sound has its own native detector.
    paint(83, 150, 6, 34, ink);
    paint(72, 160, 19, 4, ink);
  }
  const expected = Buffer.from(bitmap);
  for (const x of [103, 139, 175, 206])
    for (const y of [102, 131, 160]) {
      paint(x, y, 12, 15, ink);
      for (let j = y; j < y + 15; j++)
        text.fill(10, index(x, j), index(x + 12, j));
    }
  if (reverse) {
    paint(220, 111, 6, 6, ink);
    text[index(220, 111)] = 10;
  }
  b.sourceFontSizeConfidence = 0.92;
  b.workflowOrigin = {
    geometryKey: workflowRegionKey(page, b),
    initialFontSize: 20,
  };
  automaticQwenPaper({ page, width, height, bitmap });
  const measure = () => measureDetachedDialogue(selection, b, word);
  return { ...scene, measure, expected, owner, index, effect, text };
}

it("never stages a registered label on a differently sized working image", () => {
  const { selection, b, word, width, height } = printedLabel(false);
  const ctx = createEmptyPatternMaskContext(width, height);
  for (const resized of [{ width: width + 1 }, { height: height - 1 }]) {
    expect(
      collectPaperGradient({ ...selection, ...resized }, b, word, ctx),
    ).toBe(false);
    expect(ctx.measuredPaper).toBeUndefined();
    expect(ctx.supplementalPaper).toBeUndefined();
    expect(ctx.pageMask.some(Boolean)).toBe(false);
  }
  expect(collectPaperGradient(selection, b, word, ctx)).toBe(true);
  expect(ctx.measuredPaper).toHaveLength(1);
});

it.each([true, false])(
  "erases only detector-confirmed strokes over opposite-colour paper (reverse %s)",
  (reverse) => {
    const { measure, bitmap, expected, selection, width } =
      printedLabel(reverse);
    const before = Buffer.from(bitmap);
    expect(measure()).toBeDefined();
    const context = buildPatternPageMask({ ...selection, mode: "flux-region" });
    expect(context.measuredPaper).toHaveLength(1);
    expect(context.inpaintWindows).toHaveLength(0);
    const result = Buffer.from(bitmap);
    pasteMeasuredPaper(context, result, width);
    const firstDifference = result.findIndex((v, i) => v !== expected[i]);
    expect(
      firstDifference < 0
        ? undefined
        : {
            x: Math.floor(firstDifference / 4) % width,
            y: Math.floor(firstDifference / (4 * width)),
            box: context.measuredPaper?.[0]?.patch.bounds,
          },
    ).toBeUndefined();
    expect(bitmap.equals(before)).toBe(true);
  },
);

it.each([
  "owner",
  "effect",
  "manual",
  "shared",
  "selection",
  "received",
  "shaded",
  "pen",
  "glyph",
])("abstains instead of borrowing unsupported strokes (%s)", (reason) => {
  const { measure, b, page, selection, owner, effect, paint, text, index } =
    printedLabel(false);
  if (reason === "owner") owner.data[(104 - 80) * 172 + 106 - 70] = 0;
  if (reason === "effect") effect.box = [82, 112, 114, 158];
  if (reason === "manual" && b.bubbleLayout) b.bubbleLayout.origin = "manual";
  if (reason === "shared")
    selection.sharedInpaintGroupIdsByBlock = { [b.id]: ["other"] };
  if (reason === "selection") selection.blockId = b.id;
  if (reason === "received") page.erasedWorkflowRegions = { [b.id]: "old" };
  if (reason === "shaded") paint(101, 101, 2, 16, 156);
  if (reason === "pen") paint(114, 49, 1, 128, 33);
  if (reason === "glyph")
    for (let y = 102; y < 117; y++)
      text.fill(-10, index(103, y), index(115, y));
  expect(measure()?.bounds).toBeUndefined();
});

it("does not delete a corner decoration when a punctuation reading is missing", () => {
  const { b, measure, page, bitmap, width, height } = printedLabel(true);
  b.sourceText = b.sourceText.replace("、", "");
  automaticQwenPaper({ page, bitmap, width, height });
  expect(measure()).toBeUndefined();
});

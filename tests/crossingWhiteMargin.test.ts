import { expect, it } from "vitest";
import { measureCrossingDialogue } from "../src/main/inpainting/crossingDialogueInk";
import { DialoguePrintMargins } from "../src/main/inpainting/dialoguePrintMargins";
import { readWindowMaskPixel as read } from "../src/main/inpainting/koharuTypographyMask";
import {
  appendPatternValidationBinding,
  createEmptyPatternMaskContext,
} from "../src/main/inpainting/patternMaskContext";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";

function crossing(radius = 7, count = 4) {
  const s = paperScene({ x: 150, y: 74, w: 48, h: 184 }, 42);
  const {
    b,
    page,
    word,
    width,
    height,
    bitmap,
    detect,
    paint,
    selection,
    layout,
    segmentation,
  } = s;
  const bounds = { x: 78, y: 175, w: 200, h: 145 };
  const owner = plane(bounds);
  selection.workflowDialogueRunId = received(page);
  selection.bubbleLayoutConstraintBlockIds = [b.id];
  selection.sharedInpaintGroupIdsByBlock = { [b.id]: ["joined"] };
  selection.blockIds = [b.id];
  b.bubbleLayout = {
    ...layout,
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
    sourceImageRevision: "original",
    modelId: "balloons",
  };
  detect("text", word);
  // The first strokes are printed over a midtone. The last one crosses
  // into the white balloon. A hairline and a neighbouring aside sit close.
  paint(120, 50, 100, 192, 217);
  for (let j = 0; j < count; j++) {
    const y = 84 + 44 * j;
    paint(160 - radius, y - radius, 26 + 2 * radius, 19 + 2 * radius, 255);
    paint(160, y, 26, 19, 11);
  }
  paint(146, 78, 1, 35, 28);
  detect("text", { x: 189, y: 84, w: 18, h: 24 });
  const edge = measureCrossingDialogue(
    { page, bitmap, word, owner, peers: [], reading: b.sourceText },
    segmentation,
  );
  if (!edge) throw Error("Fixture must produce registered detached print");
  selection.sourceEraseConstraintsByBlock = {
    [b.id]: { ...owner, outlinedReading: edge },
  };
  const context = createEmptyPatternMaskContext(width, height);
  context.inpaintWindowMasks.push(edge);
  context.inpaintWindowConstraints.push(edge);
  context.inpaintCompositeMasks.push(edge);
  appendPatternValidationBinding(context, b.id, edge, undefined);
  const apply = () => {
    new DialoguePrintMargins(page.blocks, true).apply(selection, context);
    return context.inpaintCompositeMasks[0];
  };
  return { ...s, edge, context, apply };
}
it("reveals the recovered art only in the measured white margin", () => {
  const { selection, bitmap, width } = crossing();
  const copy = Buffer.from(bitmap);
  const c = buildPatternPageMask({ ...selection, mode: "flux-region" });
  const model = c.inpaintWindowMasks[0],
    merged = c.inpaintCompositeMasks[0];
  expect(read(model, 154, 92)).toBe(0);
  expect(read(merged, 154, 92)).toBe(1);
  expect(c.inpaintWindowConstraints[0]).toBe(merged);
  expect(read(c.validationWindowMasks[0], 154, 92)).toBe(0);
  expect(read(merged, 146, 92)).toBe(0);
  expect(read(merged, 191, 92)).toBe(0);
  expect(read(merged, 150, 165)).toBe(0);
  expect(c.pageMask[92 * width + 154]).toBe(0);
  expect(bitmap.equals(copy)).toBe(true);
});
it("only extends a continuous repeated halo and leaves dark pixels untouched", () => {
  const scene = crossing();
  scene.paint(154, 92, 1, 1, 80);
  const mask = scene.apply();
  expect(read(mask, 154, 92)).toBe(0);
  expect(read(mask, 154, 93)).toBe(1);
  expect(scene.apply()).toBe(mask);
  const narrow = crossing(3);
  expect(narrow.apply()).toBe(narrow.edge);
});
type Sample = ReturnType<typeof crossing>;
const blocked: [string, (s: Sample) => void][] = [
  [
    "unsupported engine",
    (s) => {
      s.selection.measureIdeogramOutline = false;
    },
  ],
  [
    "prior erase",
    (s) => {
      s.page.inpaintedImagePath = "existing.png";
    },
  ],
  [
    "edited geometry",
    (s) => {
      if (s.b.bubbleLayout) s.b.bubbleLayout.origin = "manual";
    },
  ],
  [
    "protected pixels",
    (s) => {
      Object.assign(s.selection, { hasProtectedMask: true });
    },
  ],
  [
    "different workflow",
    (s) => {
      s.selection.workflowDialogueRunId = "stale";
    },
  ],
  [
    "no shared group",
    (s) => {
      s.selection.sharedInpaintGroupIdsByBlock = {};
    },
  ],
  [
    "a replaced ownership mask",
    (s) => {
      s.context.inpaintWindowConstraints[0] = null;
    },
  ],
  [
    "an isolated right parenthesis",
    (s) => {
      s.paint(150, 113, 48, 156, 255);
    },
  ],
  [
    "a colour illustration",
    (s) => {
      s.bitmap[4 * (s.width * 93 + 154)] = 80;
    },
  ],
  [
    "missing detector",
    (s) => {
      s.selection.typographySegmentation = undefined;
    },
  ],
  [
    "ambiguous detector",
    (s) => {
      s.detect("text", s.word);
    },
  ],
];
it.each(blocked)("respects %s", (name, change) => {
  const scene = crossing();
  change(scene);
  expect(scene.apply(), name).toBe(scene.edge);
});

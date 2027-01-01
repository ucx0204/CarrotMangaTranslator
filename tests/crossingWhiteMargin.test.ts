import { expect, it } from "vitest";
import { crossing } from "./fixtures/dialoguePaper";
import { readWindowMaskPixel as read } from "../src/main/inpainting/koharuTypographyMask";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";

it("reveals the recovered art only in the measured white margin", () => {
  const { selection, bitmap, width } = crossing();
  const copy = Buffer.from(bitmap);
  const c = buildPatternPageMask({ ...selection, mode: "flux-region" });
  const model = c.inpaintWindowMasks[0],
    merged = c.inpaintCompositeMasks[0];
  expect(read(model, 154, 92)).toBe(0);
  expect(read(merged, 154, 92)).toBe(1);
  expect(c.inpaintWindowConstraints[0]).toBe(merged);
  expect(model.verifyDialogue).toBeUndefined();
  expect(read(c.validationWindowMasks[0], 154, 92)).toBe(0);
  expect(read(merged, 146, 92)).toBe(0);
  expect(read(merged, 191, 92)).toBe(0);
  expect(read(merged, 150, 165)).toBe(0);
  expect(c.pageMask[92 * width + 154]).toBe(0);
  expect(bitmap.equals(copy)).toBe(true);
});
it("verifies an unexpanded edge without changing its original detector mask", () => {
  const { selection, edge } = crossing(3);
  const c = buildPatternPageMask({ ...selection, mode: "flux-region" });
  const model = c.inpaintWindowMasks[0];
  expect(model.verifyDialogue).toBe(true);
  expect(model.data).toBe(edge.data);
  expect(edge).not.toHaveProperty("verifyDialogue");
  expect(c.inpaintCompositeMasks[0]).toBe(model);
  expect(c.inpaintWindowConstraints[0]).toBe(model);
  expect(c.validationWindowMasks[0]).toBe(edge);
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

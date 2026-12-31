import { expect, it } from "vitest";
import { plane } from "./fixtures/dialoguePaper";
import { decoratedColumn as scene } from "./paperColumn.fixture";
import { decoratedBalloonPaper } from "../src/main/inpainting/decoratedBalloonPaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { emptySoundEffectReview } from "../src/shared/soundEffectReview";

it.each([
  ["ideogram", 1, true],
  ["qwen", 2, false],
  ["flux", 3, true],
] as const)(
  "preserves ornaments grouped with %s lettering",
  (model, count, question) => {
    const s = scene(model, count, question);
    expect(s.o.workflowDialogueRunId).toBe("original");
    const out = Buffer.from(s.bitmap);
    const context = buildPatternPageMask(s.o);
    const patch = context.measuredPaper?.[0]?.patch;
    expect(patch).toBeDefined();
    if (!patch) throw Error("Missing isolated print");
    expect(context.inpaintWindows).toHaveLength(0);
    pasteQwenPaperGradient(patch, out, s.width);
    expect(out.equals(s.clean)).toBe(true);
    expect(context.pageMask[65 * s.width + 124]).toBe(0);
    expect(context.pageMask[99 * s.width + 133]).toBe(1);
  },
);

type Scene = ReturnType<typeof scene>;
const refusals: [string, (s: Scene) => void][] = [
  ["uncertain stop", (s) => s.paint(138, s.y + 13, 4, 4, 255)],
  [
    "secondary text",
    (s) => {
      s.detect("text", s.word);
    },
  ],
  ["missing print", (s) => s.text.fill(-10)],
  ["missing balloon", (s) => s.bubble.fill(-10)],
  [
    "edited background",
    (s) => {
      s.page.inpaintedImagePath = "before.png";
    },
  ],
  [
    "manual selection",
    (s) => {
      s.o.workflowDialogueRunId = undefined;
    },
  ],
  [
    "protected near artwork",
    (s) => {
      s.o.hasProtectedMask = true;
    },
  ],
  [
    "reviewed sound effect",
    (s) => {
      s.page.soundEffectReview = {
        ...emptySoundEffectReview(),
        regions: [{ id: "dirty", detectorConfidence: 1, bbox: s.b.bbox }],
      };
    },
  ],
  ["an unregistered attached line", (s) => s.paint(128, 103, 4, 5, 130)],
  [
    "coloured paper",
    (s) => {
      s.bitmap[4 * (107 * s.width + 141)] = 160;
    },
  ],
  ["unmarked paper above the reading", (s) => s.paint(120, 60, 34, 33, 255)],
  [
    "an aligned leading glyph omitted by OCR",
    (s) => {
      s.paint(120, 60, 34, 33, 255);
      s.paint(132, 70, 16, 18, 18);
    },
  ],
  [
    "an incompatible terminal",
    (s) => {
      s.b.sourceText = "あ！";
    },
  ],
  [
    "a missing character",
    (s) => {
      s.b.sourceText = "ああ？";
    },
  ],
  [
    "untranslated sound",
    (s) => {
      s.b.textRole = "sound";
    },
  ],
  [
    "a second balloon",
    (s) => {
      s.detect("bubble", s.word);
    },
  ],
  [
    "a protected source",
    (s) => {
      s.o.sourceEraseConstraintsByBlock = undefined;
    },
  ],
  [
    "an owner outside the character",
    (s) => {
      s.o.sourceEraseConstraintsByBlock = { [s.b.id]: plane(s.word, 0) };
    },
  ],
  ["ink cut through text", (s) => s.paint(95, 101, 55, 2, 30)],
];
it.each(refusals)("keeps existing handling on %s", (_, change) => {
  const s = scene();
  change(s);
  expect(!!decoratedBalloonPaper(s.o, s.b)).toBe(false);
});

import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { decoratedBalloonPaper } from "../src/main/inpainting/decoratedBalloonPaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { emptySoundEffectReview } from "../src/shared/soundEffectReview";

type Options = Parameters<typeof buildPatternPageMask>[0];

function scene(model = "ideogram", count = 1, question = true) {
  const word = { x: 110, y: 54, w: 52, h: 84 + 20 * count };
  const s = paperScene(word, 20);
  const {
    b,
    page,
    detect,
    layout,
    paint,
    bitmap,
    width,
    height,
    segmentation,
  } = s;
  b.sourceText = "あ".repeat(count) + (question ? "？" : "！");
  b.sourceDirection = "horizontal";
  const workflowDialogueRunId = received(page);
  b.bubbleLayout = layout;
  const box = { x: 100, y: 65, w: 80, h: word.h };
  const bubble = detect("bubble", box);
  const text = detect("text", word, false);
  const draw = (x: number, y: number, w: number, h: number, mark = true) => {
    paint(x, y, w, h, 12);
    if (mark)
      for (let j = y; j < y + h; j++)
        text.fill(10, width * j + x, width * j + x + w);
  };
  draw(100, 90, 2, 52, false);
  draw(121, 64, 24, 4);
  draw(121, 65, 4, 17);
  draw(141, 65, 4, 17);
  draw(121, 80, 24, 4);
  draw(129, 73, 3, 3);
  draw(135, 73, 3, 3);
  draw(131, 87, 3, 3);
  const clean = Buffer.from(bitmap);
  for (let k = 0; k < count; k++) {
    const y = 98 + 20 * k;
    draw(132, y, 16, 3);
    draw(132, y, 4, 16);
    draw(132, y + 13, 16, 3);
  }
  const y = 98 + 20 * count;
  if (question) {
    draw(134, y, 12, 3);
    draw(143, y, 3, 9);
    draw(138, y + 6, 8, 3);
  }
  draw(138, y + (question ? 6 : 0), 4, question ? 5 : 11);
  draw(138, y + 13, 4, 4);
  const o: Options = {
    page,
    width,
    height,
    bitmap,
    mode: "flux-region",
    conditionOnTypography: model !== "flux",
    measureIdeogramOutline: model === "ideogram",
    measureQwenBrush: model === "qwen",
    workflowDialogueRunId,
    blockIds: [b.id],
    bubbleLayoutConstraintBlockIds: [b.id],
    typographySegmentation: segmentation,
    sourceEraseConstraintsByBlock: {
      [b.id]: { ...plane(box), outlinedReading: plane(word) },
    },
  };
  return { ...s, clean, bubble, text, y, o };
}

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

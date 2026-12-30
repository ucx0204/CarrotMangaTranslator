import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { measureCompactBalloon } from "../src/main/inpainting/compactBalloonPaper";
import { measureScreenedDialogue } from "../src/main/inpainting/screenedDialoguePaper";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";
import type { PaperSelection } from "../src/main/inpainting/qwenAutomaticDialogue";

function small(horizontal = false) {
  const rect = (x: number, y: number, w: number, h: number) =>
    horizontal ? { x: y, y: x, w: h, h: w } : { x, y, w, h };
  const word = rect(100, 103, 18, 26),
    bounds = rect(100, 100, 18, 32);
  const { page, b, layout, bitmap, width, paint, detect, selection } =
    paperScene(word, 8);
  b.sourceText = "はい";
  b.sourceDirection = horizontal ? "horizontal" : "vertical";
  const workflowDialogueRunId = received(page);
  b.bubbleLayout = layout;
  const { x, y, w, h } = bounds;
  const print = detect("text", word, false);
  detect("bubble", bounds);
  const owner = plane(bounds),
    core = plane(bounds, 0);
  const o: PaperSelection = {
    ...selection,
    blockIds: [b.id],
    workflowDialogueRunId,
    bubbleLayoutConstraintBlockIds: [b.id],
    sharedInpaintGroupIdsByBlock: { [b.id]: ["joint"] },
    sourceEraseConstraintsByBlock: { [b.id]: owner },
  };
  const plan: FluxPlan = {
    modelMask: core,
    constraint: plane(bounds),
    compositeMask: plane(bounds),
    featherPx: 1,
    speechBubble: true,
    usesTypographySegmentation: true,
  };
  paint(x - 2, y - 2, w + 4, h + 4, 12);
  paint(x, y, w, h, 254);
  const clean = Buffer.from(bitmap);
  const pos = (i: number, j: number) =>
    horizontal ? (i - 100) * w + j - 100 : (j - 100) * w + i - 100;
  const put = (i: number, j: number, gray: number, owned = false) => {
    const index = horizontal ? i * width + j : j * width + i;
    bitmap.fill(gray, 4 * index, 4 * index + 3);
    core.data[pos(i, j)] = Number(owned);
    print[index] = owned ? 10 : -10;
  };
  for (const top of [106, 118])
    for (let i = 105; i < 112; i++)
      for (let j = top; j < top + 7; j++) {
        if (i === 105) put(i, j, 166);
        else if (i === 106 || j === top + 5 || i === 110 || j === top + 1)
          put(i, j, 11, true);
      }
  put(112, 109, 234);
  return {
    o,
    b,
    plan,
    bitmap,
    clean,
    owner,
    core,
    put,
    pos,
    word,
    bounds,
    paint,
  };
}
type Example = ReturnType<typeof small>;
const patch = ({ o, b, plan }: Example) => measureCompactBalloon(o, b, plan);

it.each([false, true])(
  "recovers small print and its compression fringe without crossing the painted rim (horizontal=%s)",
  (horizontal) => {
    const f = small(horizontal);
    f.o.measureQwenBrush = horizontal;
    f.o.measureIdeogramOutline = !horizontal;
    const original = Buffer.from(f.bitmap);
    const result = measureScreenedDialogue(f.o, f.b, f.plan);
    if (!result || "residue" in result) throw Error("Expected compact paper");
    expect(f.bitmap.equals(original)).toBe(true);
    pasteQwenPaperGradient(result, f.bitmap, f.o.width);
    expect(f.bitmap.equals(f.clean)).toBe(true);
  },
);

it("satisfies validation without asking the model to redraw neighbouring balloons", () => {
  const { o, b } = small();
  const ctx = buildPatternPageMask({
    ...o,
    mode: "flux-region",
    collectSourceGlyphEvidence: true,
  });
  expect(ctx.inpaintWindows).toHaveLength(0);
  expect(ctx.validationBlockIds).toEqual([b.id]);
  expect(ctx.measuredPaper?.[0]?.patch).toBe(ctx.validationWindowMasks[0]);
});

it("permits distant punctuation but leaves a conflicting stop to its existing handler", () => {
  const f = small();
  const measure = (bounds: typeof f.bounds) =>
    measureScreenedDialogue(f.o, f.b, f.plan, [{ bounds }]);
  expect(measure({ x: 16, y: 26, w: 11, h: 16 })).toBeDefined();
  expect(measure(f.word)).toBeUndefined();
});

it("accounts for one isolated antialias pixel next to two registered strokes", () => {
  const f = small();
  f.put(113, 110, 212);
  expect(patch(f)).toBeDefined();
});

const refusals: [string, (v: Example) => void][] = [
  [
    "manual area",
    ({ o, b }) => {
      o.blockId = b.id;
    },
  ],
  [
    "old run",
    ({ o }) => {
      o.workflowDialogueRunId = "old";
    },
  ],
  [
    "hand-adjusted layout",
    ({ b }) => {
      if (b.bubbleLayout) b.bubbleLayout.origin = "manual";
    },
  ],
  [
    "existing output",
    ({ o }) => {
      o.page.inpaintedImagePath = "edited.png";
    },
  ],
  [
    "punctuation",
    ({ b }) => {
      b.sourceText = "!?";
    },
  ],
  [
    "single letter",
    ({ b }) => {
      b.sourceText = "は";
    },
  ],
  [
    "old source geometry",
    ({ b }) => {
      b.bbox.x += 0.4;
    },
  ],
  [
    "unknown detector",
    ({ plan }) => {
      plan.usesTypographySegmentation = false;
    },
  ],
  [
    "no bulb",
    ({ plan }) => {
      plan.speechBubble = false;
    },
  ],
  [
    "model without paper correction",
    ({ o }) => {
      o.measureIdeogramOutline = false;
    },
  ],
  [
    "oversized paper",
    ({ owner }) => {
      owner.bounds.w = 100;
    },
  ],
  [
    "wide OCR region",
    ({ b }) => {
      b.bbox.w = 300;
    },
  ],
  [
    "shifted page",
    ({ o }) => {
      o.width -= 2;
    },
  ],
  [
    "unbound owner",
    ({ o }) => {
      o.sourceEraseConstraintsByBlock = {};
    },
  ],
  [
    "hard constraint missing",
    ({ plan }) => {
      plan.constraint = null;
    },
  ],
  [
    "clipped composite",
    ({ plan, pos }) => {
      plan.compositeMask.data[pos(105, 108)] = 0;
    },
  ],
  [
    "outside core",
    ({ plan }) => {
      plan.modelMask = plane({ x: 4, y: 86, w: 1, h: 1 });
    },
  ],
  [
    "empty model mask",
    ({ core }) => {
      core.data.fill(0);
    },
  ],
  [
    "overlapping owner",
    ({ o }) => {
      o.sourceEraseConstraintsByBlock = {
        ...o.sourceEraseConstraintsByBlock,
        second: plane({ x: 105, y: 108, w: 1, h: 1 }),
      };
    },
  ],
  [
    "coloured art",
    ({ bitmap, o }) => {
      bitmap[4 * (112 * o.width + 106)] = 212;
    },
  ],
  [
    "leaking edge",
    ({ paint }) => {
      paint(97, 107, 4, 6, 255);
    },
  ],
  [
    "light grey screen",
    ({ paint }) => {
      paint(100, 100, 18, 6, 229);
      paint(100, 125, 18, 7, 229);
    },
  ],
  [
    "unselected pen",
    ({ put }) => {
      put(115, 115, 35);
    },
  ],
  [
    "unselected leading stroke",
    ({ put }) => {
      for (let i = 108; i < 112; i++) put(i, 104, 75);
    },
  ],
  [
    "paper margin missing",
    ({ put }) => {
      for (let i = 100; i <= 104; i++) put(i, 108, 16);
    },
  ],
  [
    "unselected inner stroke",
    ({ put }) => {
      for (let i = 106; i < 110; i++) put(i, 115, 85);
    },
  ],
  [
    "a long line passing through several letters",
    ({ put }) => {
      for (let j = 103; j < 128; j++) put(110, j, 75, true);
    },
  ],
  [
    "insufficient paper overlap",
    ({ owner }) => {
      for (let i = 0; i < owner.data.length; i++)
        if (i % 18 < 5 || i % 18 > 11) owner.data[i] = 0;
    },
  ],
  [
    "solid rectangular selection",
    ({ core }) => {
      core.data.fill(1);
    },
  ],
  [
    "single selected glyph",
    ({ put }) => {
      for (let j = 118; j < 125; j++)
        for (let i = 105; i < 112; i++) put(i, j, 254);
    },
  ],
];
it.each(refusals)("defers to the normal model for %s", (_, change) => {
  const f = small();
  change(f);
  const original = Buffer.from(f.bitmap);
  expect(Boolean(patch(f))).toBe(false);
  expect(f.bitmap.equals(original)).toBe(true);
});

import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { measureBoxedCaption } from "../src/main/inpainting/boxedDialoguePaper";
import { measureScreenedDialogue } from "../src/main/inpainting/screenedDialoguePaper";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";
import type { PaperSelection } from "../src/main/inpainting/qwenAutomaticDialogue";

// A compact time label masking a continuous screen, with a vertical stroke
// ending on both horizontal rules and one bit of unrelated pen at the side.
function card(slope = 0, registered = true) {
  const word = { x: 120, y: 125, w: 78, h: 84 };
  const f = paperScene(word, 40),
    { page, b, bitmap, selection, paint } = f;
  b.sourceText = "東";
  b.translatedText = "동쪽";
  const at = (x: number, y: number) =>
    [159 + x, 167 + y + Math.round(slope * x)] as const;
  const pos = (x: number, y: number) => {
    const [i, j] = at(x, y);
    return (j - word.y) * word.w + i - word.x;
  };
  const core = plane(word, Number(!registered));
  const o: PaperSelection = {
    ...selection,
    workflowDialogueRunId: received(page),
    blockIds: [b.id],
  };
  const plan: FluxPlan = {
    modelMask: core,
    compositeMask: plane(word),
    constraint: null,
    featherPx: 1,
    speechBubble: registered,
    usesTypographySegmentation: registered,
  };
  const owner = plane(word);
  if (registered) {
    plan.constraint = plane(word);
    o.sourceEraseConstraintsByBlock = { [b.id]: owner };
  }
  for (let y = -60; y <= 60; y++)
    for (let x = -60; x <= 60; x++) {
      const r = Math.max(Math.abs(x), Math.abs(y));
      const shade =
        r >= 39
          ? (x + y) % 2 === 0
            ? 17
            : 238
          : r >= 32 && r <= 36
            ? 15
            : 254;
      paint(...at(x, y), 1, 1, shade);
    }
  paint(...at(-30, 2), 5, 5, 25);
  const clean = Buffer.from(bitmap);
  function ink(x: number, y: number, v = 11) {
    paint(...at(x, y), 1, 1, v);
    core.data[pos(x, y)] = 1;
  }
  for (let i = -31; i <= 31; i++)
    for (let d = -2; d <= 2; d++) {
      ink(d, i);
      if (Math.abs(i) <= 21) {
        ink(i, -17 + d);
        ink(i, d);
        ink(i, 17 + d);
        ink(-17 + d, i);
        ink(17 + d, i);
      }
    }
  ink(3, 27, 231);
  return { ...f, at, o, plan, core, owner, pos, clean };
}
type Scene = ReturnType<typeof card>;
function applyCard({ o, b, plan, bitmap, width }: Scene) {
  const patch = measureScreenedDialogue(o, b, plan);
  if (!patch || "residue" in patch)
    throw new Error("Expected the printed card to be restored");
  const out = Buffer.from(bitmap);
  pasteQwenPaperGradient(patch, out, width);
  return out;
}
it.each([0, 0.11, -0.13])(
  "keeps the handwritten frame and every outside dot at slope %s",
  (slope) => {
    const f = card(slope, slope === 0),
      before = Buffer.from(f.bitmap);
    const output = applyCard(f);
    expect(output.equals(f.clean)).toBe(true);
    expect(f.bitmap.equals(before)).toBe(true);
    f.o.measureQwenBrush = true;
    f.o.measureIdeogramOutline = false;
    expect(applyCard(f).equals(output)).toBe(true);
  },
);
it("certifies an unboxed detector result without acquiring a new model window", () => {
  const f = card(0.08, false);
  const c = buildPatternPageMask({
    ...f.o,
    mode: "flux-region",
    collectSourceGlyphEvidence: true,
  });
  expect(c.inpaintWindows).toHaveLength(0);
  expect(c.validationBlockIds).toEqual([f.b.id]);
  expect(c.measuredPaper?.[0]?.patch).toBe(c.validationWindowMasks[0]);
  const r = c.measuredPaper?.[0].patch;
  if (!r) throw Error("Expected verified ink");
  const out = Buffer.from(f.bitmap);
  pasteQwenPaperGradient(r, out, f.width);
  expect(out.equals(f.clean)).toBe(true);
});
const measure = ({ o, b, plan }: Scene) => measureBoxedCaption(o, b, plan);
it.each([
  ["broken frame", (f: Scene) => f.paint(154, 126, 14, 12, 254)],
  ["outer shadow", (f: Scene) => f.paint(129, 136, 60, 61, 195)],
  ["solid gap", (f: Scene) => f.paint(134, 145, 52, 53, 10)],
  ["unregistered source", (f: Scene) => f.core.data.fill(0)],
  [
    "wrong reading",
    (f: Scene) => {
      f.b.sourceText = "日中";
    },
  ],
  [
    "second stage",
    (f: Scene) => {
      f.page.inpaintedImagePath = "saved.png";
    },
  ],
  [
    "stale receipt",
    (f: Scene) => {
      f.b.translatedText = "서쪽";
    },
  ],
  [
    "unscoped",
    (f: Scene) => {
      f.o.workflowDialogueRunId = undefined;
    },
  ],
  [
    "shared",
    (f: Scene) => {
      f.plan.sharedDialogueIds = ["joint"];
    },
  ],
  [
    "manual selection",
    (f: Scene) => {
      f.o.blockId = f.b.id;
    },
  ],
  ["stencil too small", (f: Scene) => f.plan.compositeMask.data.fill(0)],
  [
    "another caption",
    (f: Scene) => f.page.blocks.push({ ...f.b, id: "other" }),
  ],
  [
    "too steep",
    (f: Scene) => {
      f.bitmap.set(card(0.36, false).bitmap);
    },
  ],
  [
    "other ownership",
    (f: Scene) => {
      f.o.sourceEraseConstraintsByBlock = { other: plane(f.word) };
    },
  ],
  ["clipped", (f: Scene) => f.owner.data.fill(0)],
  [
    "colour spot",
    (f: Scene) => {
      f.bitmap[(f.width * 167 + 159) * 4] = 241;
    },
  ],
  ["art only", (f: Scene) => f.bitmap.set(f.clean)],
  [
    "weak line",
    (f: Scene) => {
      f.bitmap.set(f.clean);
      f.paint(147, 154, 25, 26, 16);
    },
  ],
] as const)("refuses ambiguous or unapproved frame (%s)", (_, alter) => {
  const f = card();
  alter(f);
  expect(measure(f)).toBeUndefined();
});
it("preserves a small holdout in the detected, selected and approved masks", () => {
  const f = card();
  const blocked = [f.pos(0, 0), f.pos(0, 1), f.pos(0, 2), f.pos(0, 3)];
  const extra = plane(f.word, 0);
  const constraint = f.plan.constraint;
  if (!constraint) throw Error("Expected protected region");
  const masks = [f.owner, constraint, f.plan.compositeMask];
  masks.forEach((m, i) => {
    m.data[blocked[i]] = 0;
  });
  extra.data[blocked[3]] = 1;
  f.o.sourceEraseConstraintsByBlock = { [f.b.id]: f.owner, extra };
  const result = applyCard(f);
  const want = Buffer.from(f.clean);
  for (const j of blocked) {
    const k =
      4 *
      ((f.word.y + Math.floor(j / f.word.w)) * f.width +
        f.word.x +
        (j % f.word.w));
    f.bitmap.copy(want, k, k, k + 4);
  }
  expect(result.equals(want)).toBe(true);
});

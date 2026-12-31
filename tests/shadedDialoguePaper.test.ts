import { expect, it } from "vitest";
import { plane } from "./fixtures/dialoguePaper";
import { bboxToPixelRect } from "../src/main/inpainting/maskGeometry";
import { shade, quietPair } from "./shadedPaperScene.fixture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { selectedPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { measureShadedDialogue } from "../src/main/inpainting/shadedDialoguePaper";

it.each(["Ideogram", "Qwen", "Flux"])(
  "clears ink and keylines on a curved ramp and preserves every original pen line for %s",
  (model) => {
    const { o, at, width, bitmap, paper, level } = shade(
      model === "Qwen",
      model === "Flux",
    );
    const c = buildPatternPageMask({
      ...o,
      measureIdeogramOutline: model === "Ideogram",
      measureQwenBrush: model === "Qwen",
    });
    expect(c.inpaintWindows.length).toBe(0);
    expect(c.measuredPaper).toHaveLength(1);
    const out = Buffer.from(bitmap);
    pasteMeasuredPaper(c, out, width);
    expect(c.pageMask[at(163, 112)]).toBe(1);
    expect(c.pageMask[at(161, 110)]).toBe(1);
    expect(c.pageMask[at(215, 67)]).toBe(0);
    expect(out[4 * at(163, 112)]).toBeCloseTo(level(163, 112), 0);
    let err = 0,
      escaped = 0;
    for (let i = 0; i < out.length; i++) {
      err = Math.max(err, Math.abs(paper[i] - out[i]));
      if (!c.pageMask[i >> 2] && out[i] !== bitmap[i]) escaped++;
    }
    expect(err).toBeLessThanOrEqual(1);
    expect(escaped).toBe(0);
  },
);
type Scene = ReturnType<typeof shade>;
function reject(s: Scene) {
  const { o, b, word, frame } = s;
  const fail = () => {
    throw new Error("unsafe gradient fit");
  };
  expect(measureShadedDialogue(o, b, word, frame, fail)).toBeUndefined();
}
it("requires a current automatic translation and a unique owner and detector", () => {
  const s = shade(),
    { o, b, word, frame, segmentation, page, paint, at } = s;
  const no = (override: Partial<Parameters<typeof measureShadedDialogue>[0]>) =>
    reject({ ...s, o: { ...o, ...override } as typeof o });
  expect(!!s.patch()).toBe(true);
  no({ workflowDialogueRunId: "old" });
  no({ hasProtectedMask: true });
  no({ mode: "glyph" });
  no({ conditionOnTypography: false });
  no({ blockId: b.id });
  no({ excludedBlockIds: ["another"] });
  no({ sharedInpaintGroupIdsByBlock: { [b.id]: ["joined"] } });
  no({ sourceEraseConstraintsByBlock: {} });
  no({ page: { ...page, inpaintedImagePath: "previous.png" } });
  no({ page: { ...page, blocks: [b, { ...b, id: "nearby" }] } });
  no({ typographySegmentation: { ...segmentation, detections: [] } });
  no({
    sourceEraseConstraintsByBlock: {
      ...o.sourceEraseConstraintsByBlock,
      another: plane(frame),
    },
  });
  const fail = () => {
    throw new Error("wrong size");
  };
  expect(
    measureShadedDialogue(o, b, { ...word, w: 18 }, frame, fail),
  ).toBeUndefined();
  expect(
    measureShadedDialogue(o, b, { ...word, w: 35 }, frame, fail),
  ).toBeUndefined();
  expect(
    measureShadedDialogue(o, b, word, { ...frame, w: 1000, h: 810 }, fail),
  ).toBeUndefined();
  paint(163, 112, 4, 4, 20);
  o.bitmap[at(163, 112) * 4] = 90;
  reject(s);
});
it("leaves unregistered lines, clipped edges and broad unowned paint for the original path", () => {
  const crossing = shade();
  crossing.paint(176, 113, 10, 3, 0);
  expect(!!crossing.patch()).toBe(false);
  const extra = shade();
  extra.paint(153, 132, 4, 4, 0);
  expect(!!extra.patch()).toBe(false);
  const protectedEdge = shade();
  protectedEdge.owner.data[
    (112 - protectedEdge.owner.bounds.y) * protectedEdge.owner.bounds.w +
      163 -
      protectedEdge.owner.bounds.x
  ] = 0;
  expect(!!protectedEdge.patch()).toBe(false);
  const halo = shade();
  halo.paint(162, 102, 5, 11, 255);
  expect(!!halo.patch()).toBe(false);
  const other = shade();
  other.paint(153, 87, 11, 3, 0);
  expect(!!other.patch()).toBe(false);
});
it("keeps a white pen stroke that continues beyond the printed outline", () => {
  const edge = shade();
  edge.paint(163, 104, 1, 8, 255);
  expect(edge.patch()).toBeDefined();
  edge.paint(163, 103, 1, 1, 255);
  expect(edge.patch()).toBeUndefined();
});
it.each([
  "white",
  "black",
  "level",
  "striped",
  "dotted",
  "curved",
  "no outline",
  "only outline",
])("never treats %s paper as this gradient", (kind) => {
  const s = shade(),
    { bounds: r } = s.owner;
  for (let y = r.y; y < r.y + r.h; y++)
    for (let x = r.x; x < r.x + r.w; x++) {
      const pos = 4 * s.at(x, y),
        value = s.bitmap[pos];
      if (kind === "no outline" || kind === "only outline") {
        if (
          (value === 255 && kind === "no outline") ||
          (value === 6 && kind === "only outline")
        )
          s.paint(x, y, 1, 1, s.level(x, y));
        continue;
      }
      if (value === 255 || value < 30) continue;
      const tone =
        kind === "white"
          ? 255
          : kind === "black"
            ? 0
            : kind === "level"
              ? 153
              : kind === "striped"
                ? 100 + 36 * (y % 2)
                : kind === "dotted"
                  ? 100 + 42 * (x % 3)
                  : Math.round(100 + 86 * ((y - r.y) / r.h) ** 2);
      s.paint(x, y, 1, 1, tone);
    }
  if (kind === "no outline" || kind === "only outline")
    expect(!!s.patch()).toBe(false);
  else reject(s);
});

// The left bubble overlaps the shaded balloon's frame. Its actual ink
// and the dark line between them are not samples of the selected stock.
it("restores the quiet screen inside one overlapping lobe without erasing the other", () => {
  const { o, paper, word, b, frame, bitmap, width, at } = quietPair();
  const patch = selectedPaperGradient(o, b, word, frame, bboxToPixelRect);
  expect(patch).toBeDefined();
  const context = buildPatternPageMask(o),
    restored = Buffer.from(bitmap);
  pasteMeasuredPaper(context, restored, width);
  expect(context.measuredPaper?.some((p) => p.blockId === b.id)).toBe(true);
  for (const x of [154, 161, 164, 171, 182])
    expect(restored[4 * at(x, 106)]).toBe(paper[4 * at(x, 106)]);
  expect(restored[4 * at(154, 156)]).toBe(14);
  expect(restored[4 * at(101, 156)]).toBe(255);
  expect(context.inpaintWindows).toHaveLength(0);
  expect(context.pageMask[at(154, 156)]).toBe(0);
  expect(restored[4 * at(164, 149)]).not.toBe(restored[4 * at(165, 149)]);
});
it("requires the same quiet shade in each quarter, including the adjacent owner", () => {
  const no = (s: ReturnType<typeof quietPair>) =>
    expect(
      measureShadedDialogue(s.o, s.b, s.word, s.frame, () => {
        throw Error("unsupported screen");
      }),
    ).toBeUndefined();
  no(quietPair(243, 0));
  no(quietPair(37, 2));
  no(quietPair(174, 19));
  const split = quietPair();
  split.paint(184, 85, 16, 44, 151);
  no(split);
  const missing = quietPair();
  missing.o.sharedInpaintGroupIdsByBlock[missing.peer.id] = [];
  no(missing);
  const conflict = quietPair();
  conflict.o.sourceEraseConstraintsByBlock[conflict.peer.id] = plane(
    conflict.frame,
  );
  no(conflict);
  const stale = quietPair();
  stale.page.inpaintedImagePath = "prior.png";
  no(stale);
  const crossing = quietPair();
  crossing.paint(179, 110, 14, 2, 0);
  no(crossing);
});
it("does not copy a stray bright speck from a quiet neighbouring bank", () => {
  const s = quietPair();
  const measure = () =>
    selectedPaperGradient(s.o, s.b, s.word, s.frame, bboxToPixelRect);
  s.paint(187, 104, 1, 1, 216);
  expect(measure()).toBeDefined();
  s.paint(187, 104, 1, 1, 217);
  expect(measure()).toBeUndefined();
});

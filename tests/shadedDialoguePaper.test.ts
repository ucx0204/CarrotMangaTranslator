import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  expandRect,
  bboxToPixelRect,
} from "../src/main/inpainting/maskGeometry";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { selectedPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { measureShadedDialogue } from "../src/main/inpainting/shadedDialoguePaper";

// The straight strips outside the reading include the curved pen and white
// artwork, so only interior samples identify the actual paper.
function shade(horizontal = false, reverse = false) {
  const word = { x: 142, y: 92, w: 124, h: 164 };
  const scene = paperScene(word),
    { b, page, width, height, bitmap, paint, detect, selection, layout } =
      scene;
  const workflowDialogueRunId = received(page);
  const bounds = expandRect(word, width, height, 25),
    frame = expandRect(word, width, height, 14),
    owner = plane(bounds, 0);
  const o = {
    ...selection,
    mode: "flux-region" as const,
    workflowDialogueRunId,
    blockIds: [b.id],
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    bubbleLayoutConstraintBlockIds: [b.id],
  };
  const at = (x: number, y: number) => y * width + x;
  const level = (x: number, y: number) => {
    const t = horizontal
      ? (x - bounds.x) / bounds.w
      : (y - bounds.y) / bounds.h;
    return Math.round(196 - 88 * (reverse ? 1 - t : t));
  };
  b.bubbleLayout = {
    ...layout,
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
    sourceImageRevision: "original",
    modelId: "balloons",
  };
  b.renderBbox = pixelsToBbox(bounds, width, height);
  b.renderBboxSpace = "normalized_1000";
  for (let y = 0; y < bounds.h; y++)
    for (let x = 0; x < bounds.w; x++) {
      const u = (2 * x + 1) / bounds.w - 1,
        v = (2 * y + 1) / bounds.h - 1,
        d = u * u + v * v;
      if (d > 1) continue;
      const xx = x + bounds.x,
        yy = y + bounds.y;
      if (d < 0.94) owner.data[y * bounds.w + x] = 1;
      paint(xx, yy, 1, 1, d < 0.94 ? level(xx, yy) : 8);
    }
  const paper = Buffer.from(bitmap);
  detect("bubble", bounds);
  const core = detect("text", word, false);
  const letter = (x: number, y: number) => {
    paint(x - 3, y - 3, 12, 23, 255);
    paint(x - 3, y + 1, 24, 11, 255);
    paint(x, y, 6, 17, 6);
    paint(x, y + 4, 18, 5, 6);
    for (let i = 0; i < 17; i++) {
      const begin = at(x, y + i);
      core.fill(10, begin, begin + (i >= 4 && i < 9 ? 18 : 6));
    }
  };
  for (const x of [163, 196, 231])
    for (const y of [112, 143, 174, 205, 225]) letter(x, y);
  const patch = () => selectedPaperGradient(o, b, word, frame, bboxToPixelRect);
  return { ...scene, o, core, paper, level, at, owner, frame, patch };
}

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
function quietPair(level = 194, grain = 4) {
  const scene = paperScene({ x: 158, y: 96, w: 31, h: 77 }, 18);
  const {
    b,
    page,
    width,
    height,
    word,
    detect,
    paint,
    bitmap,
    layout,
    selection,
  } = scene;
  b.sourceText = "レンゲ";
  const other = { x: 87, y: 151, w: 36, h: 49 };
  const peer = {
    ...b,
    id: "peer",
    sourceText: "はい",
    bbox: pixelsToBbox(other, width, height),
  };
  page.blocks.push(peer);
  const workflowDialogueRunId = received(page),
    ids = page.blocks.map((b) => b.id);
  const bounds = { x: 128, y: 71, w: 96, h: 137 },
    owner = plane(bounds),
    left = plane({ x: 57, y: 126, w: 98, h: 124 });
  for (const block of page.blocks) {
    const r = block === b ? bounds : left.bounds;
    block.bubbleLayout = {
      ...layout,
      regions: [
        {
          spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }],
        },
      ],
      sourceImageRevision: "original",
      modelId: "balloons",
    };
    block.renderBbox = pixelsToBbox(r, width, height);
    block.renderBboxSpace = "normalized_1000";
    detect("bubble", r);
  }
  const o = {
    ...selection,
    mode: "flux-region" as const,
    workflowDialogueRunId,
    blockIds: ids,
    bubbleLayoutConstraintBlockIds: ids,
    sharedInpaintGroupIdsByBlock: { [b.id]: ["joined"], [peer.id]: ["joined"] },
    sourceEraseConstraintsByBlock: { [b.id]: owner, [peer.id]: left },
  };
  const at = (x: number, y: number) => y * width + x;
  for (let y = 72; y < 207; y++)
    for (let x = 130; x < 223; x++)
      paint(x, y, 1, 1, level + ((x + y) & 1 ? grain : -grain));
  paint(128, 126, 27, 82, 255);
  paint(154, 126, 1, 82, 14);
  const paper = Buffer.from(bitmap);
  const adjacent = detect("text", other, false);
  for (const top of [155, 178]) {
    paint(95, top, 12, 13, 0);
    for (let y = top; y < top + 13; y++)
      adjacent.fill(10, at(95, y), at(107, y));
  }
  const core = detect("text", word, false);
  for (const y of [100, 124, 148]) {
    paint(161, y - 3, 13, 23, 255);
    paint(166, y - 1, 17, 10, 255);
    paint(164, y, 7, 17, 6);
    paint(169, y + 2, 11, 4, 6);
    for (let i = 0; i < 17; i++) {
      const index = at(164, y + i);
      core.fill(10, index, index + (i >= 2 && i < 6 ? 16 : 7));
    }
  }
  const frame = expandRect(word, width, height, 14);
  return { ...scene, o, peer, owner, left, at, paper, frame };
}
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

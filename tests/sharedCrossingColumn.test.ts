import { expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { readWindowMaskPixel as read } from "../src/main/inpainting/koharuTypographyMask";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { completeSharedDialoguePrint } from "../src/main/inpainting/sharedDialoguePrint";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";

function crossing(shifts = [0, 0, 0, 0, 0]) {
  const word = { x: 88, y: 56, w: 64, h: 208 },
    other = { x: 175, y: 72, w: 38, h: 115 };
  const s = paperScene(word, 40);
  const { b, page, selection, layout, width, height, paint, detect, bitmap } =
    s;
  b.sourceText = "なにこれえ";
  b.translatedText = "이게 뭐야";
  const peer = {
    ...b,
    id: "other",
    sourceText: "たすけて",
    bbox: pixelsToBbox(other, width, height),
  };
  page.blocks.push(peer);
  const owner = plane({ x: 116, y: 45, w: 52, h: 244 }),
    right = plane({ x: 168, y: 45, w: 66, h: 244 });
  const ids = [b.id, peer.id];
  selection.blockIds = ids;
  selection.selectedDialogue = new Set(ids);
  selection.sharedInpaintGroupIdsByBlock = {
    [b.id]: ["both"],
    [peer.id]: ["both"],
  };
  selection.sourceEraseConstraintsByBlock = { [b.id]: owner, [peer.id]: right };
  selection.bubbleLayoutConstraintBlockIds = ids;
  selection.workflowDialogueRunId = received(page);
  for (const block of page.blocks) {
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
    block.renderBbox = pixelsToBbox(
      block === b ? owner.bounds : right.bounds,
      width,
      height,
    );
    block.renderBboxSpace = "normalized_1000";
  }
  const ink = detect("text", word, false);
  detect("text", other);
  const bounds = { x: 93, y: 53, w: 135, h: 225 };
  const active = plane(bounds, 0),
    model = plane(bounds, 0),
    hard = plane(bounds, 0);
  const at = (x: number, y: number) => width * y + x;
  const sceneAt = (x: number, y: number) =>
    (y - bounds.y) * bounds.w + x - bounds.x;
  for (let k = 0; k < shifts.length; k++) {
    const x = 105,
      y = 60 + 40 * k + shifts[k];
    paint(x + 12, y, 6, 30, 18);
    paint(x, y + 12, 30, 6, 22);
    for (let dy = 0; dy < 30; dy++)
      for (let dx = 0; dx < 30; dx++) {
        const idx = at(x + dx, y + dy),
          i = sceneAt(x + dx, y + dy);
        if (bitmap[4 * idx] >= 50) continue;
        ink[idx] = 10;
        if (dx >= 13) active.data[i] = model.data[i] = hard.data[i] = 1;
      }
  }
  const ctx = createEmptyPatternMaskContext(width, height);
  Object.assign(ctx, {
    inpaintWindowMasks: [model],
    inpaintCompositeMasks: [active],
    inpaintWindowConstraints: [hard],
    inpaintWindowGroupIds: [["both"]],
    inpaintSpeechBubbleWindows: [true],
    validationBlockIds: ids,
    validationWindowMasks: [active, right],
  });
  const run = () => completeSharedDialoguePrint(selection, ctx);
  return { ...s, peer, owner, right, ink, ctx, active, model, hard, run };
}

it("recovers only the truncated portions of repeated glyphs without altering the generated input or validation", () => {
  const s = crossing(),
    { ctx } = s;
  const model = s.model.data.slice(),
    initial = ctx.pageMask.slice();
  s.run();
  expect(ctx.inpaintWindowMasks[0]).toBe(s.model);
  expect(ctx.validationWindowMasks[0]).toBe(s.active);
  expect(Buffer.from(ctx.pageMask).equals(initial)).toBe(true);
  expect(Buffer.from(s.model.data).equals(model)).toBe(true);
  const comp = ctx.inpaintCompositeMasks[0],
    hard = ctx.inpaintWindowConstraints[0];
  for (let y = 75; y < 267; y += 40) {
    expect(read(s.active, 105, y)).toBe(0);
    for (const mask of [comp, hard]) {
      expect(mask && read(mask, 105, y)).toBe(1);
      expect(mask && read(mask, 102, y)).toBe(1);
      expect(mask && read(mask, 97, y)).toBe(0);
      expect(mask && read(mask, 166, y)).toBe(0);
    }
  }
  s.run();
  expect(ctx.inpaintCompositeMasks[0]).toBe(comp);
});

type Scene = ReturnType<typeof crossing>;
const reject: Record<string, (s: Scene) => void> = {
  "no owner": (s) => (s.selection.sourceEraseConstraintsByBlock = undefined),
  "manual edit": (s) => (s.b.fontSizeIntent = "manual"),
  "another translation": (s) => (s.b.translatedText = "이건 뭐야"),
  "partial attempt": (s) => (s.selection.selectedDialogue = new Set([s.b.id])),
  "second pass": (s) => (s.page.inpaintedImagePath = "already.png"),
  "protected page": (s) =>
    Object.assign(s.selection, { hasProtectedMask: true }),
  "unconfirmed detector": (s) => (s.segmentation.detections[0].score = 0.31),
  "different language": (s) => (s.b.sourceText = "退"),
  "empty detector": (s) => s.ink.fill(-10),
  "small print": (s) => (s.b.sourceFontFacePx = 14),
  "unknown scale": (s) => delete s.b.sourceFontFacePx,
  "colored paper": (s) => (s.bitmap[4 * 85 * s.width + 4 * 102] = 40),
  "uncaptured ink": (s) => s.model.data.fill(0),
  "already visible": (s) => s.active.data.fill(1),
  "unrelated model": (s) => (s.selection.measureIdeogramOutline = false),
  "no original run": (s) => delete s.selection.workflowDialogueRunId,
  "no sharing": (s) => s.ctx.inpaintWindowGroupIds[0].push("also"),
  "unvalidated neighbour": (s) => (s.ctx.validationBlockIds = [s.b.id]),
  "not vertical": (s) => (s.b.sourceDirection = "horizontal"),
};
it.each(Object.keys(reject))("keeps the original crop for %s", (name) => {
  const s = crossing();
  reject[name](s);
  s.run();
  expect(s.ctx.inpaintCompositeMasks[0]).toBe(s.active);
  expect(s.ctx.inpaintWindowConstraints[0]).toBe(s.hard);
});
it("requires three distinct aligned and evenly spaced glyphs", () => {
  for (const shifts of [
    [0, 0],
    [0, 0, 32, 32],
  ]) {
    const s = crossing(shifts);
    s.run();
    expect(s.ctx.inpaintCompositeMasks[0]).toBe(s.active);
  }
});

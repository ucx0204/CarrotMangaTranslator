import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import {
  selectedPaperGradient,
  pasteQwenPaperGradient,
} from "../src/main/inpainting/qwenPaperGradient";
import {
  collectPaperGradient,
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import { refineWhitePrint } from "../src/main/inpainting/workflowWhitePrint";
import {
  bboxToPixelRect,
  expandRect,
} from "../src/main/inpainting/maskGeometry";

// The black corner crosses the box outside this balloon's ownership.
// Two distant sample banks darken as the balloon narrows. The exposed
// paper inside those banks stays white, including between the columns.
function reading(stop = false) {
  const s = paperScene({ x: 132, y: 85, w: 66, h: 170 }, 16);
  const {
    word,
    b,
    page,
    width,
    height,
    selection: o,
    layout,
    detect,
    paint,
  } = s;
  const { x, y, w, h } = word;
  if (stop) b.sourceText += "！";
  o.workflowDialogueRunId = received(page);
  b.bubbleLayout = layout;
  const owner = plane(word);
  o.blockIds = [b.id];
  o.workflowPrintBlockIds = [b.id];
  o.bubbleLayoutConstraintBlockIds = [b.id];
  o.sourceEraseConstraintsByBlock = { [b.id]: owner };
  o.sharedInpaintGroupIdsByBlock = { [b.id]: ["joint"] };
  detect("bubble", word);
  detect("text", word);
  for (let j = 0; j < 12; j += 2) paint(x, y - 14 + j, w, 1, 0);
  paint(x - 14, y - 14, 17, 17, 0);
  for (let i = 0; i < 3; i++) owner.data.fill(0, i * w, i * w + 3);
  for (let r = 1; r <= 11; r++) {
    paint(x - 14, y + h - 11 + r, 12, 1, 255 - 2 * r);
    paint(x + w + 2, y + h - 11 + r, 12, 1, 255 - 2 * r);
  }
  for (const col of [9, 30, 50])
    for (let k = 0; k < 7; k++) paint(x + col, y + 7 + k * 21, 8, 13, 10);
  paint(x + 30, y + h - 16, 8, 11, 10);
  if (stop) {
    paint(x + 12, y + h - 18, 3, 10, 10);
    paint(x + 12, y + h - 6, 3, 3, 10);
  }
  const bounds = expandRect(word, width, height, 14);
  const prior = selectedPaperGradient(o, b, word, bounds, bboxToPixelRect);
  if (!prior || prior.pixels.length <= 3) throw Error("Expected dense paper");
  const result = () => refineWhitePrint(o, b, word, prior);
  return { ...s, owner, prior, result, o };
}

it.each([false, true])(
  "levels a false edge without changing coverage, with terminal stop %s",
  (stop) => {
    const { word, b, bitmap, width, height, o, owner, prior, result } =
      reading(stop);
    const original = Buffer.from(bitmap);
    const before = Buffer.from(bitmap);
    pasteQwenPaperGradient(prior, before, width);
    const { x, y, w, h } = word;
    const at = (u: number, v: number) => 4 * ((y + v) * width + x + u);
    expect(before[at(32, h - 3)]).toBeLessThan(245);
    const previous = prior.pixels.slice();
    expect(result() === prior).toBe(stop);
    expect(prior.pixels).toEqual(previous);
    const context = createEmptyPatternMaskContext(width, height);
    expect(collectPaperGradient(o, b, word, context)).toBe(true);
    const patch = context.measuredPaper?.[0]?.patch;
    expect(patch?.pixels).toEqual(Uint8Array.of(255, 255, 255));
    expect(patch?.data).toEqual(prior.data);
    expect(patch?.bounds).toEqual(prior.bounds);
    if (stop) {
      expect(before[at(13, h - 4)]).toBe(10);
      expect(context.supplementalPaper?.[0].stem?.length).toBeGreaterThan(0);
    }
    const expected = Buffer.from(bitmap);
    let remaining = 0;
    for (let i = 0; i < owner.data.length; i++)
      if (owner.data[i]) {
        const j = at(i % w, Math.floor(i / w));
        if (before[j] < 140) remaining++;
        expected.fill(255, j, j + 3);
      }
    expect(remaining).toBe(stop ? 6 : 0);
    const restored = Buffer.from(bitmap);
    pasteMeasuredPaper(context, restored, width);
    expect(restored.equals(expected)).toBe(true);
    expect(bitmap.equals(original)).toBe(true);
  },
);

it("keeps gradients, printed details and coloured or translucent stock intact", () => {
  const {
    word: { x, y, w, h },
    bitmap,
    width,
    paint,
    prior,
    result,
  } = reading();
  const pristine = Buffer.from(bitmap);
  for (let r = 1; r <= 11; r++) paint(x, y + h - 11 + r, w, 1, 255 - 2 * r);
  expect(result()).toBe(prior);
  pristine.copy(bitmap);
  paint(x + 2, y + h - 6, 2, 1, 35);
  expect(result()).toBe(prior);
  pristine.copy(bitmap);
  paint(x, y + h - 3, w, 1, 253);
  expect(result()).toBe(prior);
  pristine.copy(bitmap);
  const p = 4 * ((y + 12) * width + x);
  bitmap[p] = 235;
  expect(result()).toBe(prior);
  pristine.copy(bitmap);
  bitmap[p + 3] = 230;
  expect(result()).toBe(prior);
});

it("requires the original automatic owner and an isolated reading", () => {
  const { o, b, owner, prior, result, word, segmentation } = reading();
  const reject = (changes: Partial<typeof o>) =>
    expect(refineWhitePrint({ ...o, ...changes }, b, word, prior)).toBe(prior);
  reject({ blockId: b.id });
  reject({ workflowDialogueRunId: "stale" });
  reject({ workflowPrintBlockIds: [] });
  reject({ sourceEraseConstraintsByBlock: {} });
  reject({ selectedDialogue: new Set() });
  reject({ typographySegmentation: undefined });
  const effect = {
    ...segmentation.detections[1],
    label: "onomatopoeia" as const,
  };
  reject({
    typographySegmentation: {
      ...segmentation,
      detections: [...segmentation.detections, effect],
    },
  });
  reject({ page: { ...o.page, inpaintedImagePath: "prior.png" } });
  const other = { ...b, id: "peer" };
  reject({
    page: { ...o.page, blocks: [b, other] },
    blockIds: [b.id, other.id],
    selectedDialogue: new Set([b.id, other.id]),
  });
  owner.data[(word.h - 3) * word.w + 32] = 0;
  expect(result()).toBe(prior);
});

it("requires a neutral, continuous bank estimate across the paper", () => {
  const { o, b, word, prior, result } = reading();
  const original = prior.pixels.slice();
  const index = (x: number, y: number) =>
    3 * ((y - prior.bounds.y) * prior.bounds.w + x - prior.bounds.x);
  expect(
    refineWhitePrint(o, b, word, { ...prior, repeat: "rows" })?.pixels,
  ).toBe(prior.pixels);
  const y = word.y + word.h - 3;
  prior.pixels[index(word.x + 32, y) + 2] = 180;
  expect(result()).toBe(prior);
  prior.pixels.set(original);
  const p = index(word.x + 1, y);
  prior.pixels.fill(255, p, p + 3);
  expect(result()).toBe(prior);
  prior.pixels.set(original);
  const q = index(word.x, y - 1);
  prior.pixels.fill(255, q, q + word.w * 3);
  expect(result()).toBe(prior);
});

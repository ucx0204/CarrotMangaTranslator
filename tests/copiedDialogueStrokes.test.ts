import assert from "node:assert/strict";
import { it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import {
  appendPatternValidationBinding,
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import type { PaperEdit } from "../src/main/inpainting/qwenPaperStops";

function sample(bend = 2, shift = 0) {
  const word = { x: 115 + shift, y: 66, w: 77, h: 158 },
    s = paperScene(word, 20);
  const { b, page, width, height, bitmap, paint, detect, segmentation } = s;
  b.sourceText = "あのコンサートでも";
  b.translatedText = "그 콘서트에서도";
  const run = received(page);
  const text = detect("text", word, false),
    x = word.x + 37,
    y = word.y + 79;
  const at = (dx: number, dy: number) => (dy + y) * width + dx + x;
  const context = createEmptyPatternMaskContext(width, height),
    owner = plane(word);
  appendPatternValidationBinding(context, b.id, owner, undefined);
  for (let j = 0; j < word.h; j++)
    context.pageMask.fill(
      1,
      (word.y + j) * width + word.x,
      (word.y + j) * width + word.x + word.w,
    );
  function draw(dx: number, dy: number, w: number, h: number, isInk = false) {
    paint(x + dx, y + dy, w, h, 25);
    if (isInk)
      for (let j = 0; j < h; j++)
        text.fill(10, at(dx, dy + j), at(dx + w, dy + j));
  }
  draw(-26, -9, 19, 1);
  draw(8, -9 + bend, 19, 1);
  draw(-1, -9 + Math.round(bend / 2), 3, 1);
  draw(-5, -5, 3, 3, true);
  for (let j = 0; j <= 10; j++) draw(5 - j, -4 + j, 2, 1, true);
  const result = Buffer.from(bitmap);
  draw(-3, -23, 6, 8, true);
  draw(-3, 16, 6, 8, true);
  const edit: PaperEdit = {
    page,
    working: { assetPath: page.imagePath, width, height, bitmap },
    runner: { illustratedTitleOptions: () => ({}) },
    options: {
      workflowDialogueRunId: run,
      blockIds: [b.id],
      typographySegmentation: segmentation,
      inpaintingEngine: { model: "ideogram-4.6-q4" },
    },
  };
  const apply = () => pasteMeasuredPaper(context, result, width, edit);
  return { ...s, x, y, text, at, result, owner, context, edit, apply };
}
it.each([
  { bend: 2, shift: 17 },
  { bend: 0, shift: -32 },
])(
  "clears a surviving split character between registered neighbours (bend $bend)",
  ({ bend, shift }) => {
    const s = sample(bend, shift),
      { at, apply, context, bitmap, result } = s;
    const original = Buffer.from(bitmap),
      before = Buffer.from(result),
      mask = context.pageMask.slice();
    apply();
    assert.deepEqual(bitmap, original);
    assert.deepEqual(context.pageMask, mask);
    for (let i = 0; i < mask.length; i++) {
      if (result[4 * i] !== before[4 * i]) assert(mask[i]);
      assert.equal(result[4 * i + 3], 255);
    }
    for (let y = -5; y <= -3; y++)
      for (let x = -5; x <= -3; x++) assert.equal(result[4 * at(x, y)], 255);
    for (let j = 0; j <= 10; j++)
      assert.equal(result[4 * at(5 - j, -4 + j)], 255);
    for (let x = -7; x <= 7; x++) {
      const darkest = Math.min(
        ...[-10, -9, -8, -7, -6].map((y) => result[4 * at(x, y)]),
      );
      assert(darkest < 155);
    }
    assert.equal(result[4 * at(-17, -9)], 25);
    assert.equal(result[4 * at(17, -9 + bend)], 25);
    const once = Buffer.from(result);
    apply();
    assert.deepEqual(once, result);
  },
);

const edits: Array<(s: ReturnType<typeof sample>) => void> = [
  (s) => {
    s.page.inpaintedImagePath = "already.png";
  },
  (s) => {
    s.b.textRole = "sound";
  },
  (s) => {
    s.b.sourceFontFacePx = 11;
  },
  (s) => {
    s.b.sourceDirection = "horizontal";
  },
  (s) => {
    s.b.sourceText = "short";
  },
  (s) => {
    s.b.sourceText = "ひと";
  },
  (s) => {
    s.b.sourceText = "違うなまえだ";
  },
  (s) => {
    s.edit.options.blockId = s.b.id;
  },
  (s) => {
    s.edit.options.protectedMask = new Uint8Array(s.width * s.height);
  },
  (s) => {
    s.context.pageMask[s.at(-4, -4)] = 0;
  },
  (s) => {
    s.context.pageMask[s.at(5, -8)] = 0;
  },
  (s) => {
    s.context.pageMask[s.at(0, 0)] = 0;
  },
  (s) => {
    s.owner.data.fill(0);
  },
  (s) => {
    s.detect("text", s.word);
  },
  (s) => {
    s.paint(s.x - 1, s.y - 8, 3, 1, 255);
  },
  (s) => {
    s.paint(s.x + 8, s.y - 7, 19, 1, 255);
  },
  (s) => {
    s.paint(s.x - 3, s.y - 23, 6, 8, 255);
  },
  (s) => {
    s.text.fill(-10);
  },
  (s) => {
    s.bitmap[s.at(0, 0) * 4] = 103;
  },
  (s) => {
    s.result[s.at(1, 0) * 4 + 1] = 130;
  },
  (s) => {
    s.result.fill(255, 4 * s.at(-1, -8), 4 * s.at(2, -8));
  },
  (s) => {
    s.result.set(s.bitmap);
  },
  (s) => {
    for (let y = -5; y <= -3; y++)
      s.result.fill(255, 4 * s.at(-5, y), 4 * s.at(-2, y));
  },
  (s) => {
    for (let y = -6; y <= 6; y++)
      for (let x = -6; x <= 6; x++)
        s.result.fill(64, 4 * s.at(x, y), 4 * s.at(x, y) + 3);
  },
  (s) => {
    s.result.fill(255, 4 * s.at(8, -7), 4 * s.at(27, -7));
  },
  (s) => {
    s.text[s.at(-4, -3)] = -10;
    s.text[s.at(-5, -4)] = -10;
  },
];
it("requires unchanged page provenance, written pixels and a surviving pen fragment between both untouched tips", () => {
  for (const edit of edits) {
    const s = sample();
    edit(s);
    const before = Buffer.from(s.result);
    s.apply();
    assert(s.result.equals(before), edit.toString());
  }
});

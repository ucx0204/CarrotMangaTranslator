import assert from "node:assert/strict";
import { it } from "vitest";
import { pointInRect } from "../src/main/inpainting/maskGeometry";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { plane } from "./fixtures/dialoguePaper";
import { dottedPaperColumn as column } from "./screenedDialoguePaper.fixture";

it.each([8.9, 9.1, 9.7])(
  "keeps a dot screen at pitch %s when a narrow bank measured blank paper",
  (pitch) => {
    const s = column(pitch);
    const { bounds: r, at, bitmap, selection, b, word, data, paper } = s;
    const input = Buffer.from(bitmap);
    for (const qwen of [true, false]) {
      const ctx = buildPatternPageMask({
        ...selection,
        mode: "flux-region",
        measureIdeogramOutline: !qwen,
        measureQwenBrush: qwen,
      });
      const patch = ctx.measuredPaper?.[0]?.patch;
      assert(patch);
      assert.deepEqual(ctx.validationBlockIds, [b.id]);
      assert.equal(ctx.inpaintWindows.length, 0);
      assert.equal(ctx.validationWindowMasks[0], patch);
      const dst = Buffer.from(bitmap);
      pasteMeasuredPaper(ctx, dst, s.width);
      assert.deepEqual(input, bitmap);
      let written = 0,
        actual = 0,
        original = 0,
        restored = 0,
        worst = 0;
      for (let i = 0; i < data.length; i++) {
        const x = r.x + (i % r.w),
          y = r.y + Math.floor(i / r.w),
          p = at(x, y);
        const changed = dst[p * 4] !== input[p * 4];
        if (changed) {
          assert(ctx.pageMask[p] && pointInRect({ x, y }, word));
          written++;
        }
        if (
          !pointInRect({ x, y }, word) ||
          (!changed && input[4 * p] === paper[4 * p])
        )
          continue;
        original += Math.abs(input[4 * p] - paper[4 * p]);
        const delta = Math.abs(paper[4 * p] - dst[4 * p]);
        actual += delta;
        worst = Math.max(worst, delta);
        restored += Number(!data[i] && input[4 * p] > 225 && dst[4 * p] < 150);
      }
      assert(written > 1900 && restored > 75);
      assert(actual < 0.035 * original && worst < 52);
    }
  },
);

it.each([-0.04, 0.03])(
  "predicts the same rotated screen across separate glyphs (%s radians)",
  (rotation) => {
    const s = column(9.7, Math.PI / 4 + rotation),
      patch = s.run();
    assert.notEqual(patch, s.patch);
    let n = 0,
      err = 0;
    for (let i = 0; i < patch.data.length; i++)
      if (patch.data[i]) {
        const r = s.bounds,
          p = s.at(r.x + (i % r.w), r.y + Math.floor(i / r.w));
        n++;
        err += Math.abs(patch.pixels[3 * i] - s.paper[p * 4]);
      }
    assert(n > 1950 && err < 7 * n);
  },
);

it("retains the original gradient if the screen is interrupted or unavailable", () => {
  type Scene = ReturnType<typeof column>;
  const cases: Array<(s: Scene) => void> = [
    (s) => {
      s.selection.workflowDialogueRunId = undefined;
    },
    (s) => {
      s.selection.workflowDialogueRunId = "other";
    },
    (s) => {
      s.selection.sourceEraseConstraintsByBlock = undefined;
    },
    (s) => {
      s.selection.sourceEraseConstraintsByBlock = {
        [s.b.id]: s.owner,
        other: plane(s.bounds),
      };
    },
    (s) => {
      s.selection.sharedInpaintGroupIdsByBlock = { [s.b.id]: ["other"] };
    },
    (s) => {
      s.page.inpaintedImagePath = "prior.png";
    },
    (s) => {
      s.b.sourceDirection = "horizontal";
    },
    (s) => {
      s.patch.pixels.fill(192);
    },
    (s) => {
      s.bitmap[4 * s.at(s.word.x, s.word.y)] = 17;
    },
    (s) => {
      s.patch.data.fill(0);
    },
    (s) => {
      s.detect("text", s.word);
    },
    (s) => {
      s.bubble[s.at(s.word.x + 23, s.word.y + 16)] = -10;
    },
    (s) => {
      s.owner.data.fill(0);
    },
    (s) => {
      s.paint(s.bounds.x, s.bounds.y, 14, s.bounds.h, 255);
    },
    (s) => {
      s.paint(s.word.x + 2, s.word.y + 82, 5, 61, 47);
    },
    (s) => {
      s.paint(s.word.x + 9, s.word.y + 3, 33, s.word.h - 4, 255);
    },
  ];
  for (const alter of cases) {
    const s = column();
    alter(s);
    assert.equal(s.run() === s.patch, true, alter.toString());
  }
});

import assert from "node:assert/strict";
import { it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { expandRect, pointInRect } from "../src/main/inpainting/maskGeometry";
import { dilateBinaryMaskDisk } from "../src/main/inpainting/patternMaskMorphology";
import { dottedColumn } from "../src/main/inpainting/dottedDialoguePaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { lattice } from "./screenedDialoguePaper.fixture";

function column(pitch = 9.7, angle = Math.PI / 4, pad = 14) {
  const s = paperScene({ x: 144, y: 70, w: 49, h: 219 }, 32);
  const { b, word, selection, page, width, height, detect, paint, bitmap } = s;
  const bounds = expandRect(word, width, height, pad);
  const owner = plane(expandRect(word, width, height, 36));
  selection.workflowDialogueRunId = received(page);
  selection.blockIds = [b.id];
  selection.bubbleLayoutConstraintBlockIds = [b.id];
  selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
  b.bubbleLayout = {
    ...s.layout,
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
    sourceImageRevision: "original",
    modelId: "balloons",
  };
  b.renderBbox = pixelsToBbox(owner.bounds, width, height);
  b.renderBboxSpace = "normalized_1000";
  const bubble = detect("bubble", owner.bounds),
    text = detect("text", word, false);
  const at = (x: number, y: number) => y * width + x;
  const data = plane(bounds, 0).data;
  const shade = lattice({ pitch, angle });
  const left = word.x - bounds.x,
    top = word.y - bounds.y;
  for (let i = 0; i < data.length; i++) {
    const x = i % bounds.w,
      y = Math.floor(i / bounds.w);
    paint(
      x + bounds.x,
      y + bounds.y,
      1,
      1,
      255 - Math.round(246 * ((255 - shade(x, y)) / 228) ** 1.7),
    );
    const dx = x - left,
      dy = y - top - 7,
      n = Math.floor(dy / 37),
      t = dy % 37;
    if (dx < 9 || dx > 39 || n < 0 || n > 5 || t >= 26) continue;
    if (
      n >= 4 ? dx >= 21 && dx <= 26 : t < 5 || t >= 21 || (dx >= 21 && dx <= 26)
    ) {
      data[i] = 1;
      text[at(x + bounds.x, y + bounds.y)] = 10;
    }
  }
  const paper = Buffer.from(bitmap);
  const keyline = dilateBinaryMaskDisk(data, bounds.w, bounds.h, 3);
  for (let i = 0; i < data.length; i++)
    if (keyline[i])
      paint(
        bounds.x + (i % bounds.w),
        bounds.y + Math.floor(i / bounds.w),
        1,
        1,
        data[i] ? 5 : 255,
      );
  const patch = {
    bounds,
    data: keyline,
    pixels: new Uint8Array(data.length * 3).fill(255),
  };
  const run = () => dottedColumn(selection, b, word, patch);
  return { ...s, bubble, text, bounds, at, owner, paper, patch, run, data };
}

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

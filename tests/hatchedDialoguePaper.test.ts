import assert from "node:assert/strict";
import { it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { expandRect } from "../src/main/inpainting/maskGeometry";
import { resolveKoharuTypographyCoreDilationPx } from "../src/main/inpainting/koharuTypographyMask";
import { dilateBinaryMaskDisk } from "../src/main/inpainting/patternMaskMorphology";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { measureScreenedDialogue } from "../src/main/inpainting/screenedDialoguePaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";

function printedInk(x: number, y: number) {
  if (x < 29 || x >= 55 || y < 30 || y >= 185) return false;
  const stem = (y - 30) % 43;
  return (
    stem < 6 || (stem < 25 && x >= 39 && x < 46) || (stem >= 22 && stem <= 28)
  );
}
function stipple(slope = 0.9, flip = false, frequency = 7) {
  const s = paperScene({ x: 144, y: 70, w: 56, h: 188 }, 32);
  const { b, word, selection, page, width, height, detect, paint, bitmap } = s;
  const bounds = expandRect(word, width, height, 14);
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
  for (let i = 0; i < data.length; i++) {
    const x = i % bounds.w,
      y = Math.floor(i / bounds.w);
    const v = y - bounds.h / 2 + slope * (x - bounds.w / 2);
    const wave = Math.cos((2 * Math.PI * v) / frequency);
    const fade = Math.min(1, Math.max(0, 0.5 + v / 138));
    const level = 255 - 246 * fade + 58 * wave * Math.sin(Math.PI * fade);
    paint(
      x + bounds.x,
      y + bounds.y,
      1,
      1,
      Math.round(flip ? 255 - level : level),
    );
    // Four deliberately angular letters with a close white outline.
    if (printedInk(x, y)) {
      data[i] = 1;
      text[at(x + bounds.x, y + bounds.y)] = 10;
    }
  }
  const paper = Buffer.from(bitmap);
  const radius = resolveKoharuTypographyCoreDilationPx(b, page);
  const keyline = dilateBinaryMaskDisk(data, bounds.w, bounds.h, 4);
  for (let i = 0; i < data.length; i++)
    if (keyline[i])
      paint(
        bounds.x + (i % bounds.w),
        bounds.y + Math.floor(i / bounds.w),
        1,
        1,
        data[i] ? 5 : 255,
      );
  const plan: FluxPlan = {
    modelMask: { bounds, data },
    compositeMask: {
      bounds,
      data: dilateBinaryMaskDisk(data, bounds.w, bounds.h, radius),
    },
    constraint: plane(bounds),
    featherPx: 0,
    usesTypographySegmentation: true,
    speechBubble: true,
  };
  const run = () => measureScreenedDialogue(selection, b, plan);
  return { ...s, bubble, text, bounds, at, owner, plan, paper, run };
}

it.each([
  { slope: 0.9, period: 7, flip: false, qwen: false },
  { slope: -0.7, period: 7, flip: true, qwen: true },
  { slope: 0.75, period: 5, flip: true, qwen: false },
  { slope: 0.9, period: 4, flip: false, qwen: true },
])(
  "continues the original hatch at $slope and pitch $period across a white-outlined column",
  ({ slope, period, flip, qwen }) => {
    const s = stipple(slope, flip, period);
    const { selection, width, height, paper, bitmap, bounds: r, plan, b } = s;
    const before = Buffer.from(bitmap);
    const c = buildPatternPageMask({
      ...selection,
      mode: "flux-region",
      measureIdeogramOutline: !qwen,
      measureQwenBrush: qwen,
      collectSourceGlyphEvidence: true,
    });
    assert.equal(c.inpaintWindows.length, 0);
    assert.equal(c.blocksErased, 1);
    assert.deepEqual(c.validationBlockIds, [b.id]);
    const patch = c.measuredPaper?.[0]?.patch;
    assert(patch);
    assert.deepEqual(patch.bounds, r);
    assert.equal(c.validationWindowMasks[0], patch);
    const after = Buffer.from(bitmap);
    pasteMeasuredPaper(c, after, width);
    assert.deepEqual(bitmap, before);
    let n = 0,
      original = 0,
      err = 0;
    for (let j = 0; j < width * height; j++) {
      if (after[4 * j] === before[4 * j]) continue;
      const x = (j % width) - r.x,
        y = Math.floor(j / width) - r.y,
        i = y * r.w + x;
      assert(x >= 0 && y >= 0 && x < r.w && y < r.h);
      assert(plan.compositeMask.data[i] && patch.data[i] && c.pageMask[j]);
      n++;
      err += Math.abs(after[4 * j] - paper[4 * j]);
      original += Math.abs(before[4 * j] - paper[4 * j]);
    }
    assert(n > 2000 && original > 100 * n);
    assert(err < 3 * n);
  },
);

it.each([
  { tone: 255, locked: false, changed: true },
  { tone: 130, locked: false, changed: false },
  { tone: 255, locked: true, changed: false },
])(
  "repairs only authorized pale gaps between glyphs ($tone, locked $locked)",
  ({ tone, locked, changed }) => {
    const { bounds: r, plan, paint, run } = stipple();
    const x = 50,
      y = 83,
      i = y * r.w + x;
    assert(!plan.compositeMask.data[i] && plan.constraint);
    if (locked) plan.constraint.data[i] = 0;
    paint(r.x + x, r.y + y, 1, 1, tone);
    const out = run();
    assert(out);
    assert.equal(!!out.data[i], changed);
    if (changed) assert(Math.abs(out.pixels[3 * i] - 113) < 4);
  },
);

it("keeps previous work, unrelated stock and detector gaps out of the restoration", () => {
  const cases: Array<(s: ReturnType<typeof stipple>) => void> = [
    (s) => {
      s.selection.workflowDialogueRunId = undefined;
    },
    (s) => {
      s.selection.workflowDialogueRunId = "stale";
    },
    (s) => {
      s.page.inpaintedImagePath = "earlier.png";
    },
    (s) => {
      s.b.sourceDirection = "horizontal";
    },
    (s) => {
      s.plan.constraint = null;
    },
    (s) => {
      s.plan.sharedDialogueIds = [s.b.id];
    },
    (s) => {
      s.bubble[s.at(s.bounds.x + 50, s.bounds.y + 83)] = -10;
    },
    (s) => {
      s.owner.data.fill(0);
    },
    (s) => {
      s.plan.modelMask.data.fill(0);
    },
    (s) => {
      s.plan.compositeMask.data.fill(0);
    },
    (s) => {
      s.detect("text", s.word);
    },
    (s) => {
      s.bitmap[4 * s.at(s.bounds.x + 55, s.bounds.y + 90)] = 255;
    },
    (s) => {
      s.paint(s.bounds.x + 24, s.bounds.y + 22, 36, 176, 27);
    },
  ];
  for (const edit of cases) {
    const s = stipple();
    edit(s);
    assert.equal(!!s.run(), false, edit.toString());
  }
});

it.each([
  "smooth",
  "uneven",
  "grid",
  "horizontal",
  "mismatch",
  "flat",
  "border",
  "steep",
  "coarse",
])("declines $0 backgrounds without a continuous diagonal", (kind) => {
  const slope = kind === "horizontal" ? 0 : kind === "steep" ? 1.39 : 0.9;
  const {
    bounds: r,
    plan,
    paint,
    width: w,
    paper,
    run,
  } = stipple(slope, false, kind === "coarse" ? 37 : 7);
  for (let i = 0; i < r.w * r.h; i++) {
    const x = i % r.w,
      y = Math.floor(i / r.w),
      p = 4 * ((r.y + y) * w + r.x + x);
    if (plan.compositeMask.data[i]) continue;
    const v = paper[p];
    let level = v;
    if (kind === "flat" && x > 69) level = 144;
    if (kind === "border" && y === 3) level = 0;
    if (kind === "grid") level = Math.round(v * 0.75 + ((x + y) % 2) * 63);
    if (kind === "uneven" && x > 56) level = paper[p + 4 * ((y % 6) - 3) * w];
    if (kind === "mismatch" && x > 57) level = 255 - v;
    if (kind === "smooth")
      level = Math.min(255, Math.max(0, Math.round(255 - (y - 40) * 1.9)));
    paint(r.x + x, r.y + y, 1, 1, level);
  }
  assert(!run());
});

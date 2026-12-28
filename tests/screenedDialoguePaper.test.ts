import assert from "node:assert/strict";
import { it } from "vitest";
import { screenedPage, type Dots } from "./screenedDialoguePaper.fixture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import {
  pasteMeasuredPaper,
  collectScreenedDialogue,
} from "../src/main/inpainting/patternMaskContext";
import { measureScreenedDialogue } from "../src/main/inpainting/screenedDialoguePaper";
import { fitDialogueScreen } from "../src/main/inpainting/screenedSoundTexture";
import { screenPrint } from "../src/main/inpainting/screenedDialogueInk";
import { readWindowMaskPixel as has } from "../src/main/inpainting/koharuTypographyMask";

type Fixture = ReturnType<typeof screenedPage>;
function read({ o, b, plan }: Fixture) {
  return measureScreenedDialogue(
    { ...o, selectedDialogue: new Set(o.page.blocks.map((k) => k.id)) },
    b,
    plan,
  );
}

function compare(dots: Dots) {
  const { o, b, base, bitmap, plan, clean, type } = screenedPage(dots);
  const original = Buffer.from(bitmap);
  assert.equal(base.inpaintWindows.length, 1);
  assert(!base.measuredPaper);
  const ctx = buildPatternPageMask({ ...o, collectSourceGlyphEvidence: true });
  assert.equal(ctx.inpaintWindows.length, 0, JSON.stringify(dots));
  assert.equal(ctx.blocksErased, 1);
  assert.equal(ctx.measuredPaper?.length, 1);
  const patch = ctx.measuredPaper[0].patch;
  assert.deepEqual(ctx.validationBlockIds, [b.id]);
  assert.equal(ctx.validationWindowMasks[0], patch);
  assert.equal(ctx.validationBindingsByBlockId.get(b.id)?.firstPassCore, patch);
  const out = Buffer.from(bitmap);
  pasteMeasuredPaper(ctx, out, o.width);
  assert.deepEqual(bitmap, original);
  let changed = 0,
    affected = 0,
    worst = 0,
    error = 0,
    hole = 0;
  assert(plan.constraint);
  for (let i = 0; i < clean.length; i++) {
    const x = i % o.width,
      y = Math.floor(i / o.width);
    const hit = out[4 * i] !== bitmap[4 * i];
    assert.equal(ctx.pageMask[i], Number(hit));
    assert.equal(has(patch, x, y), Number(hit));
    if (hit) {
      assert(has(plan.compositeMask, x, y) && has(plan.constraint, x, y));
      changed++;
      if (!type[i] && bitmap[4 * i] === 255 && out[4 * i] < 150) hole++;
    }
    assert.equal(out[4 * i + 3], 255);
    assert.equal(out[4 * i + 2], out[4 * i]);
    assert.equal(out[4 * i + 1], out[4 * i]);
    if (hit || bitmap[4 * i] !== clean[i]) {
      const e = Math.abs(out[4 * i] - clean[i]);
      worst = Math.max(worst, e);
      error += e;
      affected++;
    }
  }
  assert(changed > 2000 && hole > 100);
  assert(error / affected < 4 && worst < 48);
}

it("continues independently rendered fractional dot grids through body, small readings and white edges", () => {
  for (const dots of [
    {},
    { angle: 0 },
    { angle: 0.52 },
    { angle: 0.3, pitch: 7.5 },
    { small: true },
    { horizontal: true },
    { tight: true },
    { paper: 248 },
    { shift: [2.31, 3.77] as [number, number] },
  ])
    compare(dots);
});

it("checks both integer translations and fractional periods against the maximum cell area", () => {
  const w = 96,
    gray = new Uint8Array(w * w),
    points = Array.from(gray.keys()),
    bank = gray.map(() => 1);
  const field = (pitch: number) => {
    for (const i of points) {
      const a = (i % w) / pitch,
        b = Math.floor(i / w) / pitch;
      const r2 = (a - Math.round(a)) ** 2 + (b - Math.round(b)) ** 2;
      gray[i] = Math.round(255 - 228 * Math.exp((-0.5 * r2) / 0.075 ** 2));
    }
    return fitDialogueScreen({ w, gray, points }, bank);
  };
  assert(field(9));
  assert(!field(5));
  assert(!field(15.7));
  assert(!field(17));
});

it("allows only automatic Qwen and Ideogram requests to share the same measured dots", () => {
  const f = screenedPage({ small: true });
  const { b, o } = f;
  const ig = { ...o, measureQwenBrush: false, measureIdeogramOutline: true };
  const qwen = buildPatternPageMask(o);
  const other = buildPatternPageMask(ig);
  assert.equal(qwen.measuredPaper?.length, 1);
  assert.deepEqual(other.measuredPaper, qwen.measuredPaper);
  assert.deepEqual(other.pageMask, qwen.pageMask);
  for (const change of [
    { blockId: b.id },
    { blockIds: [b.id] },
    { excludedBlockIds: ["other"] },
    { measureQwenBrush: undefined },
    { measureIdeogramOutline: undefined },
    { measureQwenBrush: true },
    { measureIdeogramOutline: false },
    { conditionOnTypography: false },
    { mode: "codex-region" as const },
    { bubbleLayoutConstraintBlockIds: [] },
  ])
    assert(!read({ ...f, o: { ...ig, ...change } }));
  const selected = buildPatternPageMask({ ...ig, blockIds: [b.id] });
  assert(!selected.measuredPaper);
  assert.equal(selected.inpaintWindows.length, 1);
  f.paint(f.at(99, 53), 0);
  assert(!read({ ...f, o: ig }));
});

it("requires the untouched automatic dialogue and its protected first-pass mask", () => {
  const f = screenedPage();
  const { b, o, page, base, plan, word, segmentation, text, bubble, owner } = f;
  assert(read(f));
  for (const change of [
    { blockId: b.id },
    { blockIds: [b.id] },
    { excludedBlockIds: ["other"] },
    { measureQwenBrush: false },
    { measureIdeogramOutline: true },
    { conditionOnTypography: false },
    { mode: "codex-region" as const },
    { bubbleLayoutConstraintBlockIds: [] },
    { sourceEraseConstraintsByBlock: {} },
    { sourceEraseConstraintsByBlock: { [b.id]: owner, other: owner } },
    {
      sourceEraseConstraintsByBlock: {
        [b.id]: { ...owner, outlinedReading: owner },
      },
    },
    { sharedInpaintGroupIdsByBlock: { [b.id]: ["other"] } },
    { typographySegmentation: undefined },
    { width: o.width - 1 },
    { height: o.height - 1 },
  ])
    assert(!read({ ...f, o: { ...o, ...change } }));
  for (const change of [
    { inpaintedImagePath: "done" },
    { inpaintMaskPath: "mask" },
    { analysisStatus: "idle" as const },
    { blocks: [b, { ...b, id: "other" }] },
    { pageWorkflow: undefined },
  ])
    assert(!read({ ...f, o: { ...o, page: { ...page, ...change } } }));
  assert(
    !collectScreenedDialogue(o, b, plan, {
      ...base,
      supplementalPaper: [{ ...owner, pixels: new Uint8Array() }],
    }),
  );
  assert.throws(
    () => buildPatternPageMask({ ...o, signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
  for (const change of [
    { constraint: null },
    { speechBubble: false },
    { usesTypographySegmentation: false },
    { sharedDialogueIds: [b.id] },
  ])
    assert(!read({ ...f, plan: { ...plan, ...change } }));
  for (const change of [
    { bboxSpace: "pixels" as const },
    { inpaintExcluded: true },
    { sourceText: "" },
    { bubbleLayout: undefined },
    { bbox: { ...b.bbox, x: 0 } },
    { bbox: { ...b.bbox, y: 0 } },
    { bbox: { ...b.bbox, w: 40 } },
    { sourceText: "revised" },
  ]) {
    const next = { ...b, ...change };
    assert(
      !read({ ...f, b: next, o: { ...o, page: { ...page, blocks: [next] } } }),
    );
  }
  for (const detections of [
    [text],
    [text, bubble, bubble],
    [text, text],
    [bubble, bubble],
    [text, { ...bubble, score: 0.39 }],
    [{ ...text, score: 1.1 }, bubble],
    [{ ...text, mask: undefined }, bubble],
    [
      {
        ...text,
        mask: {
          width: o.width,
          height: o.height,
          logits: new Float32Array(o.width * o.height).fill(-10),
        },
      },
      bubble,
    ],
    [{ ...text, box: [word.x - 12, 36, 156, 188] as typeof text.box }, bubble],
  ])
    assert(
      !read({
        ...f,
        o: { ...o, typographySegmentation: { ...segmentation, detections } },
      }),
    );
  assert(plan.constraint);
  for (const mask of [
    owner,
    plan.modelMask,
    plan.compositeMask,
    plan.constraint,
  ]) {
    const { bounds: r, data } = mask;
    const i = (49 - r.y) * r.w + 79 - r.x;
    assert(data[i]);
    data[i] = 0;
    assert(!read(f));
    data[i] = 1;
  }
});

it("leaves isolated marks, crossing rules, broken or changing screens and tinted or translucent stock to the model", () => {
  const f = screenedPage(),
    { bitmap, paint, at, clean } = f;
  const original = Buffer.from(bitmap);
  const rect = (x: number, y: number, w: number, h: number, v: number) => {
    for (let i = x; i < x + w; i++)
      for (let j = y; j < y + h; j++) paint(at(i, j), v);
  };
  for (const disturb of [
    () => {
      bitmap[4 * at(102, 150) + 3] = 254;
    },
    () => {
      bitmap[4 * at(102, 150) + 2] = 42;
    },
    () => rect(99, 53, 3, 3, 0),
    () => rect(99, 53, 2, 3, 65),
    () => rect(76, 70, 66, 1, 0),
    () => rect(76, 70, 1, 40, 0),
    () => rect(75, 51, 13, 16, 0),
    () => rect(56, 25, 110, 5, 255),
    () => rect(54, 194, 116, 8, 255),
    () => rect(54, 37, 8, 140, 255),
    () => rect(162, 37, 8, 140, 255),
    () => rect(55, 36, 8, 16, 255),
    () => rect(56, 22, 112, 7, 0),
    () => rect(54, 22, 116, 10, 205),
    () => rect(54, 30, 116, 2, 0),
    () => rect(105, 83, 6, 40, 255),
    () => {
      for (let y = 23; y < 202; y++)
        for (let x = 56; x < 107; x++) {
          const i = at(x, y);
          paint(i, Math.round(bitmap[4 * i] * 0.86));
        }
    },
    () => {
      for (let i = 0; i < clean.length; i++)
        paint(i, ((i % 224) + Math.floor(i / 224)) % 8 ? 255 : 65);
    },
    () => {
      for (let i = 0; i < clean.length; i++) paint(i, clean[i]);
    },
  ]) {
    disturb();
    assert(!read(f), String(disturb));
    original.copy(bitmap);
  }
  assert(!read(screenedPage({ halo: 0 })));
});

it("rejects sparse strokes, out-of-scale marks and distant characters without detector support", () => {
  const sample = (size: number, h: number) => {
    const w = 120;
    const gray = new Uint8Array(w * h).fill(250),
      text = new Uint8Array(w * h);
    const allowed = text.map(() => 1);
    const prediction = gray.slice();
    for (let x = 2; x < 100; x += 21)
      for (let i = 0; i < size; i++)
        for (let j = 0; j < size; j++) {
          if (i >= 3 && i < size - 3 && Math.abs(j - size / 2) > 1) continue;
          const p = (j + 3) * w + x + i;
          gray[p] = 20;
          text[p] = 1;
        }
    return {
      gray,
      prediction,
      text,
      print: allowed,
      allowed,
      bounds: { x: 0, y: 0, w, h },
    };
  };
  assert(!screenPrint(sample(7, 48)));
  assert(!screenPrint(sample(10, 48)));
  assert(!screenPrint(sample(19, 160)));
  const s = sample(19, 46);
  assert(screenPrint(s));
  for (let x = 2; x < 85; x += 21)
    for (let i = 0; i < 4; i++) {
      const p = s.bounds.w * 38 + x + i;
      s.gray[p] = 60;
      if (x < 50) s.text[p] = 1;
    }
  assert(!screenPrint(s));
  s.gray[s.bounds.w * 38 + 2] = 250;
  s.gray[s.bounds.w * 38 + 3] = 250;
  assert(!screenPrint(s));
});

it("rejects a missing grid, insufficient samples, single-axis hatching and incompatible dimensions", () => {
  const w = 72,
    gray = new Uint8Array(w * w),
    points = Array.from(gray.keys()),
    bank = gray.map(() => 1);
  const samples = { w, gray, points };
  assert(!fitDialogueScreen({ ...samples, w: 0 }, bank));
  assert(!fitDialogueScreen({ ...samples, points: [] }, bank));
  assert(!fitDialogueScreen(samples, new Uint8Array()));
  assert(!fitDialogueScreen(samples, bank));
  for (const [a, b] of [
    [1, 0],
    [0, 1],
    [1, 1],
  ]) {
    for (const i of points)
      gray[i] = (a * (i % w) + b * Math.floor(i / w)) % 7 === 0 ? 40 : 255;
    assert(!fitDialogueScreen(samples, bank));
  }
});

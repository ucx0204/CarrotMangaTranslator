import { measureWorkflowSideInk } from "../src/main/inpainting/workflowSideInk";
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { finishWorkflowSides } from "../src/main/inpainting/workflowDialogueSidePaper";
import { interruptedSideRule } from "../src/main/inpainting/workflowSideRule";
import { finishPatternChanges } from "../src/main/inpainting/patternPageChanges";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { workflowDialogueProof } from "../src/main/pageWorkflow/workflowSideReadings";
import { cleanupPipelineTempDirs } from "./helpers/wholePagePipelineHarness";
import { sideFixture } from "./workflowSide.fixture";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import {
  panelIndex,
  rimX,
  paintSideTag,
  type Shape,
} from "./fixtures/workflowSideTag";

afterEach(() => {
  vi.unstubAllEnvs();
  return cleanupPipelineTempDirs();
});

type Edit = Parameters<typeof finishWorkflowSides>[0];
const pos = (x: number, y: number) => 1000 * y + x;

async function sample(paper = 255) {
  const { detect, read, finish, context, options } = await sideFixture();
  const page = finish(await read(await detect()));
  vi.stubEnv(
    "MANGA_TRANSLATOR_LOG_PATH",
    join(options.outputDir, "checks.log"),
  );
  const { width, height } = page;
  const source = Buffer.alloc(width * height * 4, 255);
  const detection = makeFilledDetection(
    "onomatopoeia",
    2,
    [277, 199, 315, 275],
  );
  const logits = new Float32Array(width * height).fill(-10);
  detection.mask = { width, height, logits };
  detection.score = 0.85;
  const masked: number[] = [];
  const rule: number[] = [];
  for (let y = 196; y < 278; y++)
    for (let x = 274; x < 318; x++) {
      const i = pos(x, y);
      const ink =
        x >= 286 &&
        x <= 305 &&
        ((y >= 206 && y <= 228) || (y >= 246 && y <= 268));
      const line = x === 279 || x === 280;
      if (ink) {
        logits[i] = 10;
        masked.push(i);
      }
      if (line) rule.push(i);
      const shade = ink || line ? (paper === 255 ? 0 : 255) : paper;
      source.fill(shade, i * 4, i * 4 + 3);
    }
  source.fill(0, pos(221, 247) * 4, pos(221, 247) * 4 + 3);
  const blockId = page.blocks[0].id;
  const proof = workflowDialogueProof(context, page, [blockId]);
  assert(proof.workflowDialogueSides?.length);
  const bitmap = Buffer.from(source);
  bitmap.fill(255, pos(221, 247) * 4, pos(221, 247) * 4 + 3);
  const pageMask = new Uint8Array(width * height);
  pageMask[pos(221, 247)] = 1;
  const input: Edit = {
    page,
    width,
    height,
    source,
    bitmap,
    erasedBlockIds: [blockId],
    pageMask,
    options: {
      ...proof,
      blockIds: [blockId],
      preserveExistingInpainting: true,
      inpaintingEngine: {
        model: "ideogram-4.6-q4",
        runtimePath: "",
        backend: "mock",
        runRootDir: "",
        inpaint: vi.fn(),
        dispose: vi.fn(),
      },
      typographySegmentation: {
        imageWidth: width,
        imageHeight: height,
        detections: [detection],
      },
    },
  };
  return { input, detection, rule, masked, blockId, proof };
}

it.each(["ideogram-4.6-q4", "qwen-image-2.1"] as const)(
  "erases only proven strokes in %s, keeps the rule, and records every additional pixel",
  async (model) => {
    const { input, masked, rule, proof } = await sample();
    const engine = input.options.inpaintingEngine;
    assert(engine);
    engine.model = model;
    const original = Buffer.from(input.source);
    const result = finishWorkflowSides(input);
    expect(result).toEqual(proof.workflowDialogueSides);
    expect(input.source.equals(original)).toBe(true);
    expect(
      masked.every(
        (i) => input.bitmap[4 * i + 1] === 255 && input.pageMask[i] === 1,
      ),
    ).toBe(true);
    expect(
      rule.every((i) => input.bitmap[4 * i + 1] === 0 && !input.pageMask[i]),
    ).toBe(true);
    expect(input.pageMask.reduce((a, v) => a + v, 0)).toBe(masked.length + 1);
    expect(engine.inpaint).not.toHaveBeenCalled();
  },
);

it("fills black holes inside a closed light outline on dark paper", async () => {
  const { input } = await sample(35);
  for (let y = 212; y <= 220; y++)
    for (let x = 292; x <= 299; x++) {
      const i = pos(x, y);
      input.source.fill(0, i * 4, i * 4 + 3);
      input.bitmap.fill(0, i * 4, i * 4 + 3);
    }
  expect(finishWorkflowSides(input)).toHaveLength(1);
  expect(input.bitmap[pos(293, 215) * 4]).toBe(35);
  expect(input.pageMask[pos(293, 215)]).toBe(1);
  expect(input.bitmap[pos(279, 215) * 4]).toBe(255);
});

it("rejoins a thinned outer rail from both banks while keeping its intact edge", async () => {
  const { input } = await sample();
  for (let y = 196; y < 278; y++)
    for (let x = 307; x <= 310; x++) {
      const i = 4 * pos(x, y);
      const v = x < 310 && y >= 214 && y <= 220 ? 255 : 4;
      input.source.fill(v, i, i + 3);
      input.bitmap.fill(v, i, i + 3);
    }
  expect(finishWorkflowSides(input)).toHaveLength(1);
  for (let x = 307; x <= 310; x++) {
    expect(input.bitmap[4 * pos(x, 216)]).toBe(4);
    expect(input.pageMask[pos(x, 216)]).toBe(x === 310 ? 0 : 1);
    expect(input.pageMask[pos(x, 209)]).toBe(0);
  }
});

it("preserves the drawing when a confirmed pair points to a different block or region", async () => {
  const { input, blockId } = await sample();
  const before = Buffer.from(input.bitmap);
  for (const pair of [
    { blockId, regionId: "FX404" },
    { blockId: "orphan", regionId: "FX001" },
  ]) {
    input.options.workflowDialogueSides = [pair];
    expect(
      finishWorkflowSides({ ...input, erasedBlockIds: [pair.blockId] }),
    ).toBeUndefined();
    expect(input.bitmap.equals(before)).toBe(true);
  }
});

it("preserves the model's finished background and rejects a partial conflicting edit", async () => {
  const { input, masked } = await sample();
  input.bitmap.fill(90, masked[0] * 4, masked[0] * 4 + 3);
  const dirty = Buffer.from(input.bitmap);
  expect(finishWorkflowSides(input)).toBeUndefined();
  expect(input.bitmap.equals(dirty)).toBe(true);
  for (const i of masked) input.bitmap.fill(248 + (i % 6), i * 4, i * 4 + 3);
  const done = Buffer.from(input.bitmap);
  expect(finishWorkflowSides(input)).toHaveLength(1);
  expect(input.bitmap.equals(done)).toBe(true);
});

it("cannot repair a failed primary window by altering detached pixels", async () => {
  const { input, blockId, proof } = await sample();
  const { width, height } = input;
  const maskContext = createEmptyPatternMaskContext(width, height);
  maskContext.validationBlockIds = [blockId];
  maskContext.validationWindowMasks = [
    { bounds: { x: 221, y: 247, w: 1, h: 1 }, data: Uint8Array.of(1) },
  ];
  const failed = Buffer.from(input.source);
  const untouched = finishPatternChanges({
    ...input,
    bitmap: failed,
    maskContext,
  });
  expect(untouched).toEqual({
    erasedBlockIds: [],
    incompleteBlockIds: [blockId],
  });
  expect(failed.equals(input.source)).toBe(true);
  expect(maskContext.pageMask.some(Boolean)).toBe(false);
  const done = finishPatternChanges({ ...input, maskContext });
  expect(done).toEqual({
    erasedBlockIds: [blockId],
    incompleteBlockIds: [],
    resolvedDialogueSides: proof.workflowDialogueSides,
  });
});

it("never authorizes protected, selected, stale, ambiguous or legacy pages", async () => {
  const { input, detection, blockId } = await sample();
  const { page, options } = input;
  const { typographySegmentation, inpaintingEngine } = options;
  assert(typographySegmentation && inpaintingEngine);
  const original = Buffer.from(input.bitmap);
  const before = input.pageMask.slice();
  for (const patch of [
    { workflowDialogueSides: [] },
    { blockIds: [] },
    { blockId },
    { excludedBlockIds: [blockId] },
    { preserveExistingInpainting: false },
    { protectedMask: input.pageMask },
    { sourceEvidenceMode: "required" as const },
    { inpaintingEngine: { ...inpaintingEngine, model: "lama-manga" as const } },
    { typographySegmentation: undefined },
    { typographySegmentation: { ...typographySegmentation, imageWidth: 999 } },
    {
      typographySegmentation: {
        ...typographySegmentation,
        detections: [detection, detection],
      },
    },
    {
      typographySegmentation: {
        ...typographySegmentation,
        detections: [{ ...detection, score: 0.5 }],
      },
    },
  ])
    expect(
      finishWorkflowSides({ ...input, options: { ...options, ...patch } }),
    ).toBeUndefined();
  for (const patch of [
    { erasedBlockIds: [] },
    { page: { ...page, pageWorkflow: undefined } },
    { page: { ...page, inpaintedImagePath: "old" } },
    {
      page: { ...page, blocks: [{ ...page.blocks[0], inpaintExcluded: true }] },
    },
    {
      page: {
        ...page,
        blocks: [{ ...page.blocks[0], sourceText: "では別の文" }],
      },
    },
  ])
    expect(finishWorkflowSides({ ...input, ...patch })).toBeUndefined();
  expect(original.equals(input.bitmap)).toBe(true);
  expect(before.every((v, i) => v === input.pageMask[i])).toBe(true);
});

it("leaves mixed ink joined to the frame, coloured paper and midtones for review", async () => {
  const { input } = await sample();
  for (const fill of [0, 1]) {
    const { source, bitmap } = input;
    if (fill === 0) source[4 * pos(276, 204)] = 0;
    else {
      source[4 * pos(276, 204)] = 255;
      for (let x = 274; x < 287; x++)
        source.fill(0, pos(x, 212) * 4, pos(x, 212) * 4 + 3);
    }
    expect(finishWorkflowSides(input)).toBeUndefined();
    expect(bitmap[4 * pos(289, 220)]).toBe(0);
  }
  const gray = await sample(132);
  expect(finishWorkflowSides(gray.input)).toBeUndefined();
  const tinted = (await sample()).input;
  for (let y = 196; y < 278; y++)
    for (let x = 274; x < 318; x++) {
      const i = 4 * pos(x, y);
      if (tinted.source[i] === 255) {
        tinted.source.fill(232, i, i + 3);
        tinted.bitmap.fill(232, i, i + 3);
      }
    }
  expect(finishWorkflowSides(tinted)).toBeUndefined();
});

function line() {
  const bounds = { x: 0, y: 0, w: 42, h: 70 };
  const gray = new Uint8Array(42 * 70).fill(255),
    edit = new Uint8Array(gray.length);
  for (let y = 0; y < 70; y++) {
    gray.fill(4, 42 * y + 32, 42 * y + 36);
    if (y >= 36 && y <= 42) {
      gray.fill(244, 42 * y + 32, 42 * y + 35);
      gray[42 * y + 30] = 23;
      edit.fill(1, 42 * y + 30, 42 * y + 34);
    }
  }
  return { bounds, gray, edit };
}

it("only repairs a narrowed upright supported by matching full-width samples and a continuous stroke", () => {
  expect(interruptedSideRule(line())).toMatchObject({ first: 36, last: 42 });
  const corner = line();
  corner.gray.fill(255, 0, 42 * 18);
  corner.gray.fill(4, 42 * 5, 42 * 5 + 35);
  const broken = line();
  broken.gray.fill(255, 42 * 37 + 32, 42 * 37 + 36);
  const unrelated = line();
  unrelated.edit.fill(0);
  const shifted = line();
  for (let y = 56; y < 70; y++) shifted.gray[42 * y + 32] = 255;
  const duplicate = line();
  for (let y = 0; y < 70; y++) duplicate.gray.fill(1, 42 * y + 10, 42 * y + 14);
  for (const uncertain of [corner, broken, unrelated, shifted, duplicate])
    expect(interruptedSideRule(uncertain)).toBeUndefined();
});

async function panelTag(shape?: Shape) {
  const { input, detection } = await sample();
  const layout = input.options.typographySegmentation;
  assert(layout && detection.mask);
  const balloon = makeFilledDetection("bubble", 1, [180, 182, 294, 377]);
  layout.detections.push(balloon);
  const { logits } = detection.mask;
  const shade = paintSideTag(input, logits, shape);
  return { input, shade, balloon, logits };
}

it("restores both gaps across an attached reading and preserves the original panel and pen", async () => {
  const { input } = await panelTag();
  const { bitmap, source, pageMask } = input;
  const original = Buffer.from(source);
  expect(finishWorkflowSides(input)).toEqual(
    input.options.workflowDialogueSides,
  );
  expect(source.equals(original)).toBe(true);
  expect(bitmap[4 * panelIndex(8, 10)]).toBe(255);
  expect(bitmap[4 * panelIndex(30, 36)]).toBe(255);
  for (let y = 4; y < 64; y++) {
    const k = panelIndex(Math.round(rimX(y)), y);
    expect(
      Math.min(bitmap[4 * k - 4], bitmap[4 * k], bitmap[4 * k + 4]),
    ).toBeLessThan(130);
  }
  for (let y = 0; y < 82; y++)
    for (let x = 0; x < 44; x++) {
      const i = panelIndex(x, y);
      if (bitmap[4 * i] === source[4 * i]) continue;
      expect(pageMask[i]).toBe(1);
      expect(x >= 3 && x < 41 && y > 5 && y <= 57).toBe(true);
    }
  const done = Buffer.from(bitmap);
  finishWorkflowSides(input);
  expect(bitmap.equals(done)).toBe(true);
});

it("preserves an unproven attached mark if either gap or the balloon lacks support", async () => {
  for (const change of ["balloon", "rule", "stub", "instance", "edited"]) {
    const { input, balloon, shade, logits } = await panelTag();
    if (change === "balloon") balloon.score = 0.3;
    if (change === "rule") shade(17, 1, 255);
    if (change === "stub") shade(35, 4, 0);
    if (change === "instance")
      logits.fill(-10, panelIndex(0, 21), panelIndex(0, 24));
    if (change === "edited") {
      const pixel = 4 * panelIndex(15, 10);
      input.bitmap.fill(17, pixel, pixel + 3);
    }
    const before = Buffer.from(input.bitmap);
    expect(finishWorkflowSides(input), change).toBeUndefined();
    expect(input.bitmap.equals(before)).toBe(true);
  }
});

it.each([
  "bowed",
  "blocked",
  "tilted",
  "offset",
  "heavy",
  "missing",
  "faded",
] as const)("preserves all source pixels on a %s contour", async (shape) => {
  const { input } = await panelTag(shape);
  const before = Buffer.from(input.bitmap);
  expect(finishWorkflowSides(input)).toBeUndefined();
  expect(input.bitmap.equals(before)).toBe(true);
});

// Two projected dots are weakly covered by the detector. The third and
// both glyphs are strong. A horizontal ruling at the edge is unrelated ink.
function marginalPause(slope = 2, includeStrong = true) {
  const w = 60,
    h = 125,
    bounds = { x: 40, y: 120, w, h },
    instance = new Uint8Array(w * h),
    gray = new Uint8Array(w * h).fill(255);
  const ink = (x: number, y: number, a: number, b: number, maskWidth = a) => {
    for (let i = y; i < y + b; i++) {
      gray.fill(24, i * w + x, i * w + x + a);
      instance.fill(1, i * w + x, i * w + x + maskWidth);
    }
  };
  ink(15, 15, 14, 22);
  ink(13, 46, 12, 26);
  ink(31, 49, 9, 24);
  ink(0, 86, 9, 1, 0);
  gray[53 * w + 28] = 161;
  const dots = [];
  for (let i = 0; i < 3; i++) {
    const x = 34 + i * slope,
      y = 88 + i * 10;
    ink(x, y, 5, 5, includeStrong && i === 2 ? 5 : 2);
    dots.push(y * w + x + 2);
  }
  return { cell: { bounds, gray, instance }, dots };
}

it("uses three equally spaced tilted dots only with a verified pause and a detector anchor", () => {
  const { cell, dots } = marginalPause();
  const initial = cell.instance.slice(),
    source = cell.gray.slice();
  const pause = measureWorkflowSideInk(cell, "ええ…");
  assert(pause);
  expect(dots.every((i) => pause.strokes[i] && pause.edit[i])).toBe(true);
  expect(pause.edit[53 * 60 + 28]).toBe(1);
  expect(pause.edit[86 * 60 + 5]).toBe(0);
  expect(cell.gray).toEqual(source);
  expect(cell.instance).toEqual(initial);
  for (const attempt of [
    measureWorkflowSideInk(cell),
    measureWorkflowSideInk(cell, "ええ"),
    measureWorkflowSideInk(marginalPause(2, false).cell, "ええ…"),
    measureWorkflowSideInk(marginalPause(5).cell, "ええ…"),
  ]) {
    expect(attempt?.edit[dots[0]] ?? 0).toBe(0);
  }
});

it("protects hard marks and neighbouring strokes between two printed stems", () => {
  const { cell } = marginalPause();
  const position = 53 * 60 + 28;
  cell.gray[position] = 74;
  expect(measureWorkflowSideInk(cell, "はい...")?.edit[position]).toBe(0);
  cell.gray[position] = 151;
  cell.gray[position + 1] = 153;
  expect(measureWorkflowSideInk(cell, "はい...")?.edit[position]).toBe(0);
  cell.gray[position] = 255;
  cell.gray[position + 1] = 255;
  cell.instance.fill(0, 108 * 60 + 30, 113 * 60 + 45);
  expect(measureWorkflowSideInk(cell, "はい...")?.edit[88 * 60 + 34] ?? 0).toBe(
    0,
  );
});

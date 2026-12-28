import { expect, it } from "vitest";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";
import { matchPatternBackgroundTone } from "../src/main/inpainting/patternBackgroundTone";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { makePage } from "./koharuTypographyMask.fixture";

const width = 96,
  height = 80;

function exposure(shift: (x: number, y: number) => number, ink = true) {
  const page = makePage();
  page.width = width;
  page.height = height;
  page.blocks[0].textRole = "ordinary";
  const ctx = createEmptyPatternMaskContext(width, height);
  const bounds = { x: 14, y: 12, w: 64, h: 56 };
  const core = { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(1) };
  ctx.inpaintWindows.push(bounds);
  ctx.inpaintWindowMasks.push(core);
  ctx.inpaintCompositeMasks.push(core);
  ctx.validationWindowMasks.push(core);
  ctx.validationBlockIds.push(page.blocks[0].id);
  ctx.inpaintWindowConstraints.push(null);
  ctx.inpaintWindowGroupIds.push([]);
  ctx.inpaintSpeechBubbleWindows.push(false);
  ctx.inpaintCompositeFeatherPx.push(0);
  const source = Buffer.alloc(width * height * 4, 255);
  const result = Buffer.from(source),
    clean = Buffer.from(source);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const p = 4 * (y * width + x);
      const inside = x >= 14 && x < 78 && y >= 12 && y < 68;
      const tone = 92 + Math.floor(x / 3) + Math.floor(y / 5);
      const offset = inside ? shift(x, y) : 0;
      const letter =
        ink && y >= 21 && y <= 55 && x > 22 && x < 68 && x % 12 < 4;
      const rule = y === 41;
      const pixel = rule ? [0, 0, 0] : [tone, tone + 12, tone + 29];
      clean.set(pixel, p);
      source.set(letter && !rule ? [19, 19, 19] : pixel, p);
      result.set(rule ? pixel : pixel.map((v) => v + offset), p);
    }
  return { source, result, ctx, page, clean };
}

it.each([
  "qwen-image-2.1",
  "flux-klein",
  "aot-inpainting",
  "lama-manga",
  "codex",
] as const)(
  "matches native paper through the %s page engine and preserves the cut line",
  async (model) => {
    const { source, result, ctx, page, clean } = exposure(() => 12);
    const bitmap = Buffer.from(source);
    const engine: InpaintingEngine = {
      model,
      backend: "cpu",
      runtimePath: "runtime",
      runRootDir: "run",
      async inpaint(image) {
        result.copy(image);
      },
      async dispose() {},
    };
    await runPatternInpaintingEngine({
      bitmap,
      width,
      height,
      maskContext: ctx,
      toneReference: { source, page },
      engine,
    });
    expect(bitmap.equals(model === "codex" ? result : clean)).toBe(true);
  },
);

it.each([
  "uneven",
  "half unchanged",
  "too dark",
  "too bright",
  "no text",
  "unchanged",
  "tint",
  "shadow",
])("retains a proposal without consistent exposure evidence (%s)", (kind) => {
  const { source, result, ctx, page } = exposure((x, y) => {
    if (kind === "too dark") return -38;
    if (kind === "too bright") return 35;
    if (kind === "uneven") return x < 48 ? 15 : 2;
    if (kind === "half unchanged") return x < 48 ? 0 : 4;
    if (kind === "shadow") return x > 20 && x < 70 && y > 20 && y < 60 ? 18 : 0;
    if (kind === "unchanged") return 0;
    return 11;
  }, kind !== "no text");
  if (kind === "tint")
    for (let i = 0; i < result.length; i += 4) result[i] += 15;
  const copy = Buffer.from(result);
  matchPatternBackgroundTone(source, result, ctx, page);
  expect(result.equals(copy)).toBe(true);
});

it("corrects a consistent lift across a softly blended edge", () => {
  const { source, result, ctx, page, clean } = exposure(
    (x, y) => 12 + (((x + y) % 3) - 1) * 4,
  );
  matchPatternBackgroundTone(source, result, ctx, page);
  const p = 4 * (width * 34 + 37);
  expect(Math.abs(result[p] - clean[p])).toBeLessThanOrEqual(4);
});

it("preserves unchanged pixels, transparent edges, and changes outside the owned mask", () => {
  const { source, result, ctx, page, clean } = exposure(() => 15);
  const preserved = [
    0,
    4 * (width * 32 + 26),
    4 * (width * 56 + 52),
    4 * (width * 38 + 35),
  ];
  const { bounds, data } = ctx.inpaintCompositeMasks[0];
  const allowed = data.slice();
  allowed[(38 - bounds.y) * bounds.w + 35 - bounds.x] = 0;
  ctx.inpaintWindowConstraints[0] = { bounds, data: allowed };
  result.set([12, 15, 11, 32], preserved[0]);
  result.set(source.subarray(preserved[1], preserved[1] + 4), preserved[1]);
  result[preserved[2] + 3] = 192;
  for (const p of preserved) result.copy(clean, p, p, p + 4);
  matchPatternBackgroundTone(source, result, ctx, page);
  expect(result.equals(clean)).toBe(true);
});

it.each(["manual", "shared", "sound"])(
  "does not adjust %s artwork under a globally consistent shift",
  (kind) => {
    const { source, result, ctx, page } = exposure(() => 13);
    const before = Buffer.from(result);
    if (kind === "sound") page.blocks[0].textRole = "sound";
    if (kind === "manual")
      page.blocks[0].bubbleLayout = {
        version: 1,
        direction: "horizontal",
        confidence: 1,
        insetRatio: 0,
        regions: [
          {
            spans: [
              { blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 },
            ],
          },
        ],
        origin: "manual",
      };
    if (kind === "shared")
      ctx.inpaintCompositeMasks[0] = { ...ctx.inpaintCompositeMasks[0] };
    matchPatternBackgroundTone(source, result, ctx, page);
    expect(result.equals(before)).toBe(true);
  },
);

it("also matches a uniformly darkened fill without moving pure white or black", () => {
  const { source, result, ctx, page, clean } = exposure(() => -11);
  const white = 4 * (width * 24 + 42);
  result.fill(255, white, white + 3);
  clean.fill(255, white, white + 3);
  matchPatternBackgroundTone(source, result, ctx, page);
  expect(result.equals(clean)).toBe(true);
});

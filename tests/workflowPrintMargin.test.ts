import { expect, it } from "vitest";
import { makePage } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { preserveScreenMargin } from "../src/main/inpainting/ideogramInk";
import {
  type PrintField,
  nearbyPeer,
} from "../src/main/inpainting/workflowPrintDetail";
import { completeOutlineColumn } from "../src/main/inpainting/workflowPrintOutline";
import { protectUnselectedFluxPlan } from "../src/main/inpainting/patternBlockEligibility";
import { coalesceSharedConstrainedWindows } from "../src/main/inpainting/patternSharedWindows";
import type { InpaintingWindowMask } from "../src/main/inpainting/inpaintingEngine";

function brokenArc() {
  const page = makePage(),
    b = page.blocks[0];
  b.sourceText = "……そうですか";
  b.bubbleLayout = {
    version: 1,
    direction: "vertical",
    origin: "detected",
    confidence: 0.91,
    insetRatio: 0,
    regions: [],
  };
  const w = 175,
    h = 230,
    bounds = { x: 0, y: 0, w, h };
  const gray = new Uint8Array(w * h).fill(255);
  const at = (x: number, y: number) => x + w * y;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const d = Math.abs(Math.hypot(x - 60, y - 108) - 65);
      if (d < 1.5)
        gray[at(x, y)] = Math.max(110, 255 - Math.round((1.5 - d) * 125));
    }
  const box = (x: number, y: number, dx: number, dy: number, g: number) => {
    for (let i = y; i < y + dy; i++) gray.fill(g, at(x, i), at(x + dx, i));
  };
  // A large hollow glyph followed by three slanted, hollow punctuation dots.
  box(76, 38, 44, 44, 255);
  box(77, 39, 42, 42, 10);
  box(80, 42, 36, 36, 255);
  box(86, 50, 22, 21, 0);
  for (let j = 0; j < 3; j++) {
    const x = 102 + 2 * j,
      y = 84 + 8 * j;
    box(x - 2, y - 2, 8, 7, 10);
    box(x, y, 4, 3, 255);
  }
  const bitmap = Buffer.alloc(gray.length * 4, 255);
  for (let i = 0; i < gray.length; i++) bitmap.fill(gray[i], 4 * i, 4 * i + 3);
  const ink = new Uint8Array(gray.length);
  const paper = {
    bounds,
    data: ink.slice(),
    pixels: Uint8Array.of(255, 255, 255),
  };
  const f: PrintField = {
    o: {
      page,
      width: w,
      height: h,
      bitmap,
      sourceEraseConstraintsByBlock: {
        [b.id]: { bounds, data: new Uint8Array(gray.length).fill(1) },
      },
    },
    word: { x: 36, y: 37, w: 91, h: 164 },
    bounds,
    em: 26,
    gray,
    mark: ink.slice(),
    at: (i) => 4 * i,
    inWord: (i) => i % w >= 36 && i % w < 127 && i >= 37 * w && i < 201 * w,
    allowed: () => true,
  };
  return {
    f,
    b,
    at,
    gray,
    box,
    ink,
    paper,
    repair: () => completeOutlineColumn(f, b, ink, paper),
  };
}

it("restores the curved rim through an unsegmented outline and its three dots", () => {
  const { repair, at, ink, paper, gray } = brokenArc();
  const source = gray.slice();
  repair();
  expect(ink[at(78, 42)]).toBe(1);
  expect(ink[at(104, 98)]).toBe(1);
  expect(ink[at(128, 44)]).toBe(0);
  const shade = (x: number, y: number) => paper.pixels[at(x, y) * 3];
  expect(shade(78, 42)).toBe(255);
  expect(shade(104, 98)).toBe(255);
  expect(
    Math.min(...Array.from({ length: 18 }, (_, i) => shade(96, 48 + i))),
  ).toBeLessThan(200);
  expect(gray).toEqual(source);
});

it.each([
  "no-pause",
  "missing-dot",
  "no-arc",
  "coloured",
  "owned",
  "outside",
  "already-painted",
  "solid",
] as const)("keeps %s detail outside verified hollow text intact", (kind) => {
  const { f, b, at, repair, box, ink, paper } = brokenArc();
  if (kind === "no-pause") b.sourceText = "そうですか";
  if (kind === "missing-dot") box(102, 84, 4, 3, 10);
  if (kind === "no-arc") box(0, 0, 73, 101, 255);
  if (kind === "coloured") f.gray = undefined;
  if (kind === "owned") f.mark[at(82, 45)] = 1;
  if (kind === "outside") f.allowed = () => false;
  if (kind === "already-painted") paper.data[at(82, 45)] = 1;
  if (kind === "solid") box(80, 42, 36, 36, 0);
  repair();
  expect(ink.some(Boolean)).toBe(false);
  expect(paper.pixels.length).toBe(3);
});

function screen() {
  const width = 64,
    height = 64;
  const stencil = new Uint8Array(width * height);
  const owner = new Uint8Array(stencil.length).fill(1);
  const original = Buffer.alloc(4 * stencil.length, 255);
  const result = Buffer.alloc(original.length, 17);
  for (let y = 0; y < height; y++) {
    if (y >= 24 && y < 40) stencil.fill(1, y * width + 24, y * width + 40);
    for (let x = 0; x < width; x++) {
      const k = 4 * (y * width + x);
      original.fill((y + x) % 2 ? 64 : 196, k, k + 3);
    }
  }
  owner.fill(0, 0, width);
  return { input: { original, width, height, stencil }, result, owner };
}

it("keeps the original screen beyond the stroke halo only within the selected margin", () => {
  const { input, owner, result } = screen();
  const before = Buffer.from(input.original);
  expect(preserveScreenMargin(input, owner, result)).toBe(result);
  expect(input.original.equals(before)).toBe(true);
  const pixel = (x: number, y: number) => result[4 * (y * input.width + x)];
  expect(pixel(0, 0)).toBe(17);
  expect(pixel(0, 1)).toBe(64);
  expect(pixel(15, 25)).toBe(196);
  expect(pixel(16, 25)).toBe(17);
  expect(pixel(26, 25)).toBe(17);
  expect(pixel(63, 63)).toBe(196);
});

it("declines mismatched, partial, coloured, untextured and tiny margins before editing", () => {
  const { input, owner, result } = screen();
  const reject = (pixels: Uint8Array) => {
    expect(preserveScreenMargin(input, pixels, result)).toBeUndefined();
    expect(result.every((v) => v === 17)).toBe(true);
  };
  reject(owner.subarray(1));
  reject(owner.slice().fill(0, 0, 30 * input.width));
  reject(input.stencil);
  input.original[4 * input.width]++;
  reject(owner);
  input.original.fill(185);
  reject(owner);
});

it.each([0, 1])(
  "merges both lobes without losing protected balloon metadata on side %i",
  (side) => {
    const masks: InpaintingWindowMask[] = [0, 1].map((i) => ({
      bounds: { x: 10 + i, y: 5, w: 3, h: 2 },
      data: Uint8Array.of(1, 1, 1, 0, 0, 0),
    }));
    masks[side].ideogramPrint = "balloon";
    masks[1].data.set([0, 0, 1, 0, 1, 0]);
    const context = {
      inpaintWindows: masks.map((m) => m.bounds),
      inpaintWindowMasks: masks,
      inpaintCompositeMasks: masks,
      inpaintWindowConstraints: masks,
      inpaintCompositeFeatherPx: [1, 2],
      inpaintWindowGroupIds: [["paired"], ["paired"]],
      inpaintSpeechBubbleWindows: [true, true],
    };
    expect(coalesceSharedConstrainedWindows(context)).toEqual([0]);
    const modelMask = context.inpaintWindowMasks[0];
    expect(modelMask.ideogramPrint).toBe("balloon");
    expect([...modelMask.data]).toEqual([1, 1, 1, 1, 0, 0, 1, 0]);
    const page = makePage();
    page.width = page.height = 64;
    const target = page.blocks[0];
    page.blocks = [
      target,
      {
        ...target,
        id: "adjacent",
        bbox: pixelsToBbox({ x: 13, y: 5, w: 2, h: 2 }, 64, 64),
      },
    ];
    const plan = {
      modelMask,
      compositeMask: modelMask,
      constraint: modelMask,
      featherPx: 0,
    };
    protectUnselectedFluxPlan(plan, {
      page,
      blockIds: [target.id],
      conditionOnTypography: true,
    });
    for (const part of [plan.modelMask, plan.compositeMask, plan.constraint]) {
      expect(part.ideogramPrint).toBe("balloon");
      expect(part.data[0]).toBe(1);
      expect(part.data[3]).toBe(0);
    }
    expect(modelMask.data[3]).toBe(1);
  },
);

it("uses a stable high-contrast margin only for a verified reading and leaves its ink alone", () => {
  const { input, owner } = screen();
  const { width, original } = input;
  for (let i = 0; i < owner.length; i++) {
    const x = i % width;
    original.fill(x < 14 ? 22 : x < 49 ? 154 : 241, 4 * i, 4 * i + 3);
  }
  const result = Buffer.from(original);
  const sample = 4 * (width + 4),
    center = 4 * (width * 30 + 30);
  result.fill(37, sample, sample + 3);
  result.fill(226, center, center + 3);
  const changed = Buffer.from(result);
  expect(preserveScreenMargin(input, owner, result)).toBeUndefined();
  expect(result.equals(changed)).toBe(true);
  const different = Buffer.from(result);
  different.fill(233, 4 * width, 12 * width);
  expect(preserveScreenMargin(input, owner, different, true)).toBeUndefined();
  expect(preserveScreenMargin(input, owner, result, true)).toBe(result);
  expect(result[sample]).toBe(22);
  expect(result[center]).toBe(226);
});

it("stops unregistered ink from crossing into another caption in the measurement margin", () => {
  const { f, b, at, ink } = brokenArc();
  const { page } = f.o;
  page.width = f.bounds.w;
  page.height = f.bounds.h;
  for (const x of [139, 143]) {
    page.blocks.push({
      ...b,
      id: "peer" + x,
      bbox: pixelsToBbox({ x, y: 50, w: 18, h: 32 }, page.width, page.height),
    });
  }
  const stroke = at(145, 60);
  ink[stroke] = 1;
  expect(nearbyPeer(f, b.id, ink)).toBe(true);
  f.mark[stroke] = 1;
  expect(nearbyPeer(f, b.id, ink)).toBe(false);
});

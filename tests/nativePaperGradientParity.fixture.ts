import { deepStrictEqual } from "node:assert/strict";
import { assert, expect, it, vi } from "vitest";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import {
  measureQwenPaperGradient,
  selectedPaperGradient,
} from "../src/main/inpainting/qwenPaperGradient";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import {
  compare,
  ink,
  raster,
  useRuntime,
  width,
  frame as grid,
  word,
} from "./nativeRasterCompare.fixture";

const frame = { x: 98, y: 50, w: 180, h: 264 };
const at = (x: number, y: number) => (y - frame.y) * frame.w + x - frame.x;

function flatReading(level = 255, cut?: number, partial = false) {
  const s = paperScene({ x: 112, y: 64, w: 152, h: 236 });
  const { b, bitmap, page, word, selection, paint, detect } = s;
  const owner = plane({ x: 88, y: 40, w: 200, h: 284 });
  selection.workflowDialogueRunId = received(page);
  selection.blockIds = [b.id];
  // Joint readings skip the exact repeated-tile candidate and exercise
  // the gradient fallback on stock below the white-paper threshold.
  if (level < 240)
    selection.sharedInpaintGroupIdsByBlock = { [b.id]: ["joint"] };
  if (partial) selection.blockId = b.id;
  b.bubbleLayout = s.layout;
  detect("bubble", owner.bounds);
  detect("text", word);
  paint(frame.x, frame.y, frame.w, frame.h, level);
  for (let y = 76; y < 284; y += 24)
    for (let x = 131; x < 255; x += 28) paint(x, y, 7, 14, 18);
  if (cut !== undefined) {
    paint(130, 76, 1, 1, level - cut);
    owner.data[(76 - owner.bounds.y) * owner.bounds.w + 130 - owner.bounds.x] =
      0;
    selection.bubbleLayoutConstraintBlockIds = [b.id];
    selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
  }
  const original = Buffer.from(bitmap);
  const before = owner.data.slice();
  const patch = selectedPaperGradient(selection, b, word, frame);
  expect(bitmap.equals(original)).toBe(true);
  deepStrictEqual(owner.data, before);
  return patch;
}

type Stock =
  | "rows"
  | "columns"
  | "reversed"
  | "coloured"
  | "dots"
  | "blank"
  | "cut"
  | "no banks";

function gradientImage(stock: Stock) {
  const bitmap = raster();
  for (let i = 0; i < ink.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    let level = 212 + Math.floor((stock === "columns" ? y : x) / 6);
    if (stock === "reversed") level -= 190;
    const paper =
      stock === "coloured" ? [level, 81, 54] : [level, level, level];
    if (stock !== "blank" && ink[i])
      paper.fill(stock === "reversed" ? 245 : 15);
    bitmap.set(paper, 4 * i);
    if (
      (x === 0 && (stock === "columns" || stock === "no banks")) ||
      (y === 0 && (stock === "rows" || stock === "no banks"))
    )
      bitmap[4 * i + 3] = 0;
  }
  if (stock === "dots")
    for (const y of [17, 52, 71, 112])
      for (const x of [17, 105, 115, 122])
        bitmap.set([116, 116, 116], 4 * (y * width + x));
  if (stock === "cut") bitmap[4 * ink.indexOf(1) + 3] = 0;
  return bitmap;
}

function reviewedGradient(stock: Stock) {
  const bitmap = gradientImage(stock);
  const original = Buffer.from(bitmap);
  const calls: unknown[] = [];
  const patch = measureQwenPaperGradient(
    bitmap,
    width,
    grid,
    word,
    true,
    (sample, marks) => {
      // Keep the callback's view of the exact scored fit, including the
      // original residual and marks before the following ringing passes.
      calls.push({
        ...sample,
        data: sample.data.slice(),
        marks: marks && [...marks],
      });
      sample.data[width * 11 + 11] = 1;
    },
  );
  expect(bitmap.equals(original)).toBe(true);
  return { patch, calls };
}

export function verifyPaperGradientStages() {
  it("finishes retries with no registered callback on the original pixel grid", () => {
    const retry = (stock: Stock) => {
      const bitmap = gradientImage(stock);
      const before = Buffer.from(bitmap);
      const result = measureQwenPaperGradient(bitmap, width, grid, word, true);
      deepStrictEqual(bitmap, before);
      return result;
    };
    for (const stock of [
      "rows",
      "columns",
      "coloured",
      "dots",
      "reversed",
      "cut",
      "blank",
    ] as const) {
      const patch = compare(["gradientBanks", "gradientPatch"], () =>
        retry(stock),
      );
      if (stock === "cut" || stock === "blank") expect(patch).toBeUndefined();
      else expect(patch?.data.some(Boolean)).toBe(true);
    }
    const original = retry("dots");
    const runtime = acquireRaster();
    assert(runtime?.gradientReading);
    const gradientReading = vi.fn(runtime.gradientReading);
    const old = useRuntime({
      ...runtime,
      gradientReading,
      gradientPatch: undefined,
    });
    try {
      deepStrictEqual(retry("dots"), original);
      expect(gradientReading).toHaveBeenCalledOnce();
    } finally {
      old.mockRestore();
    }
  });

  it("clips fresh gradients once and preserves the original for peer or legacy checks", () => {
    const fresh = compare(["gradientReading", "clipSelectedPaper"], () =>
      flatReading(228, 36),
    );
    expect(fresh?.data[at(130, 76)]).toBe(0);
    expect(fresh?.data[at(131, 76)]).toBe(1);
    expect(
      compare(["clipSelectedPaper"], () => flatReading(228, 37)),
    ).toBeUndefined();
    deepStrictEqual(
      compare(["clipPaper"], () => flatReading(228, 36, true)),
      fresh,
    );
    const native = acquireRaster();
    assert(native?.clipPaper);
    const clipPaper = vi.fn(native.clipPaper);
    const old = useRuntime({
      ...native,
      clipSelectedPaper: undefined,
      clipPaper,
    });
    try {
      deepStrictEqual(flatReading(228, 36), fresh);
      expect(clipPaper).toHaveBeenCalledOnce();
    } finally {
      old.mockRestore();
    }
  });

  it("checks the selected strokes against the owner in page-aligned JPEG cells", () => {
    for (const level of [255, 249]) {
      const full = compare(["flatReading"], () => flatReading(level));
      expect(full?.pixels).toEqual(Uint8Array.of(level, level, level));
      const edge = compare(["flatReading"], () => flatReading(level, 36));
      expect(edge?.data[at(130, 76)]).toBe(0);
      expect(edge?.data[at(131, 76)]).toBe(1);
      const split = compare(["flatReading"], () => flatReading(level, 37));
      expect(split).toBeUndefined();
    }
  });

  it("preserves gradient orientation, review, aligned marks and final alpha veto", () => {
    for (const stock of [
      "rows",
      "columns",
      "reversed",
      "coloured",
      "dots",
      "cut",
      "blank",
    ] as const) {
      const { patch, calls } = compare(
        ["gradientBanks", "gradientReading"],
        () => reviewedGradient(stock),
      );
      expect(calls).toHaveLength(stock === "blank" ? 0 : 1);
      if (stock === "cut" || stock === "blank") expect(patch).toBeUndefined();
      else expect(patch?.data[width * 11 + 11]).toBe(1);
      if (stock === "dots")
        expect(calls[0]).toMatchObject({ marks: expect.any(Array) });
    }
    const none = compare(["gradientBanks"], () => reviewedGradient("no banks"));
    expect(none).toEqual({ patch: undefined, calls: [] });
  });
}

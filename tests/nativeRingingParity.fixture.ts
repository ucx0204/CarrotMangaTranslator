import {
  tryRetainedMarks,
  tryMeasuredMarks,
  tryMarkPartition,
  tryContourTips,
} from "../src/main/runtimeSupport/nativeContour";
import {
  tryWhiteRinging,
  trySourceAgreement,
  trySourceSubstrate,
} from "../src/main/runtimeSupport/nativeSourcePaper";
import { findDialogueMarks } from "../src/main/inpainting/dialoguePaperMarks";
import { straddlingStroke, index } from "./dialogueMarkScene.fixture";
import { expect, it } from "vitest";
import { clearQwenPaperRinging } from "../src/main/inpainting/qwenFlatText";
import { compare } from "./nativeRasterCompare.fixture";

function shade(x: number, y: number, v: number, d: number, ink: boolean) {
  let gray = ink ? 255 : v;
  if (!ink && x >= -6 && x < 50 && y >= -5 && y < 54 && d % 6 === 0)
    gray -= d % 47;
  // Thin strokes run into artwork, including light and diagonal lines.
  if (x < 0 && y === 11) gray = 252;
  if (x > 51 && y + 17 === x) gray = 5;
  if (x > 50 && x < 56 && y > 16 && y < 21) gray = (x + y) % 2 ? 217 : 248;
  return gray;
}
function compressionScene(seed: number) {
  const width = 125 + (seed % 4),
    height = 107 + (seed % 3);
  const n = width * height;
  const mask = new Uint8Array(n);
  const original = Buffer.alloc(n * 4, 255);
  const after = Buffer.alloc(n * 4, 255);
  const left = seed % 2 ? 3 : 42;
  let random = seed + 33;
  const noise = () => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return (random >>> 8) % 1000;
  };
  const tint = seed % 3;
  for (let i = 0; i < n; i++) {
    const x = (i % width) - left,
      y = Math.floor(i / width) - 24;
    const d = noise();
    const v = 255 - (d < (seed % 6) * 85 ? 20 : d % 4);
    const ink =
      x >= 0 && x <= 50 && y >= 0 && y < 54 && (x % 13 < 3 || y % 21 < 4);
    if (ink) mask[i] = 255;
    const gray = shade(x, y, v, d, ink);
    after.set([gray, gray - tint, gray, 45 + (i % 211)], 4 * i);
    original.set(ink ? [15, 30, 25, 255] : [v, v - tint, v, 255], 4 * i);
  }
  return { width, height, mask, original, after };
}

export function verifyRingingStages() {
  it("declines invalid registration and overlapping result storage without changing paper", () => {
    const {
      width,
      height,
      mask: changed,
      original,
      after: result,
    } = compressionScene(2);
    const bounds = { x: 0, y: 0, w: width, h: height },
      outside = { ...bounds, x: -1 };
    const owner = { bounds, data: changed };
    const input = { owner, original, result, changed, page: { width } };
    const before = Buffer.from(original);
    expect(tryWhiteRinging(original, original, width, height, bounds)).toBe(
      false,
    );
    expect(tryWhiteRinging(original, result, width, height + 1, bounds)).toBe(
      false,
    );
    expect(
      tryWhiteRinging(original, result.subarray(1), width, height, bounds),
    ).toBe(false);
    expect(tryWhiteRinging(original, result, width, height, outside)).toBe(
      false,
    );
    expect(
      trySourceAgreement(original, result, [changed.length]),
    ).toBeUndefined();
    const crop = { width, height, original, stencil: changed };
    expect(trySourceSubstrate(crop, result, [-1])).toBeUndefined();
    expect(tryRetainedMarks(input, outside)).toBeUndefined();
    expect(tryMeasuredMarks(input, outside, changed)).toBeUndefined();
    expect(
      tryMeasuredMarks(input, bounds, changed.subarray(1)),
    ).toBeUndefined();
    expect(
      tryMarkPartition(input, owner, bounds, changed.subarray(1), bounds),
    ).toBeUndefined();
    expect(
      tryContourTips(original.subarray(1), width, bounds, bounds, true),
    ).toBeUndefined();
    expect(original.equals(before)).toBe(true);
  });
  it("preserves the exact punctuation and shared-glyph patch masks under partition and protection changes", () => {
    const [joined, protectedMarks, noPeer, empty, ignored] = compare(
      ["measuredMarks", "retainedMarks", "markPartition"],
      () => {
        const { page, block, owner, options, source, result, context } =
          straddlingStroke();
        const segmentation = options.typographySegmentation;
        if (!segmentation) throw Error("Invalid fixture");
        const input = {
          page,
          block,
          segmentation,
          owner,
          original: source,
          result,
          changed: context.pageMask,
          active: context.validationBlockIds,
          owners: options.sourceEraseConstraintsByBlock,
          groups: options.sharedInpaintGroupIdsByBlock,
        };
        const guard = new Uint8Array(context.pageMask.length);
        guard[index(68, 76)] = 1;
        return [
          findDialogueMarks(input),
          findDialogueMarks({ ...input, protectedMask: guard }),
          findDialogueMarks({ ...input, active: [block.id] }),
          findDialogueMarks({
            ...input,
            changed: new Uint8Array(guard.length),
          }),
          findDialogueMarks({
            ...input,
            result: Buffer.alloc(source.length, 255),
          }),
        ];
      },
    );
    expect(joined.length).toBeGreaterThan(protectedMarks.length);
    expect(noPeer.length).toBeLessThan(joined.length);
    expect(empty).toEqual([]);
    expect(ignored).toEqual([]);
  });

  it("matches pale shoulders and mixed paper banks at the image edge, keeping alpha and continuing pen strokes", () => {
    for (let seed = 0; seed < 24; seed++) {
      const { width, height, mask, original, after } = compressionScene(seed);
      const result = compare(["whiteRinging"], () => {
        const changed = Buffer.from(after);
        clearQwenPaperRinging(original, changed, mask, width, height);
        return changed;
      });
      expect(result.every((v, i) => i % 4 !== 3 || v === after[i])).toBe(true);
    }
  });
  it("separates tiny compression fragments from protected ink at the chamfer boundary", () => {
    const width = 100,
      height = 90,
      mask = new Uint8Array(width * height);
    const original = Buffer.alloc(4 * mask.length, 255),
      after = Buffer.from(original);
    function pen(out: Buffer, x: number, y: number, v: number) {
      const offset = 4 * (width * y + x);
      out.fill(v, offset, offset + 3);
    }
    for (let y = 31; y < 57; y++) {
      mask[width * y + 48] = 255;
      pen(original, 48, y, 22);
    }
    pen(after, 46, 40, 244);
    pen(after, 44, 51, 182);
    for (let x = 51; x < 70; x++) pen(after, x, 40, 252);
    const result = compare(["whiteRinging"], () => {
      const changed = Buffer.from(after);
      clearQwenPaperRinging(original, changed, mask, width, height);
      return changed;
    });
    expect(result[4 * (40 * width + 46)]).toBe(255);
    expect(result[4 * (51 * width + 44)]).toBe(182);
    expect(result[4 * (40 * width + 51)]).toBe(252);
  });
}

import { assert, expect, it } from "vitest";
import {
  tryPrintNotes,
  tryPrintShade,
} from "../src/main/runtimeSupport/nativeWorkflowPrint";
import { sharedAsidePaper } from "../src/main/inpainting/sharedAsidePaper";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { compare, useRuntime } from "./nativeRasterCompare.fixture";
import { dialogue, sample, mask, width, height } from "./workflowPrint.fixture";
import { splitReading } from "./fixtures/splitReading";
import { received } from "./fixtures/dialoguePaper";

function printedPage(tone: number) {
  const bounds = { x: 42, y: 58, w: 108, h: 156 },
    word = { x: 67, y: 78, w: 58, h: 116 };
  const { o } = sample(word);
  const n = bounds.w * bounds.h,
    gray = new Uint8Array(n).fill(tone),
    mark = new Uint8Array(n);
  for (const [x, y] of [35, 64, 93, 122].flatMap((y) => [
    [36, y],
    [70, y],
  ])) {
    for (let dy = -11; dy <= 11; dy++)
      for (let dx = -11; dx <= 11; dx++) {
        const i = (y + dy) * bounds.w + x + dx,
          a = Math.min(Math.abs(dx), Math.abs(dy)),
          b = Math.max(Math.abs(dx), Math.abs(dy));
        if (a <= 2 && b <= 8) {
          gray[i] = 20;
          mark[i] = 1;
        } else if (a <= 6) gray[i] = 255;
      }
  }
  return { o, bounds, word, em: 20, gray, mark };
}

export function verifyRegisteredPaperStages() {
  it("passes the original crop coordinates and paper tones through the caption fit", () => {
    const field = printedPage(222);
    const { bounds, gray, mark } = field;
    const accepted = tryPrintShade(field);
    assert(accepted);
    const { ink, patch } = accepted;
    expect(ink).toEqual(mark);
    const before = gray.slice();
    for (let i = 0; i < gray.length; i++) {
      if (!mark[i] && gray[i] !== 255) continue;
      if (patch.data[i] !== 1 || patch.pixels[3 * i] !== 222)
        throw Error("lost ink or white stroke on gray paper");
    }
    const limit = mask(bounds);
    limit.data[35 * bounds.w + 36] = 0;
    expect(tryPrintShade({ ...field, limit })).toBeUndefined();
    expect(tryPrintShade({ ...field, gray: undefined })).toBeUndefined();
    expect(
      tryPrintShade({ ...field, word: { ...field.word, w: 0 } }),
    ).toBeUndefined();
    expect(gray).toEqual(before);
  });
  it("joins a verified ruby glyph only on its own paper", () => {
    const f = printedPage(255);
    const limit = mask(f.bounds),
      data = f.mark.slice();
    const patch = { data, pixels: Uint8Array.of(255, 255, 255) };
    const ids = Array.from(
      { length: 16 },
      (_, i) => (32 + Math.floor(i / 4)) * f.bounds.w + 48 + (i % 4),
    );
    for (const i of ids) f.gray[i] = 38;
    f.mark[ids[1]] = 1;
    const run = () => tryPrintNotes({ ...f, limit }, patch, true, false);
    expect(tryPrintNotes(f, patch, true, true)).toBeUndefined();
    const added = run();
    assert(added);
    expect(Array.from(added).sort((a, b) => a - b)).toEqual(ids);
    limit.data[ids[1]] = 0;
    expect(run()).toBeUndefined();
    expect(ids.every((i) => !data[i])).toBe(true);
  });
  it.each([true, false])(
    "recognises a cropped stroke only on a trusted first pass (%s)",
    (first) => {
      const word = { x: 0, y: 64, w: 65, h: 128 };
      const s = sample(word);
      s.b.sourceText = "行きます";
      s.o.measureQwenBrush = false;
      s.o.selectedDialogue = new Set([s.b.id]);
      s.o.sourceEraseConstraintsByBlock = { [s.b.id]: mask(word) };
      const logits = new Float32Array(width * height).fill(-10);
      s.detection.mask = { logits, width, height };
      for (let k = 0; k < 4; k++) {
        const x = k ? 15 : 0,
          y = 77 + k * 25;
        s.paint(x, y, 14, 15, 10);
        for (let j = y; j < y + 15; j++)
          logits.fill(10, j * width + x, j * width + x + 14);
      }
      if (first) {
        s.o.workflowDialogueRunId = received(s.o.page);
        assert(s.o.workflowDialogueRunId);
      }
      s.b.bubbleLayout = dialogue;
      const saved = Buffer.from(s.bitmap);
      const p = compare(["workflowPrint"], s.measure);
      expect(p ? readWindowMaskPixel(p, 0, 80) : 0).toBe(Number(first));
      expect(s.bitmap.equals(saved)).toBe(true);
    },
  );
  it("interprets selected gray levels as a mask and neutral pixels, never a solid white fill", () => {
    const { selection, other, lower, second } = splitReading();
    const saved = second.data.slice();
    const spy = useRuntime({
      balloonAside: (_w, _g, _p, _o, _b, _a, out) => {
        out[102] = 1;
        out[103] = 134;
        out[104] = 255;
        return 2;
      },
    });
    try {
      const patch = sharedAsidePaper(selection, other, lower);
      assert(patch);
      expect(Array.from(patch.data.subarray(101, 106))).toEqual([
        0, 1, 1, 1, 0,
      ]);
      expect(Array.from(patch.pixels.subarray(306, 315))).toEqual([
        1, 1, 1, 134, 134, 134, 255, 255, 255,
      ]);
      expect(second.data).toEqual(saved);
    } finally {
      spy.mockRestore();
    }
  });
}

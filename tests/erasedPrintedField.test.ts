import { placard, paintedPaper } from "./savedSound.fixture";
import { describe, expect, it } from "vitest";
import { erasedPrintedField } from "../src/main/inpainting/erasedPrintedField";

describe("using an already cleared title in the editor", () => {
  it.each([
    [6, 3],
    [20, 16],
  ])(
    "keeps the decorated background in a %i by %i print with an offset frame",
    (cols, rows) => {
      const p = placard(cols, rows);
      expect(p.accepted()).toBe(true);
      p.letter(cols - 1, rows - 1, true, false);
      expect(p.accepted()).toBe(false);
      p.snapshot.mask.fill(1);
      expect(p.accepted()).toBe(false);
    },
  );

  it("requires a matched local mask and the disappearance of the print, independent of mask coverage", () => {
    const { snapshot, accepted, letter } = placard();
    letter(2, 1, false, false);
    letter(3, 1, false, false);
    expect(accepted()).toBe(false);
    snapshot.mask.fill(1);
    expect(accepted()).toBe(true);
    snapshot.after.set(snapshot.before);
    expect(accepted()).toBe(false);
    snapshot.mask.fill(0);
    snapshot.after.fill(255);
    expect(accepted()).toBe(false);
  });

  it("does not infer a full title from a few damaged strokes or an unrelated change", () => {
    const { snapshot, letter } = placard(3, 2);
    expect(erasedPrintedField(snapshot)).toBe(false);
    letter(0, 0, true);
    expect(erasedPrintedField(snapshot)).toBe(false);
  });

  it("declines incomplete and oversized rasters before scanning", () => {
    const { snapshot } = placard();
    const check = (overrides: Partial<typeof snapshot>) =>
      erasedPrintedField({ ...snapshot, ...overrides });
    expect(check({ before: Buffer.alloc(0) })).toBe(false);
    expect(check({ after: Buffer.alloc(0) })).toBe(false);
    expect(check({ box: { ...snapshot.box, w: 60 } })).toBe(false);
    expect(check({ box: { ...snapshot.box, w: 2000, h: 1300 } })).toBe(false);
  });
});

// The illustration has a dense grid of preserved edges. Its dark strokes
// outnumber the strokes of the light headline, even after a perfect edit.
it("reuses a removed light title over preserved illustration edges and vetoes one surviving letter", () => {
  const frame = paintedPaper();
  const {
    before,
    after,
    mask,
    box: { w },
  } = frame;
  expect(erasedPrintedField(frame)).toBe(true);
  mask.fill(1);
  for (let y = 18; y < 44; y++) {
    const a = (y * w + 17) * 4;
    before.copy(after, a, a, a + 21 * 4);
  }
  expect(erasedPrintedField(frame)).toBe(false);
});
it("requires a saved change to many separate strokes on coloured paper", () => {
  const frame = paintedPaper();
  frame.mask.fill(0);
  expect(erasedPrintedField(frame)).toBe(false);
  expect(erasedPrintedField(paintedPaper(3, 2))).toBe(false);
  const plain = paintedPaper();
  for (let i = 0; i < plain.before.length; i += 4) {
    plain.before.fill(plain.before[i + 1], i, i + 3);
    plain.after.fill(plain.after[i + 1], i, i + 3);
  }
  expect(erasedPrintedField(plain)).toBe(false);
});

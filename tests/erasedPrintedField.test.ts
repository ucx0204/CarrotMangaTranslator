import { describe, expect, it } from "vitest";
import { erasedPrintedField } from "../src/main/inpainting/erasedPrintedField";
import { erasedSoundStrokes } from "../src/main/inpainting/erasedSoundStrokes";

function placard(cols = 6, rows = 3) {
  const box = { x: 43, y: 37, w: 42 * cols + 20, h: 40 * rows + 36 },
    { w, h } = box;
  const width = w + box.x + 30,
    mask = new Uint8Array(width * (h + box.y + 14));
  const before = Buffer.alloc(w * h * 4, 255),
    after = Buffer.from(before);
  const at = (x: number, y: number) => 4 * (y * w + x);
  function letter(col: number, row: number, kept = false, masked = true) {
    const x0 = col * 42 + 17,
      y0 = row * 40 + 18;
    for (let y = 0; y < 26; y++)
      for (let x = 0; x < 21; x++) {
        if (x % 9 > 2 && y % 11 > 3) continue;
        const i = at(x + x0, y + y0);
        before.set(col % 2 === 0 ? [141, 121, 212] : [183, 146, 94], i);
        if (kept) before.copy(after, i, i, i + 3);
        mask[(box.y + y + y0) * width + box.x + x + x0] = Number(masked);
      }
  }
  for (let row = 0; row < rows; row++) {
    const a = at(5, row * 40 + 9);
    before.fill(84, a, a + 4 * (w - 10));
    after.fill(84, a, a + 4 * (w - 10));
    for (let col = 0; col < cols; col++) letter(col, row);
  }
  const snapshot = { before, after, box, width, mask };
  const accepted = () => erasedSoundStrokes(box, before, after, mask, width);
  return { snapshot, letter, accepted };
}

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
function paintedPaper(cols = 8, rows = 4) {
  const { snapshot } = placard(cols, rows);
  const {
    box: { w, h, x, y },
    before,
    after,
    mask,
    width,
  } = snapshot;
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const k = 4 * (r * w + c);
      const back =
        (Math.floor(r / 6) + Math.floor(c / 6)) % 2
          ? [20, 46, 94, 255]
          : [142, 169, 194, 255];
      after.set(back, k);
      before.set(
        mask[(y + r) * width + x + c] ? [253, 251, 249, 255] : back,
        k,
      );
    }
  return snapshot;
}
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

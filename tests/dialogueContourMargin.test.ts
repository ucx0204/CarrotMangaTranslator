import { expect, it } from "vitest";
import { finishDialogueContour } from "../src/main/inpainting/dialogueContour";
import { measureRimReading } from "../src/main/inpainting/workflowSideInk";
import { paperScene } from "./fixtures/dialoguePaper";

function sideGlyphs() {
  const {
    page,
    b,
    bitmap: original,
    width,
    height,
    paint,
    detect,
    segmentation,
  } = paperScene({ x: 95, y: 76, w: 26, h: 71 }, 22);
  const center = (y: number) => Math.round(62 + (y - 72) ** 2 / 240);
  const index = (x: number, y: number) => y * width + x;
  const logits = detect("bubble", { x: 10, y: 10, w: 158, h: 158 }, false);
  for (let y = 12; y < 163; y++) {
    const x = center(y);
    logits.fill(10, index(x + 1, y), index(167, y));
    if (y < 59 || y > 115) paint(x - 1, y, 3, 1, 12);
  }
  for (const y of [60, 74, 88, 102]) paint(51, y, 24, 11, 12);
  const region = measureRimReading(original, width, height, {
    box: [44, 58, 95, 128],
    query: 17,
    confidence: 0.41,
  });
  if (!region) throw Error("Missing verified margin");
  const { side: readingBounds, bounds, edit, paper } = region;
  const result = Buffer.from(original),
    changed = new Uint8Array(width * height);
  // The actual page mask records only changes in pixel value. Already-white
  // gaps between the printed strokes stay unmarked in the persisted mask.
  for (let k = 0; k < edit.length; k++) {
    if (!edit[k]) continue;
    const i = index(
      bounds.x + (k % bounds.w),
      bounds.y + Math.floor(k / bounds.w),
    );
    if (original[4 * i + 1] === paper) continue;
    result.fill(paper, 4 * i, 4 * i + 3);
    changed[i] = 1;
  }
  const owner = { bounds, data: edit };
  const field = {
    page,
    block: b,
    readingBounds,
    owner,
    original,
    result,
    changed,
    segmentation,
  };
  return { field, center, index };
}

it("uses a verified white halo as evidence without recording a rectangular erase", () => {
  const { field, center, index } = sideGlyphs();
  const untouched = index(53, 72);
  const { changed, result } = field;
  expect(changed[untouched]).toBe(0);
  expect(changed[index(center(72), 72)]).toBe(0);
  finishDialogueContour(field);
  for (let y = 60; y <= 113; y++) {
    const x = center(y);
    expect(
      Math.min(...[-1, 0, 1].map((dx) => result[4 * index(x + dx, y)])),
    ).toBeLessThan(85);
  }
  expect(changed[index(center(72), 72)]).toBe(1);
  expect(changed[untouched]).toBe(0);
  expect(result[4 * untouched]).toBe(255);
});

it.each(["unowned", "ordinary", "protected", "no changed neighbours"] as const)(
  "leaves an unverified gap alone (%s)",
  (reason) => {
    const { field, center, index } = sideGlyphs();
    if (reason === "unowned") field.owner.data.fill(0);
    if (reason === "no changed neighbours") field.changed.fill(0);
    const protectedMask = new Uint8Array(field.changed.length);
    if (reason === "protected")
      protectedMask.fill(
        1,
        index(center(72) - 5, 72),
        index(center(72) + 5, 72),
      );
    const before = Buffer.from(field.result);
    finishDialogueContour({
      ...field,
      protectedMask,
      readingBounds: reason === "ordinary" ? undefined : field.readingBounds,
    });
    expect(before.equals(field.result)).toBe(true);
  },
);

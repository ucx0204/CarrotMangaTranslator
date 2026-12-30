import { assert, expect, it } from "vitest";
import { touchingDialoguePaper } from "../src/main/inpainting/touchingDialoguePaper";
import { completePaperOwners } from "../src/main/inpainting/qwenPaperOwnership";
import {
  pasteQwenPaperGradient,
  selectedPaperGradient,
} from "../src/main/inpainting/qwenPaperGradient";
import { paperScene, plane } from "./fixtures/dialoguePaper";

function attached(horizontal = false) {
  const frame = (x: number, y: number, w: number, h: number) =>
    horizontal ? { x: y, y: x, w: h, h: w } : { x, y, w, h };
  const word = frame(103, 70, 90, 176);
  const scene = paperScene(word),
    { page, b, layout, bitmap, paint, width, detect, segmentation, selection } =
      scene;
  b.bubbleLayout = layout;
  const outer = frame(100, 60, 100, 196);
  const owner = plane(frame(103, 63, 94, 190));
  const mark = detect("text", word, false);
  detect("bubble", outer);
  const fill = (
    x: number,
    y: number,
    w: number,
    h: number,
    value: number,
    stroke = false,
  ) => {
    const box = frame(x, y, w, h);
    paint(box.x, box.y, box.w, box.h, value);
    if (stroke)
      for (let j = box.y; j < box.y + box.h; j++)
        mark.fill(10, j * width + box.x, j * width + box.x + box.w);
  };
  fill(100, 60, 100, 196, 8);
  fill(103, 63, 94, 190, 255);
  for (const y of [79, 134, 189]) {
    const x = y === 189 ? 103 : 120;
    fill(x, y + 10, 51, 7, 13, true);
    fill(136, y, 7, 40, 13, true);
    fill(136, y + 34, 29, 6, 13, true);
  }
  const input = {
    word,
    page,
    bitmap,
    owner,
    peers: [] as (typeof word)[],
    reading: b.sourceText,
  };
  const patch = {
    blockId: b.id,
    bubbleLayout: layout,
    sourceEraseConstraint: owner,
  };
  const read = () => touchingDialoguePaper(input, segmentation);
  const complete = () =>
    completePaperOwners(
      page,
      [patch],
      bitmap,
      new AbortController().signal,
      [b.id],
      segmentation,
    )[0].sourceEraseConstraint;
  const shade = (data: Buffer, x: number, y: number) =>
    data[4 * (horizontal ? x * width + y : y * width + x) + 1];
  return {
    ...scene,
    selection,
    patch,
    frame,
    input,
    read,
    complete,
    mark,
    fill,
    shade,
  };
}

it.each([false, true])(
  "separates the touching letter from the frame and preserves its full width, horizontal=%s",
  (horizontal) => {
    const {
      bitmap,
      read,
      fill,
      shade,
      complete,
      width,
      word,
      b,
      selection,
      frame,
    } = attached(horizontal);
    // Very light JPEG fringe uphill of a detached stroke.
    fill(119, 90, 1, 4, 241);
    const before = Buffer.from(bitmap);
    const ink = read();
    assert(ink);
    const owner = complete();
    assert(owner?.captionPaper);
    const patch = selectedPaperGradient(
      { ...selection, sourceEraseConstraintsByBlock: { [b.id]: owner } },
      b,
      word,
      frame(89, 56, 118, 204),
    );
    assert(patch);
    const out = Buffer.from(bitmap);
    pasteQwenPaperGradient(patch, out, width);
    expect(bitmap.equals(before)).toBe(true);
    expect(shade(out, 119, 90)).toBe(255);
    for (const x of [100, 101, 102, 197, 198, 199])
      for (let y = 60; y < 256; y++) assert(shade(out, x, y) === 8);
    for (let x = 103; x < 197; x++)
      for (let y = 63; y < 253; y++) assert(shade(out, x, y) === 255);
  },
);

type Scene = ReturnType<typeof attached>;
const ambiguous: [string, (s: Scene) => void][] = [
  [
    "an unidentified mark between the printed letters",
    (s) => s.fill(117, 118, 8, 8, 9),
  ],
  ["another reading", (s) => s.input.peers.push(s.frame(169, 162, 23, 27))],
  ["a missing bubble", (s) => s.segmentation.detections.pop()],
  ["a weak bubble", (s) => (s.segmentation.detections[1].score = 0.4)],
  ["a stale text mask", (s) => s.segmentation.imageHeight--],
  ["open paper", (s) => s.fill(135, 56, 11, 14, 255)],
  [
    "a coloured illustration",
    (s) => {
      s.bitmap[(94 * s.width + 129) * 4] = 40;
    },
  ],
  ["a shaded background", (s) => s.fill(170, 75, 25, 173, 235)],
  [
    "a cut through the selected glyph",
    (s) => s.input.owner.data.fill(0, 0, 8000),
  ],
  ["a detached last line", (s) => s.fill(103, 199, 6, 7, 255)],
  ["a single letter", (s) => s.mark.fill(-10, 0, 180 * s.width)],
  ["a solid text box", (s) => s.mark.fill(10)],
  ["a selection over blank paper", (s) => s.fill(103, 63, 94, 190, 255)],
  ["an empty mask", (s) => s.mark.fill(-10)],
  ["a tiny box", (s) => (s.word.w = 14)],
];
it.each(ambiguous)(
  "declines a touching-paper shortcut with %s",
  (_, change) => {
    const s = attached();
    change(s);
    expect(s.read()).toBeUndefined();
  },
);
it("does not extend a manual or already erased boundary", () => {
  const s = attached();
  s.page.inpaintedImagePath = "existing.png";
  expect(s.complete()?.captionPaper).toBeUndefined();
  s.page.inpaintedImagePath = undefined;
  s.b.bubbleLayout = { ...s.layout, origin: "manual" };
  expect(s.complete()).toBe(s.input.owner);
});

import { expect, it } from "vitest";
import { splitDialogueFringe } from "../src/main/inpainting/crossingDialogueInk";
import { completePaperOwners } from "../src/main/inpainting/qwenPaperOwnership";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { paperScene, plane } from "./fixtures/dialoguePaper";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";

function sideReading() {
  const word = { x: 74, y: 70, w: 176, h: 154 };
  const scene = paperScene(word);
  const { b, layout, paint, bitmap, page, detect, width, segmentation } = scene;
  const reader = "よしっしゃべった";
  b.sourceText = reader;
  b.bubbleLayout = layout;
  for (let y = 50; y < 247; y++)
    for (let x = 56; x < 270; x++) if ((x + y) % 6 < 2) paint(x, y, 1, 1, 172);
  const owner = plane({ ...word, w: 151 });
  const mark = detect("text", word, false);
  segmentation.detections[0].score = 0.38;
  const stem = (x: number, y: number) => {
    paint(x, y, 4, 20, 14);
    paint(x, y + 15, 18, 5, 14);
    for (let j = y; j < y + 20; j++)
      mark.fill(10, j * width + x, j * width + x + (j < y + 15 ? 4 : 18));
  };
  for (const x of [92, 120, 148])
    for (const y of [88, 117, 146, 175]) stem(x, y);
  // A complete upper letter is above a clipped second letter. An unrelated
  // mark lower down has no contact with that pair. The panel rule continues
  // all the way through the reading and must stay in the artwork.
  paint(190, 0, 2, 330, 0);
  stem(218, 92);
  stem(218, 119);
  stem(228, 190);
  for (let y = 70; y < 113; y++)
    owner.data.fill(0, (y - 70) * 151 + 138, (y - 69) * 151);
  const input = {
    word,
    owner,
    bitmap,
    page,
    reading: reader,
    peers: [] as (typeof word)[],
  };
  const patch = {
    blockId: b.id,
    bubbleLayout: layout,
    sourceEraseConstraint: owner,
  };
  const fringe = () => splitDialogueFringe(input, segmentation);
  const complete = (shared = false) =>
    completePaperOwners(
      page,
      [{ ...patch, sharedInpaintGroupIds: shared ? ["join"] : [] }],
      bitmap,
      new AbortController().signal,
      [b.id],
      segmentation,
    )[0].sourceEraseConstraint;
  return { ...scene, mark, owner, input, fringe, complete };
}

it.each([false, true])(
  "registers split glyphs and the adjoining outside stroke without widening the reading (%s)",
  (shared) => {
    const { owner, complete, bitmap } = sideReading();
    const before = Buffer.from(bitmap);
    const result = complete(shared);
    if (!result) throw Error("Missing registered print");
    expect(readWindowMaskPixel(result, 218, 94)).toBe(1);
    expect(readWindowMaskPixel(result, 234, 135)).toBe(1);
    expect(readWindowMaskPixel(result, 229, 194)).toBe(0);
    expect(readWindowMaskPixel(result, 242, 131)).toBe(0);
    expect(readWindowMaskPixel(owner, 218, 94)).toBe(0);
    expect(readWindowMaskPixel(owner, 234, 135)).toBe(0);
    expect(bitmap.equals(before)).toBe(true);
  },
);

it.each([
  "peer",
  "effect",
  "manual",
  "weak",
  "ambiguous",
  "grid",
  "tinted",
  "old",
  "unanchored",
  "partial",
])("keeps unregistered or protected side print (%s)", (reason) => {
  const {
    page,
    b,
    owner,
    segmentation,
    input,
    mark,
    width,
    bitmap,
    complete,
    fringe,
  } = sideReading();
  if (reason === "peer") input.peers.push({ x: 216, y: 114, w: 20, h: 32 });
  if (reason === "effect")
    segmentation.detections.push(
      makeFilledDetection("onomatopoeia", 1, [220, 116, 248, 146]),
    );
  if (reason === "manual" && b.bubbleLayout) b.bubbleLayout.origin = "manual";
  if (reason === "weak") segmentation.detections[0].score = 0.2;
  if (reason === "ambiguous")
    segmentation.detections.push(segmentation.detections[0]);
  if (reason === "grid") segmentation.imageHeight++;
  if (reason === "tinted") bitmap[4 * (120 * width + 219)] = 255;
  if (reason === "old") page.inpaintedImagePath = "previous.png";
  if (reason === "unanchored") owner.data.fill(0);
  if (reason === "partial")
    for (let y = 119; y < 133; y++)
      mark.fill(-10, y * width + 218, y * width + 223);
  if (reason === "manual" || reason === "old")
    expect(complete() === owner).toBe(true);
  else expect(fringe()).toBeUndefined();
});

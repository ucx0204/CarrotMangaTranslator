import { scene } from "./savedSound.fixture";
import { expect, it } from "vitest";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { erasedSoundStrokes } from "../src/main/inpainting/erasedSoundStrokes";
import { recoverScreenedSound } from "../src/main/inpainting/ideogramScreenedPeer";
import {
  erasedScreenPrint,
  isolatedScreenedSound,
  screenedSoundCells,
} from "../src/main/inpainting/screenedSoundCells";

type Scene = ReturnType<typeof scene>;
function reused({ saved: f }: Scene) {
  return erasedSoundStrokes(f.box, f.before, f.after, f.mask, f.width);
}
it("uses the regular wide selection and protects non-selected ink even when its display width changed", () => {
  const { options: o, box, at } = scene(),
    original = Buffer.from(o.bitmap);
  const first = buildPatternPageMask({ ...o, hasProtectedMask: true });
  expect(first.inpaintWindowMasks[0].data.some(Boolean)).toBe(false);
  const plain = buildPatternPageMask({
    ...o,
    typographySegmentation: { ...o.typographySegmentation, detections: [] },
  });
  const c = buildPatternPageMask(o);
  expect(c.inpaintWindows).toEqual(plain.inpaintWindows);
  expect(c.inpaintWindows).not.toEqual(first.inpaintWindows);
  expect(c.validationBlockIds).toEqual(o.blockIds);
  expect(c.pageMask[at(113, 225)]).toBe(1);
  expect(plain.pageMask[at(113, 225)]).toBe(0);
  expect(c.pageMask[at(50, 225)]).toBe(0);
  for (const m of [
    c.inpaintWindowMasks[0],
    c.inpaintCompositeMasks[0],
    c.inpaintWindowConstraints[0],
    c.validationWindowMasks[0],
  ]) {
    if (!m) throw new Error("expected a constrained single sound");
    const read = (x: number, y: number) =>
      readWindowMaskPixel(m, box.x + x, box.y + y);
    expect(read(116, 35)).toBe(1);
    expect(read(113, 225)).toBe(1);
    expect(read(50, 225)).toBe(0);
    expect(read(59, 262)).toBe(0);
  }
  expect(o.bitmap.equals(original)).toBe(true);
  expect(o.typographySegmentation.detections.length).toBe(1);
});
it("accepts a saved mask covering both faces plus the adjoining dark outline", () => {
  const s = scene();
  expect(erasedScreenPrint(s.saved)).toBe(true);
  expect(reused(s)).toBe(true);
});
it.each([
  "unpainted tail",
  "unpainted dots",
  "empty mask",
  "blanket mask",
  "shifted mask",
  "transparent",
  "changes outside mask",
])("does not reuse a prior %s", (why) => {
  const s = scene(),
    { mask, after, restore, page } = s;
  if (why === "unpainted tail") restore(112, 224, 40, 7);
  if (why === "unpainted dots") restore(112, 128, 40, 96);
  if (why === "empty mask") mask.fill(0);
  if (why === "blanket mask") mask.fill(1);
  if (why === "shifted mask") mask.copyWithin(0, page.width);
  if (why === "transparent") after[3] = 150;
  if (why === "changes outside mask") after[0] = 2;
  expect(erasedScreenPrint(s.saved)).toBe(false);
  expect(reused(s)).toBe(false);
});

it("requires multiple closed, neutral faces carrying nearly the entire repeated screen", () => {
  const { options: o, box, paint, at } = scene();
  expect(screenedSoundCells(o, box)?.groups).toHaveLength(2);
  expect(screenedSoundCells(o, { ...box, w: 20 })).toBeUndefined();
  expect(screenedSoundCells(o, { ...box, w: 40, h: 40 })).toBeUndefined();
  expect(screenedSoundCells(o, { ...box, w: 800, h: 800 })).toBeUndefined();
  o.bitmap[4 * at(12, 25)]++;
  expect(screenedSoundCells(o, box)).toBeUndefined();
  o.bitmap[4 * at(12, 25)]--;
  for (let x = 124; x < 130; x++)
    for (let y = 224; y <= 231; y++) paint(x, y, 255);
  expect(screenedSoundCells(o, box)).toBeUndefined();
  o.bitmap.fill(255);
  expect(screenedSoundCells(o, box)).toBeUndefined();
});

it("refuses extra dotted stock outside the closed glyphs and irregular non-print textures", () => {
  const { options: o, box, paint } = scene();
  for (let y = 130; y < 209; y += 8)
    for (let x = 8; x < 90; x += 8)
      for (let j = 0; j < 3; j++)
        for (let i = 0; i < 3; i++) paint(x + i, y + j, 0);
  expect(screenedSoundCells(o, box)).toBeUndefined();
  const f = scene();
  for (const [x, y, w] of [
    [16, 16, 128],
    [112, 128, 40],
  ])
    for (let v = 0; v < 96; v += 8)
      for (let u = 0; u < w; u += 8) {
        const dx = 1 + ((u / 8 + v / 8 + (u * v) / 64) % 4),
          dy = 1 + ((v / 8 + Math.floor((u * v) / 56)) % 4);
        for (let k = 0; k < 64; k++) {
          const i = k % 8,
            j = Math.floor(k / 8);
          f.paint(
            x + u + i,
            y + v + j,
            i >= dx && i < dx + 3 && j >= dy && j < dy + 3 ? 0 : 255,
          );
        }
      }
  expect(screenedSoundCells(f.options, f.box)).toBeUndefined();
});

it("separates real native marks from a one-pixel sampling artifact", () => {
  const { options: o, box } = scene();
  const mark = new Uint8Array(box.w * box.h),
    at = (x: number, y: number) => y * box.w + x;
  const check = () => isolatedScreenedSound(o, box, mark);
  mark[at(120, 221)] = 1;
  expect(check()).toBeUndefined();
  mark.fill(1, at(48, 232), at(62, 232));
  expect(check()).toBeUndefined();
  mark.fill(1, at(48, 233), at(62, 233));
  expect(check()?.paste.data[at(120, 221)]).toBe(1);
  mark.fill(1, at(118, 221), at(125, 221));
  expect(check()).toBeUndefined();
  o.bitmap.fill(255);
  expect(check()).toBeUndefined();
});

it("never recovers over an existing selection, locked source, partial coverage or other model", () => {
  const { options: o, block, page, peer } = scene(),
    s = o.typographySegmentation;
  const empty = buildPatternPageMask({ ...o, hasProtectedMask: true });
  type Options = Parameters<typeof buildPatternPageMask>[0];
  const fail = () => {
    throw new Error("unexpected retry");
  };
  const noRetry = (diff: Partial<Options> = {}) =>
    expect(
      recoverScreenedSound<Options>({ ...o, ...diff }, empty, fail),
    ).toBeUndefined();
  noRetry({ blockIds: [block.id, peer.id] });
  noRetry({ mode: "codex-region" });
  noRetry({ conditionOnTypography: false });
  noRetry({ measureIdeogramOutline: false });
  noRetry({ hasProtectedMask: true });
  noRetry({ typographySegmentation: undefined });
  noRetry({ typographySegmentation: { ...s, imageWidth: o.width + 1 } });
  noRetry({ typographySegmentation: { ...s, imageHeight: o.height - 1 } });
  noRetry({ page: { ...page, inpaintedImagePath: "old.png" } });
  noRetry({ page: { ...page, inpaintMaskPath: "mask.png" } });
  noRetry({
    sourceEraseConstraintsByBlock: { [block.id]: empty.inpaintWindowMasks[0] },
  });
  noRetry({ sharedInpaintGroupIdsByBlock: { [block.id]: ["shared"] } });
  noRetry({ bubbleLayoutConstraintBlockIds: [block.id] });
  noRetry({ excludedBlockIds: [peer.id] });
  noRetry({
    typographySegmentation: {
      ...s,
      detections: [
        ...s.detections,
        makeFilledDetection("text", 0, [360, 322, 382, 425]),
      ],
    },
  });
  noRetry({
    typographySegmentation: {
      ...s,
      detections: [
        makeFilledDetection("onomatopoeia", 1, [345, 404, 368, 441]),
      ],
    },
  });
  noRetry({
    typographySegmentation: {
      ...s,
      detections: [
        makeFilledDetection("onomatopoeia", 1, [453, 434, 600, 505]),
      ],
    },
  });
  noRetry({
    typographySegmentation: {
      ...s,
      detections: [{ ...s.detections[0], mask: undefined }],
    },
  });
  empty.inpaintCompositeMasks[0].data[0] = 1;
  noRetry();
  empty.inpaintCompositeMasks[0].data[0] = 0;
  empty.inpaintWindowMasks[0].data[0] = 1;
  noRetry();
  empty.inpaintWindowMasks[0].data[0] = 0;
  empty.inpaintSpeechBubbleWindows[0] = true;
  noRetry();
  empty.inpaintSpeechBubbleWindows[0] = false;
  empty.validationBlockIds.push("more");
  noRetry();
  empty.validationBlockIds.pop();
  empty.inpaintWindows.length = 0;
  noRetry();
});

it("does not guess which ink belongs to a second, transformed or missing neighbor", () => {
  const { options: o, page, block, peer } = scene();
  const initial = buildPatternPageMask({ ...o, hasProtectedMask: true });
  type B = typeof block;
  const skip = (...blocks: B[]) =>
    expect(
      recoverScreenedSound({ ...o, page: { ...page, blocks } }, initial, () => {
        throw new Error("ambiguous");
      }),
    ).toBeUndefined();
  skip();
  skip(block);
  skip(block, peer, { ...peer, id: "third" });
  skip({ ...block, textRole: "ordinary" }, peer);
  skip({ ...block, rotationDeg: 18 }, peer);
  skip({ ...block, renderBbox: { ...block.bbox, x: 113 } }, peer);
  skip(block, { ...peer, inpaintExcluded: true });
  skip(block, { ...peer, textRole: "ordinary" });
  skip(block, { ...peer, sourceText: " " });
  skip(block, { ...peer, bbox: { ...peer.bbox, w: 45 } });
  initial.inpaintWindowMasks[0].bounds.x = 102;
  skip(block, peer);
});

it("only extends a successful unconflated replanning result, leaving blocked candidates alone", () => {
  const { options: o } = scene();
  const empty = buildPatternPageMask({ ...o, hasProtectedMask: true });
  const active = buildPatternPageMask(o);
  const refuse = (next: typeof active) =>
    expect(recoverScreenedSound(o, empty, () => next)).toBeUndefined();
  refuse(empty);
  refuse({ ...active, inpaintCompositeMasks: empty.inpaintCompositeMasks });
  refuse({ ...active, inpaintWindows: [] });
  refuse({ ...active, validationBlockIds: [] });
  refuse({ ...active, inpaintSpeechBubbleWindows: [true] });
  refuse({ ...active, inpaintWindowConstraints: empty.inpaintWindowMasks });
});

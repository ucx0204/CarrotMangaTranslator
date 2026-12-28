import { afterEach, expect, it, vi } from "vitest";
import { at, box, fixture, height, width } from "./ideogramTitleRow.fixture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import { screenLuma } from "../src/main/inpainting/ideogramScreen";
import * as initial from "../src/main/inpainting/patternFluxCompositePlan";
import { selectedInkPlan } from "../src/main/inpainting/qwenSelectedPlan";

const frame = { x: 17, y: 31, w: 646, h: 155 };
const idx = (x: number, y: number) => frame.w * y + x;
const pos = (x: number, y: number) => at(frame.x + x, frame.y + y);
const dark = [48, 51, 76, 255],
  red = [10, 12, 231, 255],
  gold = [17, 105, 137, 255];
const pale = [30, 115, 192, 255],
  mixed = [24, 85, 183, 255];
afterEach(() => {
  vi.restoreAllMocks();
});
function scene() {
  const s = fixture();
  const { a, b, page, options, review, seg } = s;
  a.bbox = box(frame.x, frame.y, frame.w, frame.h);
  a.sourceText = "山の向こうに";
  review.manualRegions[0].bbox = { ...a.bbox };
  page.blocks = [a, b];
  seg.detections = [];
  const print = (x: number, y: number, w: number, h: number, c: number[]) =>
    s.fill(frame.x + x, frame.y + y, w, h, c);
  print(0, 0, frame.w, frame.h, dark);
  for (let i = 0; i < 6; i++) {
    const x = 12 + i * 96;
    print(x, 12, 32, 121, red);
    print(x - 4, 110, 72, 5, gold);
  }
  for (let i = 0; i < 2; i++) print(590 + i * 22, 30, 9, 68, [5, 5, 5, 255]);
  print(27, 110, 5, 5, pale);
  print(18, 110, 8, 1, mixed);
  print(50, 115, 6, 6, red);
  const mask = {
    bounds: frame,
    data: Uint8Array.from({ length: frame.w * frame.h }, (_, i) =>
      Number(
        s.bitmap[4 * pos(i % frame.w, Math.floor(i / frame.w)) + 2] === 231,
      ),
    ),
    masthead: true,
  };
  vi.spyOn(initial, "resolvePatternFluxCompositePlan").mockImplementation(() =>
    selectedInkPlan(mask),
  );
  const run = () => buildPatternPageMask(options);
  const edit = {
    page,
    options: {
      ...options,
      inpaintingEngine: { model: "ideogram-4.6-q4" as const },
    },
    working: { bitmap: s.bitmap, width, height, assetPath: page.imagePath },
    runner: { illustratedTitleOptions },
  };
  return { ...s, edit, run, print };
}
it("preserves a narrow gilded bridge through red strokes, clearing the severed terminal", () => {
  const s = scene();
  const c = s.run();
  expect(c.pageMask[pos(29, 112)]).toBe(0);
  expect(c.pageMask[pos(19, 111)]).toBe(0);
  expect(c.inpaintCompositeMasks[0].data[idx(51, 118)]).toBe(1);
  expect(c.pageMask[pos(12, 109)]).toBe(1);
  expect(c.pageMask[pos(84, 149)]).toBe(0);
});
it("retains the original luminance only at a measured mixed edge and never writes outside ownership", async () => {
  const s = scene(),
    c = s.run();
  const target = Buffer.from(s.bitmap);
  const rows = [18, 19, 20, 21, 22].map((x) => pos(x, 110));
  const shifted = Buffer.from([1, 2, 3, 255]);
  rows.slice(0, 4).forEach((k) => target.set(shifted, 4 * k));
  c.pageMask[rows[1]] = 0;
  c.inpaintCompositeMasks[0].data[idx(20, 110)] = 0;
  const guard = c.inpaintWindowConstraints[0];
  if (!guard) throw new Error("missing hard mask");
  guard.data[idx(21, 110)] = 0;
  const before = Buffer.from(target),
    hard = c.pageMask.slice();
  await pasteMeasuredPaper(c, target, width, s.edit);
  const p = 4 * rows[0];
  expect(screenLuma(target, p)).toBe(screenLuma(s.bitmap, p));
  expect(target[p + 2] - target[p + 1]).toBeLessThan(45);
  expect(target[p + 3]).toBe(255);
  for (const k of rows.slice(1))
    expect(target.readUInt32LE(4 * k)).toBe(before.readUInt32LE(4 * k));
  expect(Buffer.from(c.pageMask).equals(hard)).toBe(true);
});
it("restores the preceding bitmap when a previous edit overlaps this row", async () => {
  const s = scene();
  Object.assign(s.page, {
    inpaintedImagePath: "prior",
    inpaintMaskPath: "mask",
    maskProvenance: "actual-mask",
  });
  const c = s.run(),
    target = Buffer.from(s.bitmap);
  target.set(dark, 4 * pos(15, 50));
  const mask = new Uint8Array(width * height);
  mask[pos(17, 45)] = 1;
  const edit = {
    ...s.edit,
    working: { ...s.edit.working, assetPath: "prior" },
    loadMaskArtifact: async () => mask,
  };
  await pasteMeasuredPaper(c, target, width, edit);
  expect(target.equals(s.bitmap)).toBe(true);
  expect(c.pageMask.some(Boolean)).toBe(false);
});
it("keeps dim trim and an unrelated patch when no nearby reference matches the brightness", () => {
  const s = scene();
  s.print(8, 110, 19, 5, [8, 74, 102, 255]);
  s.print(18, 110, 8, 1, mixed);
  s.print(19, 111, 2, 1, [25, 83, 107, 255]);
  s.print(10, 114, 2, 1, dark);
  s.print(28, 18, 2, 3, dark);
  s.print(56, 36, 5, 5, red);
  const c = s.run();
  expect(c.foil?.edges.map(([k]) => k)).toEqual([pos(24, 110), pos(25, 110)]);
  expect(c.pageMask[pos(18, 110)]).toBe(0);
  expect(c.pageMask[pos(19, 111)]).toBe(0);
});
it("skips chroma reconstruction when the hard mask disappears", async () => {
  const s = scene(),
    c = s.run();
  const target = Buffer.from(s.bitmap);
  const p = 4 * pos(18, 110);
  target.set(dark, p);
  c.inpaintWindowConstraints[0] = null;
  await pasteMeasuredPaper(c, target, width, s.edit);
  expect(Array.from(target.subarray(p, p + 4))).toEqual(dark);
});
it.each([
  "missing crossing",
  "no terminal",
  "no caption",
  "unreviewed",
  "unrelated hue",
  "no gold",
])("keeps existing masthead ownership with %s", (reason) => {
  const s = scene();
  if (reason === "missing crossing") s.print(27, 110, 5, 5, gold);
  if (reason === "no terminal") s.print(50, 115, 6, 6, dark);
  if (reason === "no caption") s.print(585, 20, 55, 85, dark);
  if (reason === "unreviewed") s.review.manualRegions.length = 0;
  if (reason === "unrelated hue")
    for (let i = 0; i < 6; i++)
      s.print(8 + 96 * i, 110, 72, 5, [120, 103, 17, 255]);
  if (reason === "no gold")
    for (let i = 0; i < 6; i++) s.print(8 + 96 * i, 110, 72, 5, dark);
  expect(s.run().foil).toBeUndefined();
});

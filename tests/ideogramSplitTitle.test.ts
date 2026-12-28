import { afterEach, expect, it, vi } from "vitest";
import { fixture, box, width, height, at } from "./ideogramTitleRow.fixture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import * as initial from "../src/main/inpainting/patternFluxCompositePlan";
import { selectedInkPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";
import { measureDisplayLayer } from "../src/main/inpainting/ideogramDisplayInk";
import { measureSplitTitle } from "../src/main/inpainting/ideogramSplitTitle";
import { trimWindowMask } from "../src/main/inpainting/koharuTypographyMask";

const frame = { x: 17, y: 31, w: 646, h: 93 };
const cyan = [216, 144, 23, 255],
  purple = [104, 19, 204, 255];
const dark = [42, 46, 104, 255],
  white = [192, 196, 200, 255];
const index = (x: number, y: number) => y * frame.w + x;
const pageAt = (x: number, y: number) => at(x + frame.x, y + frame.y);
afterEach(() => {
  vi.restoreAllMocks();
});

function trial() {
  const s = fixture();
  const { a, b, page, review, options, bitmap, seg } = s;
  a.bbox = box(frame.x, frame.y, frame.w, frame.h);
  review.manualRegions[0].bbox = { ...a.bbox };
  a.sourceText = "春の駅、帰り道";
  page.blocks = [a, b];
  seg.detections = [];
  const face = new Uint8Array(frame.w * frame.h);
  const code = (x: number, y: number) =>
    (x - 12) % 78 < 24 && x >= 12 && x < 12 + 8 * 78 && y >= 12 && y < 82;
  for (let k = 0; k < face.length; k++)
    face[k] = Number(code(k % frame.w, Math.floor(k / frame.w)));
  const d = distanceToMask(face, frame.w, frame.h);
  const data = d.map((v) => Number(v <= 7));
  const mask = { bounds: frame, data: Uint8Array.from(data) };
  const paint = (x: number, y: number, c: number[]) =>
    bitmap.set(c, 4 * pageAt(x, y));
  for (let k = 0; k < face.length; k++) {
    const x = k % frame.w,
      y = Math.floor(k / frame.w);
    paint(x, y, face[k] ? (x < 312 ? cyan : purple) : d[k] < 5 ? white : dark);
  }
  const clip = (x: number) => {
    for (let j = 35; j < 47; j++)
      mask.data.fill(0, index(x, j), index(x + 12, j));
  };
  clip(31);
  clip(421);
  vi.spyOn(initial, "resolvePatternFluxCompositePlan").mockImplementation(() =>
    selectedInkPlan(mask),
  );
  const run = () => buildPatternPageMask(options);
  return { ...s, mask, paint, run, face, d };
}
it("recovers the missed ends of two distinct spot colours on one outlined row", () => {
  const s = trial();
  const before = Buffer.from(s.bitmap),
    stencil = s.mask.data.slice();
  const result = s.run();
  expect(s.mask.data[index(34, 40)]).toBe(0);
  expect(result.pageMask[pageAt(34, 40)]).toBe(1);
  expect(result.pageMask[pageAt(423, 40)]).toBe(1);
  expect(result.inpaintCompositeMasks[0].data[index(34, 40)]).toBe(1);
  expect(result.inpaintCompositeFeatherPx).toEqual([4]);
  expect(result.pageMask[pageAt(60, 50)]).toBe(0);
  expect(result.pageMask[pageAt(-1, 30)]).toBe(0);
  expect(s.bitmap.equals(before)).toBe(true);
  expect(Buffer.from(s.mask.data).equals(stencil)).toBe(true);
});
it("retains an adjacent unselected caption, including its protection margin", () => {
  const s = trial();
  s.b.bbox = box(17 + 34, 31 + 32, 30, 18);
  const result = s.run();
  expect(result.pageMask[pageAt(34, 40)]).toBe(0);
  expect(result.pageMask[pageAt(33, 40)]).toBe(0);
  expect(result.pageMask[pageAt(423, 40)]).toBe(1);
});
it.each([
  "transparency",
  "same colour",
  "no glow",
  "detached paint",
  "manual edit",
  "previous image",
  "other block",
  "source mismatch",
  "translated shape",
  "page size",
])("does not recover ink for %s", (reason) => {
  const s = trial();
  if (reason === "transparency") s.bitmap[4 * pageAt(60, 1) + 3] = 0;
  if (reason === "same colour")
    s.face.forEach((v, i) => {
      if (v) s.paint(i % frame.w, Math.floor(i / frame.w), cyan);
    });
  if (reason === "no glow")
    s.face.forEach((v, i) => {
      if (!v) s.paint(i % frame.w, Math.floor(i / frame.w), dark);
    });
  if (reason === "detached paint")
    s.fill(frame.x + 62, frame.y + 40, 8, 8, cyan);
  if (reason === "manual edit") s.a.rotationDeg = 10;
  if (reason === "previous image") s.page.inpaintedImagePath = "previous";
  if (reason === "other block") s.review.resolvedRegions[0].blockId = "other";
  if (reason === "source mismatch") s.review.manualRegions[0].bbox.x++;
  if (reason === "translated shape") s.a.renderBbox = { ...s.a.bbox };
  if (reason === "page size") {
    s.page.width = width - 1;
    s.page.height = height - 1;
  }
  expect(s.run().pageMask[pageAt(34, 40)]).toBe(0);
});
it("accepts small shade variations and enclosed counters with the opposite order of prominence", () => {
  const s = trial();
  s.fill(frame.x + 324, frame.y + 12, 24, 70, [122, 33, 202, 255]);
  s.fill(frame.x + 402, frame.y + 12, 24, 70, [122, 33, 202, 255]);
  s.fill(frame.x + 20, frame.y + 55, 4, 8, white);
  s.fill(frame.x + 38, frame.y + 30, 3, 5, cyan);
  s.fill(frame.x + 54, frame.y + 30, 3, 5, white);
  const result = s.run();
  expect(result.pageMask[pageAt(34, 40)]).toBe(1);
  expect(result.pageMask[pageAt(423, 40)]).toBe(1);
});
it.each(["clipped", "interleaved", "narrow", "overexpansion"])(
  "rejects a %s colour pair",
  (reason) => {
    const s = trial();
    if (reason === "clipped") s.fill(frame.x, frame.y + 51, 13, 5, cyan);
    if (reason === "interleaved")
      s.fill(frame.x + 90, frame.y + 12, 24, 70, purple);
    if (reason === "narrow")
      for (const x of [90, 168])
        s.fill(frame.x + x, frame.y + 12, 24, 70, dark);
    if (reason === "overexpansion")
      s.d.forEach((v, i) => {
        if (v > 7)
          s.paint(i % frame.w, Math.floor(i / frame.w), [65, 65, 65, 255]);
      });
    expect(s.run().pageMask[pageAt(34, 40)]).toBe(0);
  },
);
it("does not extend the stencil beyond its own occupied bounds", () => {
  const s = trial();
  for (let y = 0; y < frame.h; y++)
    s.mask.data.fill(0, index(0, y), index(12, y));
  const result = s.run();
  expect(result.pageMask[pageAt(34, 40)]).toBe(1);
  expect(result.pageMask[pageAt(11, 40)]).toBe(0);
});
it("requires a usable stencil around both measured colours and an actual gap", () => {
  const s = trial();
  const input = {
    page: s.page,
    block: s.a,
    bitmap: s.bitmap,
    width,
    height,
    sourceRect: frame,
    fallbackConstraint: null,
    regionMask: { ...s.mask },
  };
  const plan = selectedInkPlan(s.mask);
  const layer = measureDisplayLayer(input, plan);
  if (!layer) throw new Error("missing measured print");
  // The model crop can include more paper than the reviewed title. Its
  // distance field must use the model stride even when the origin differs.
  const bounds = { ...frame, x: frame.x - 1, w: frame.w + 2 };
  const data = new Uint8Array(bounds.w * bounds.h);
  for (let y = 0; y < frame.h; y++)
    data.set(
      s.mask.data.subarray(index(0, y), index(0, y + 1)),
      y * bounds.w + 1,
    );
  const padded = selectedInkPlan({ bounds, data });
  const outer = measureDisplayLayer(input, padded);
  if (!outer) throw new Error("missing padded print");
  const a = measureSplitTitle(input, plan, layer, trimWindowMask);
  const b = measureSplitTitle(input, padded, outer, trimWindowMask);
  if (!a || !b) throw new Error("missing title ink");
  expect(trimWindowMask(b.modelMask)).toEqual(trimWindowMask(a.modelMask));
  expect(trimWindowMask(b.compositeMask)).toEqual(
    trimWindowMask(a.compositeMask),
  );
  const shifted = selectedInkPlan({
    ...s.mask,
    bounds: { ...frame, x: frame.x + 1 },
  });
  expect(
    measureSplitTitle(input, shifted, layer, trimWindowMask),
  ).toBeUndefined();
  const empty = selectedInkPlan({
    ...s.mask,
    data: new Uint8Array(s.face.length),
  });
  expect(
    measureSplitTitle(input, empty, layer, trimWindowMask),
  ).toBeUndefined();
  expect(
    measureSplitTitle(
      input,
      plan,
      { ...layer, selected: s.face },
      trimWindowMask,
    ),
  ).toBeUndefined();
});

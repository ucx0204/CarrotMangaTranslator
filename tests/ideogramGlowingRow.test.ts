import { expect, it } from "vitest";
import { spread } from "./ideogramStock.fixture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";

it("keeps clipped tips of a neighbouring caption on both sides of a bright row", () => {
  const request = spread("", { inset: 14, rim: 13 });
  const dot = (x: number, y: number) =>
    request.bitmap.set([42, 41, 43], 4 * (x + y * request.width));
  for (const y of [260, 261, 438, 439]) {
    for (let x = 198; x < 203; x++) dot(x, y);
    for (let x = 220; x < 224; x++) dot(x, y);
  }
  // A hole in the tip is paper. A second fragment meets the outside of the
  // measured glow but does not cross the edge of the selection.
  request.bitmap.set([249, 252, 247], 4 * (200 + 261 * request.width));
  for (const y of [302, 303]) for (let x = 273; x < 278; x++) dot(x, y);
  const ctx = buildPatternPageMask(request);
  expect(ctx.inpaintWindowMasks[0].ideogramPrint).toBe("glow");
  const owner = ctx.inpaintCompositeMasks[0];
  for (const y of [260, 261, 438, 439]) {
    expect(readWindowMaskPixel(owner, 198, y)).toBe(0);
    expect(readWindowMaskPixel(owner, 215, y)).toBe(1);
    expect(readWindowMaskPixel(owner, 220, y)).toBe(1);
  }
  expect(readWindowMaskPixel(owner, 198, 288)).toBe(1);
});

it("rejects a group that covers only the middle of the selected row", () => {
  const request = spread("", { start: 90, end: 475 });
  expect(
    buildPatternPageMask(request).inpaintWindowMasks[0].ideogramPrint,
  ).toBeUndefined();
});

it("leaves a single continuous two-tone shape on the ordinary path", () => {
  const request = spread("", { linked: true });
  expect(
    buildPatternPageMask(request).inpaintWindowMasks[0].ideogramPrint,
  ).toBeUndefined();
});

it("uses the identified ink for framing and preserves a narrow illustration crossing the halo", () => {
  const request = spread();
  const before = Buffer.from(request.bitmap);
  const ctx = buildPatternPageMask(request);
  const [model] = ctx.inpaintWindowMasks,
    [owner] = ctx.inpaintCompositeMasks;
  expect(model.ideogramPrint).toBe("glow");
  expect(ctx.inpaintWindowConstraints[0]).toBe(owner);
  expect(ctx.validationWindowMasks[0]).toBe(owner);
  expect(ctx.inpaintCompositeFeatherPx).toEqual([0]);
  expect(ctx.usesKoharuTypographyComposite).toBe(true);
  expect(readWindowMaskPixel(model, 200, 319)).toBe(1);
  expect(readWindowMaskPixel(model, 180, 319)).toBe(0);
  expect(readWindowMaskPixel(owner, 180, 319)).toBe(1);
  expect(readWindowMaskPixel(owner, 170, 319)).toBe(1);
  expect(readWindowMaskPixel(owner, 260, 319)).toBe(0);
  expect(readWindowMaskPixel(owner, 380, 340)).toBe(1);
  expect(readWindowMaskPixel(owner, 159, 319)).toBe(0);
  expect(request.bitmap.equals(before)).toBe(true);
});

it.each(["one tone", "other channel", "paper", "partial", "missing"])(
  "does not extend an uncertain or unrelated title for %s",
  (kind) => {
    const ctx = buildPatternPageMask(spread(kind));
    expect(ctx.inpaintWindowMasks[0].ideogramPrint).toBeUndefined();
  },
);

it("preserves supplied erasure constraints and shared windows even for two matching inks", () => {
  const request = spread();
  const block = request.page.blocks[0];
  const bounds = block.bbox;
  const data = new Uint8Array(bounds.w * bounds.h).fill(1);
  data.fill(0, 0, bounds.w * 30);
  for (const extra of [
    { sharedInpaintGroupIdsByBlock: { [block.id]: ["group"] } },
    { sourceEraseConstraintsByBlock: { [block.id]: { bounds, data } } },
  ]) {
    const ctx = buildPatternPageMask({ ...request, ...extra });
    expect(ctx.inpaintWindowMasks[0].ideogramPrint).toBeUndefined();
  }
});

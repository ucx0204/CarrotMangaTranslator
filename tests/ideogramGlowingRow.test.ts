import { expect, it } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";

const box = { x: 160, y: 260, w: 600, h: 180 };
const shape = { inset: 26, rim: 11, start: 20, end: 590, linked: false };
function letterBand(options?: Partial<typeof shape>) {
  const { inset, rim, start, end, linked } = { ...shape, ...options };
  const { w, h } = box;
  const face = new Uint8Array(w * h);
  const detections = [];
  for (let x = start; x < end; x += 120) {
    const left = box.x + x,
      top = box.y + 29;
    for (let y = inset; y < h - inset; y++)
      face.fill(1, y * w + x, y * w + x + 72);
    detections.push(
      makeFilledDetection("onomatopoeia", 1, [
        left + 4,
        top,
        left + 68,
        box.y + h - 29,
      ]),
    );
  }
  if (linked) face.fill(1, 129 * w + start, 129 * w + end);
  return { face, detections, rim, d: distanceToMask(face, w, h) };
}

function spread(variant = "", options?: Partial<typeof shape>) {
  const width = 1000,
    height = 1000;
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.textRole = "sound";
  block.bbox = { ...box };
  const bitmap = Buffer.alloc(
    4 * width * height,
    Buffer.from([103, 96, 98, 255]),
  );
  const { w } = box;
  const { face, detections, rim, d } = letterBand(options);
  const dark = [90, 24, 205],
    light = variant === "other channel" ? [246, 105, 101] : [170, 105, 246];
  for (let i = 0; i < face.length; i++) {
    const x = i % w,
      y = Math.floor(i / w);
    const ink = x < w / 2 || variant === "one tone" ? dark : light;
    const white = d[i] <= rim || variant === "paper";
    const colour = face[i] ? ink : white ? [249, 252, 247] : [201, 191, 194];
    // One line reaches the exposed edge, a second stays under the glow.
    const cord = x > 96 && x < 105 && y < 102;
    const spot = x > 216 && x < 225 && y > 72 && y < 86;
    bitmap.set(
      cord || spot ? [44, 42, 41] : colour,
      4 * ((box.y + y) * width + box.x + x),
    );
  }
  if (variant === "partial") detections.splice(1);
  if (variant === "missing") detections.length = 0;
  return {
    page,
    width,
    height,
    bitmap,
    mode: "flux-region" as const,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections,
    },
  };
}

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

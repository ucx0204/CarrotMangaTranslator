import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";
import { measureDisplayLayer } from "../src/main/inpainting/ideogramDisplayInk";
import { measureSelectedTitle } from "../src/main/inpainting/ideogramSelectedTitle";
import { selectedInkPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { describe, expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import { bboxToPixelRect } from "../src/main/inpainting/maskGeometry";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { bboxToPixels, pixelsToBbox } from "../src/shared/geometry";

type Color = [number, number, number];
const box = { x: 132, y: 153, w: 606, h: 144 };
const width = 1200,
  height = 1200;
const at = (x: number, y: number) => (y + box.y) * width + x + box.x;
function source(mirror = false) {
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.textRole = "sound";
  block.sourceText = "風雲";
  block.bbox = pixelsToBbox(
    { ...box, w: box.w + 0.25, h: box.h + 0.25 },
    width,
    height,
  );
  const dark: Color = [29, 25, 26],
    spot: Color = mirror ? [17, 236, 165] : [29, 206, 232],
    paper: Color = [242, 238, 233];
  const bitmap = Buffer.alloc(width * height * 4, Buffer.from([...dark, 255]));
  function rect(x: number, y: number, w: number, h: number, rgb: Color) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++)
        bitmap.set(rgb, 4 * at(mirror ? box.w - 1 - i : i, j));
  }
  rect(16, 14, 244, 116, spot);
  for (let x = 32; x < 200; x += 60) {
    rect(x, 27, 41, 84, dark);
    rect(x + 11, 110, 21, 35, dark);
    rect(x + 9, 38, 19, 56, spot);
  }
  for (const x of [309, 385, 462, 585]) {
    rect(x - 10, 18, 35, 108, [40, 72, 120]);
    rect(x, 28, 15, 88, paper);
  }
  rect(294, -6, 45, 18, paper);
  rect(364, 136, 152, 24, paper);
  return {
    rect,
    dark,
    spot,
    request: {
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
        detections: [],
      },
    },
  };
}
describe("selected illuminated print", () => {
  it.each([false, true])(
    "leaves a short outer caption and a clipped banner untouched when mirrored %s",
    (mirror) => {
      const { request, rect } = source(mirror);
      rect(4, 49, 6, 9, [238, 236, 239]);
      rect(0, 143, 607, 2, [126, 118, 120]);
      const result = buildPatternPageMask(request);
      expect(result.inpaintCompositeFeatherPx).toEqual([0]);
      const mask = result.inpaintCompositeMasks[0];
      const hit = (x: number, y: number) =>
        readWindowMaskPixel(
          mask,
          box.x + (mirror ? box.w - 1 - x : x),
          box.y + y,
        );
      expect(hit(5, 53)).toBe(0);
      expect(hit(19, 53)).toBe(1);
      expect(hit(590, 100)).toBe(1);
      expect(hit(590, 141)).toBe(0);
    },
  );

  it("uses the independent row only when it clears the neighbouring detection", () => {
    const { request, rect } = source();
    request.page.blocks[0].bbox = pixelsToBbox(
      { ...box, h: 160 },
      width,
      height,
    );
    rect(0, 145, box.w, 15, [126, 126, 126]);
    const detection = (top: number) => {
      const text = makeFilledDetection("text", 0, [
        168,
        box.y + top,
        325,
        box.y + 180,
      ]);
      // There is a nearby text box, but no positive segmentation for the
      // selected row. Its box still counts when checking the final gap.
      text.mask?.logits.fill(-10);
      return {
        ...request,
        typographySegmentation: {
          ...request.typographySegmentation,
          detections: [text],
        },
      };
    };
    const clear = buildPatternPageMask(detection(159.75));
    expect(clear.inpaintCompositeFeatherPx).toEqual([0]);
    expect(clear.pageMask[at(34, 50)]).toBe(1);
    expect(clear.pageMask[at(34, 159)]).toBe(0);
    const close = detection(138);
    const normal = buildPatternPageMask({
      ...close,
      measureIdeogramOutline: false,
    });
    const guarded = buildPatternPageMask(close);
    expect(Buffer.from(guarded.pageMask).equals(normal.pageMask)).toBe(true);
  });

  it.each([false, true])(
    "bounds both panel counters and separate white lettering when mirrored %s",
    (mirror) => {
      const { request: o } = source(mirror);
      const before = Buffer.from(o.bitmap);
      const c = buildPatternPageMask(o),
        m = c.inpaintWindowMasks[0];

      const hit = (x: number, y: number) =>
        readWindowMaskPixel(m, box.x + (mirror ? box.w - 1 - x : x), box.y + y);
      expect(m.ideogramPrint).toBeUndefined();
      expect(c.inpaintCompositeFeatherPx).toEqual([0]);
      expect(c.inpaintCompositeMasks[0]).toBe(m);
      expect(c.inpaintWindowConstraints[0]).toBe(m);
      expect(c.validationWindowMasks[0]).toBe(m);
      expect(hit(35, 58)).toBe(1);
      expect(hit(52, 125)).toBe(1);
      expect(hit(52, 134)).toBe(1);
      expect(hit(52, 58)).toBe(1);
      expect(hit(314, 60)).toBe(1);
      expect(hit(300, 68)).toBe(1);
      expect(hit(605, 60)).toBe(1);
      expect(hit(606, 60)).toBe(0);
      expect(hit(315, 6)).toBe(0);
      expect(hit(450, 140)).toBe(0);
      expect(hit(2, 45)).toBe(0);
      expect(
        c.pageMask.some(
          (v, i) =>
            v > 0 &&
            (i % width < box.x ||
              i % width >= box.x + box.w ||
              i < width * box.y ||
              i >= width * (box.y + box.h)),
        ),
      ).toBe(false);
      expect(o.bitmap.equals(before)).toBe(true);
    },
  );
});
function measured(
  { request: o }: Pick<ReturnType<typeof source>, "request">,
  keyline = false,
) {
  const block = o.page.blocks[0],
    r = bboxToPixelRect(block.bbox, o.page);
  const opts = {
    ...o,
    sourceRect: r,
    regionMask: { bounds: r, data: new Uint8Array(r.w * r.h).fill(1) },
    fallbackConstraint: null,
    segmentation: o.typographySegmentation,
    block,
  };
  const plan = selectedInkPlan(opts.regionMask);
  const layer = measureDisplayLayer(opts, plan);
  return (
    layer &&
    measureSelectedTitle(
      opts,
      plan,
      layer,
      bboxToPixelRect(block.bbox, o.page, "center"),
      keyline,
    )
  );
}
it.each([
  "blank",
  "alpha",
  "flat panel",
  "thin strip",
  "other palette",
  "no glow",
  "touching border",
  "no reading",
  "wrong dimensions",
])("leaves ambiguous evidence alone for %s", (kind) => {
  const fixture = source(),
    { dark, spot, rect, request: o } = fixture;
  if (kind === "blank") rect(0, 0, 607, 145, dark);
  if (kind === "alpha") o.bitmap[at(45, 60) * 4 + 3] = 254;
  if (kind === "flat panel") rect(16, 14, 244, 116, spot);
  if (kind === "thin strip") rect(16, 65, 244, 66, dark);
  if (kind === "other palette") rect(210, 14, 85, 116, [252, 36, 53]);
  if (kind === "no glow")
    for (const x of [309, 385, 462, 585]) {
      rect(x - 10, 18, 35, 108, dark);
      rect(x, 28, 15, 88, [240, 237, 240]);
    }
  if (kind === "touching border")
    for (const x of [309, 385, 462, 585]) rect(x, 0, 3, 35, [238, 239, 241]);
  if (kind === "no reading") o.page.blocks[0].sourceText = " ";
  if (kind === "wrong dimensions") o.page.width++;
  expect(measured(fixture)).toBeUndefined();
});
it("preserves a narrow white decoration beside a luminous stroke", () => {
  const { request, rect } = source();
  rect(334, 61, 3, 7, [245, 245, 245]);
  const mask = buildPatternPageMask(request).inpaintCompositeMasks[0];
  expect(readWindowMaskPixel(mask, box.x + 315, box.y + 64)).toBe(1);
  expect(readWindowMaskPixel(mask, box.x + 335, box.y + 64)).toBe(0);
});
it("requires continuous side panels, sufficient contrast and a clear outside edge", () => {
  const split = source();
  for (let x = 45; x < 260; x += 35) split.rect(x, 14, 3, 116, split.dark);
  expect(measured(split)).toBeUndefined();
  const neutral = source();
  const { bitmap } = neutral.request;
  for (let y = 0; y < box.h; y++)
    for (let x = 0; x < box.w; x++) {
      const p = 4 * at(x, y);
      if (bitmap[p] === 29 && bitmap[p + 1] === 25)
        bitmap.set([120, 117, 122], p);
    }
  expect(measured(neutral)).toBeUndefined();
  const irregular = source();
  irregular.rect(224, 38, 36, 92, irregular.dark);
  expect(measured(irregular)).toBeUndefined();
  const middle = source();
  const saved = Buffer.from(middle.request.bitmap);
  middle.rect(16, 14, 244, 116, middle.dark);
  for (let y = 14; y < 130; y++)
    saved.copy(
      middle.request.bitmap,
      4 * at(96, y),
      4 * at(16, y),
      4 * at(260, y),
    );
  expect(measured(middle)).toBeUndefined();
});
it("does not replace a user mask, a shared region, or a reading overlapping the print", () => {
  const { request: o } = source(),
    id = o.page.blocks[0].id;
  const mask = { bounds: box, data: new Uint8Array(box.w * box.h).fill(1) };
  const before = mask.data.slice();
  const variants = [
    { ...o, sourceEraseConstraintsByBlock: { [id]: mask } },
    { ...o, sharedInpaintGroupIdsByBlock: { [id]: ["chosen"] } },
    {
      ...o,
      typographySegmentation: {
        ...o.typographySegmentation,
        detections: [makeFilledDetection("text", 0, [215, 218, 238, 240])],
      },
    },
  ];
  for (const request of variants) {
    const a = buildPatternPageMask(request),
      b = buildPatternPageMask({ ...request, measureIdeogramOutline: false });
    expect(a.inpaintCompositeFeatherPx).toEqual(b.inpaintCompositeFeatherPx);
    expect(Buffer.from(a.pageMask).equals(b.pageMask)).toBe(true);
    expect(a.inpaintWindowConstraints[0]?.bounds).toEqual(
      b.inpaintWindowConstraints[0]?.bounds,
    );
  }
  expect(Buffer.from(mask.data).equals(before)).toBe(true);
  expect(() =>
    buildPatternPageMask({ ...o, signal: AbortSignal.abort() }),
  ).toThrow(expect.objectContaining({ name: "AbortError" }));
});
it("keeps legacy search bounds and clips hard writes at pixel centres", () => {
  const page = { ...makePage(), width: 1125, height: 1600 };
  const ink = { x: 262, y: 1119, w: 708, h: 182 };
  const r = pixelsToBbox(ink, page.width, page.height);
  const exact = bboxToPixels(r, page.width, page.height);
  expect(bboxToPixelRect(r, page).w).toBe(
    Math.ceil(exact.x + exact.w) - Math.floor(exact.x),
  );
  expect(bboxToPixelRect(r, page, "center")).toEqual(ink);
  for (const x of [0.24, 0.5, 0.74]) {
    const p = { x: 42 + x, y: 53.125, w: 256, h: 126.5 };
    const square = { ...page, width: 1000, height: 1000 };
    expect(bboxToPixelRect(p, square)).toEqual({
      x: 42,
      y: 53,
      w: 257,
      h: 127,
    });
    expect(bboxToPixelRect(p, square, "center")).toEqual({
      x: x > 0.5 ? 43 : 42,
      y: 53,
      w: 256,
      h: 127,
    });
  }
});
function printedRow(variant = "") {
  const page = { ...makePage(), width: 800, height: 1150 };
  const box = { x: 118, y: 240, w: 366, h: 92 },
    { x, y, w, h } = box;
  const block = page.blocks[0];
  block.textRole = "sound";
  block.bbox = pixelsToBbox(box, page.width, page.height);
  page.blocks.push({
    ...block,
    id: "lower",
    bbox: pixelsToBbox({ ...box, y: 360 }, page.width, page.height),
  });
  const bitmap = Buffer.alloc(
    page.width * page.height * 4,
    Buffer.from([248, 215, 159, 255]),
  );
  const mask = new Uint8Array(w * h);
  const rectangle = (u: number, v: number, rw: number, rh: number) => {
    for (let row = v; row < v + rh; row++)
      mask.fill(1, row * w + u, row * w + u + rw);
  };
  for (const u of [16, 88, 150, 233, 301]) {
    rectangle(u, 31, 48, 12);
    rectangle(u + 14, 23, 16, 55);
    rectangle(u + 13, 64, 33, 9);
  }
  rectangle(166, 10, 20, 8);
  if (variant === "badge") rectangle(210, 16, 12, 11);
  if (variant === "bar") rectangle(0, 23, 346, 8);
  const d = distanceToMask(mask, w, h);
  for (let i = 0; i < mask.length; i++) {
    const u = i % w,
      v = Math.floor(i / w);
    const p = ((y + v) * page.width + x + u) * 4;
    if (mask[i])
      bitmap.set(
        variant === "mismatch" && u < 70 ? [74, 153, 124] : [74, 116, 162],
        p,
      );
    else if (variant !== "no rim" && d[i] <= 5) bitmap.set([252, 253, 251], p);
  }
  return {
    blockId: block.id,
    page,
    bitmap,
    width: page.width,
    height: page.height,
    mode: "flux-region" as const,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    typographySegmentation: {
      imageWidth: page.width,
      imageHeight: page.height,
      detections: [],
    },
  };
}
it("recovers aligned accents and the white keyline without crossing a dark rule", () => {
  const o = printedRow();
  for (let y = 225; y < 335; y++)
    o.bitmap.set([18, 27, 30], 4 * (y * o.width + 118 + 8));
  for (let x = 412; x < 495; x++)
    o.bitmap.set([18, 27, 30], 4 * ((240 + 90) * o.width + x));
  const c = buildPatternPageMask(o);
  expect(c.inpaintCompositeFeatherPx).toEqual([0]);
  const m = c.inpaintWindowMasks[0];
  expect(m.ideogramPrint).toBe("keyline");
  expect(c.inpaintWindowConstraints[0]).toBe(m);
  for (const u of [16, 88, 150, 233, 301])
    expect(readWindowMaskPixel(m, 118 + u + 20, 240 + 42)).toBe(1);
  expect(readWindowMaskPixel(m, 118 + 171, 240 + 14)).toBe(1);
  expect(readWindowMaskPixel(m, 118 + 10, 240 + 39)).toBe(1);
  expect(readWindowMaskPixel(m, 118 + 8, 240 + 39)).toBe(0);
  expect(c.inpaintCompositeMasks[0]).toBe(m);
  expect(c.validationWindowMasks[0]).toBe(m);
  expect(readWindowMaskPixel(m, 118 + 210, 240 + 67)).toBe(0);
  expect(readWindowMaskPixel(m, 118 + 320, 240 + 90)).toBe(0);
  expect(readWindowMaskPixel(m, 118 + 356, 240 + 91)).toBe(0);
});
it.each(["no rim", "badge", "bar", "mismatch"])(
  "keeps ambiguous edges and a neighbouring motif on the original path for %s",
  (variant) => {
    const request = printedRow(variant);
    expect(measured({ request }, true)).toBeUndefined();
    expect(
      buildPatternPageMask(request).inpaintWindowMasks[0].ideogramPrint,
    ).toBeUndefined();
  },
);
it.each([
  { ink: [148, 148, 148], accepted: false },
  { ink: [126, 140, 149], accepted: false },
  { ink: [81, 120, 196], accepted: true },
])(
  "requires a coherent row of printed anchors when the left edge is recoloured $ink",
  ({ ink, accepted }) => {
    const request = printedRow();
    for (let y = 240; y < 332; y++)
      for (let x = 118; x < 188; x++) {
        const p = 4 * (x + y * request.width);
        if (request.bitmap[p] === 74) request.bitmap.set(ink, p);
      }
    expect(Boolean(measured({ request }, true))).toBe(accepted);
  },
);
it("requires a visible rim around the entire row and a return to the artwork beyond it", () => {
  const partial = printedRow(),
    uniform = printedRow();
  for (let y = 240; y < 332; y++)
    for (let x = 118; x < 484; x++) {
      const p = 4 * (x + y * partial.width);
      if (x < 250 && partial.bitmap[p] === 252)
        partial.bitmap.set([222, 224, 227], p);
      if (uniform.bitmap[p] === 248) uniform.bitmap.set([246, 247, 244], p);
    }
  expect(measured({ request: partial }, true)).toBeUndefined();
  expect(measured({ request: uniform }, true)).toBeUndefined();
});
it("respects explicit and shared ownership when there are no detections", () => {
  const o = printedRow();
  const b = bboxToPixelRect(o.page.blocks[0].bbox, o.page);
  const mask = { bounds: b, data: new Uint8Array(b.w * b.h).fill(1) };
  mask.data[37 * b.w + 31] = 0;
  for (const req of [
    { ...o, sourceEraseConstraintsByBlock: { [o.blockId]: mask } },
    { ...o, sharedInpaintGroupIdsByBlock: { [o.blockId]: ["group"] } },
  ]) {
    const current = buildPatternPageMask(req),
      other = buildPatternPageMask({ ...req, measureIdeogramOutline: false });
    expect(current.inpaintWindowMasks[0].ideogramPrint).toBeUndefined();
    expect(Buffer.from(current.pageMask).equals(other.pageMask)).toBe(true);
    expect(current.inpaintCompositeFeatherPx).toEqual(
      other.inpaintCompositeFeatherPx,
    );
  }
  expect(mask.data[37 * b.w + 31]).toBe(0);
});

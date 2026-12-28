import { expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { prepareGroupedRegionWindows } from "../src/main/inpainting/patternSharedWindows";
import { readWindowMaskPixel as at } from "../src/main/inpainting/koharuTypographyMask";
import { completeSoundEllipsis } from "../src/main/inpainting/qwenSoundEllipsis";
import { reviewedSoundSelection } from "../src/main/inpainting/patternWindowPolicy";

const width = 400,
  height = 224;
const box = (x: number, y: number, w: number, h: number) =>
  pixelsToBbox({ x, y, w, h }, width, height);
const mask = (x: number, y: number, w: number, h: number) => ({
  bounds: { x, y, w, h },
  data: new Uint8Array(w * h).fill(1),
});
const pixel = (x: number, y: number) => y * width + x;
type Dot = [number, number, number?, number?, number?];
const signs: Dot[] = [
  [247, 126],
  [276, 131],
  [306, 137],
];
function fixture(points = signs) {
  const page = makePage(),
    b = page.blocks[0],
    first = box(34, 35, 198, 151),
    frame = box(42, 35, 290, 151);
  page.width = width;
  page.height = height;
  b.bbox = { ...frame };
  b.renderBbox = { ...frame };
  b.textRole = "sound";
  b.sourceText = "ざわ…";
  const review = (page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1" as const,
    regions: [{ id: "effect", bbox: first, detectorConfidence: 0.61 }],
    regionOverrides: [
      { regionId: "effect", bbox: frame, updatedAt: page.createdAt },
    ],
    resolvedRegions: [
      { regionId: "effect", blockId: b.id, resolvedAt: page.createdAt },
    ],
    manualRegions: [],
  });
  const c = createEmptyPatternMaskContext(width, height);
  const model = mask(66, 63, 154, 96),
    owner = mask(56, 53, 174, 116),
    validation = mask(52, 49, 182, 124);
  c.inpaintWindows.push({ x: 0, y: 0, w: width, h: height });
  c.inpaintWindowMasks.push(model);
  c.inpaintCompositeMasks.push(owner);
  c.inpaintWindowConstraints.push(owner);
  c.inpaintCompositeFeatherPx.push(0);
  c.inpaintSpeechBubbleWindows.push(false);
  c.inpaintWindowGroupIds.push(["qwen-printed-art"]);
  c.validationWindowMasks.push(validation);
  c.validationBlockIds.push(b.id);
  c.usesKoharuTypographyComposite = true;
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const paint = (x: number, y: number, v: number) =>
    bitmap.fill(v, pixel(x, y) * 4, pixel(x, y) * 4 + 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) paint(x, y, 156);
  for (const [x, y, r = 5, rim = 6, shade = 17] of points)
    for (let dy = -18; dy <= 18; dy++)
      for (let dx = -18; dx <= 18; dx++) {
        const d = Math.hypot(dx, dy);
        if (d <= r + rim) paint(x + dx, y + dy, d <= r ? shade : 255);
      }
  const seg = {
    imageWidth: width,
    imageHeight: height,
    detections: [
      makeFilledDetection("text", 1, [64, 62, 222, 160]),
      makeFilledDetection("panel", 0, [0, 0, width, height]),
    ],
  };
  const o: Parameters<typeof completeSoundEllipsis>[1] &
    Parameters<typeof prepareGroupedRegionWindows>[1] = {
    page,
    bitmap,
    width,
    height,
    blockIds: [b.id],
    measureQwenBrush: true,
    mode: "flux-region",
    conditionOnTypography: true,
    typographySegmentation: seg,
  };
  return {
    o,
    c,
    b,
    page,
    review,
    seg,
    bitmap,
    model,
    owner,
    validation,
    paint,
  };
}
type Scene = ReturnType<typeof fixture>;
it.each(["…", "...", "⋯", "・・・"])(
  "extends only a reviewed trailing %s across both inpaint models",
  (pause) => {
    const s = fixture(),
      { o, c, page, bitmap, b } = s;
    b.sourceText = "音" + pause;
    o.measureQwenBrush = pause === "…";
    o.measureIdeogramOutline = !o.measureQwenBrush;
    page.blocks.push({ ...b, id: "left", bbox: box(1, 1, 28, 15) });
    s.review.regions.push({
      ...s.review.regions[0],
      id: "other",
      bbox: box(340, 176, 10, 10),
    });
    for (let y = 70; y < 165; y++) s.paint(291, y, 18);
    const before = Buffer.from(bitmap),
      initial = structuredClone(c.inpaintWindows);
    prepareGroupedRegionWindows(c, o);
    expect(c.inpaintWindows).toEqual(initial);
    expect(c.inpaintWindowConstraints[0]).toBe(c.inpaintCompositeMasks[0]);
    expect(reviewedSoundSelection(o, c, page)).toBe(b);
    expect(bitmap.equals(before)).toBe(true);
    for (const [x, y] of signs) {
      for (const m of [
        c.inpaintWindowMasks[0],
        c.inpaintCompositeMasks[0],
        c.validationWindowMasks[0],
      ]) {
        expect(at(m, x, y)).toBeTruthy();
        expect(at(m, x + 9, y)).toBeTruthy();
        expect(at(m, 291, y)).toBeFalsy();
        expect(at(m, 100, 105)).toBeTruthy();
      }
      expect(c.pageMask[pixel(x, y)]).toBe(1);
      expect(c.pageMask[pixel(291, y)]).toBe(0);
      expect(at(s.owner, x, y)).toBeFalsy();
      expect(at(s.model, x, y)).toBeFalsy();
      expect(at(s.validation, x, y)).toBeFalsy();
    }
    const applied = c.inpaintWindowMasks[0];
    completeSoundEllipsis(c, o);
    expect(c.inpaintWindowMasks[0]).toBe(applied);
  },
);
function unchanged(s: Scene) {
  completeSoundEllipsis(s.c, s.o);
  expect(s.c.inpaintWindowMasks[0]).toBe(s.model);
  expect(s.c.inpaintWindowConstraints[0]).toBe(s.owner);
  expect(s.c.inpaintCompositeMasks[0]).toBe(s.owner);
  expect(s.c.validationWindowMasks[0]).toBe(s.validation);
  expect(s.c.pageMask.some(Boolean)).toBe(false);
}
const unsafe: [string, (s: Scene) => void][] = [
  ["unreviewed", (s) => delete s.page.soundEffectReview],
  ["a different model", (s) => (s.o.measureQwenBrush = false)],
  ["source diagnostics", (s) => (s.o.collectSourceGlyphEvidence = true)],
  ["protected artwork", (s) => (s.o.hasProtectedMask = true)],
  [
    "protected paint",
    (s) => (s.o.protectedMask = new Uint8Array(width * height).fill(1)),
  ],
  ["stale segmentation", (s) => s.seg.imageWidth++],
  ["earlier erase", (s) => (s.page.inpaintedImagePath = "existing")],
  ["not conditioned", (s) => (s.c.usesKoharuTypographyComposite = false)],
  ["not corrected", (s) => (s.review.regionOverrides = [])],
  ["not extended", (s) => (s.review.regions[0].bbox = s.b.bbox)],
  [
    "new manual mark",
    (s) => {
      s.review.regions = [];
      s.page.soundEffectReview?.manualRegions.push({
        id: "effect",
        bbox: s.b.bbox,
        detectorConfidence: 1,
        createdAt: s.page.createdAt,
      });
    },
  ],
  ["vertical type", (s) => (s.b.sourceDirection = "vertical")],
  ["rotated text", (s) => (s.b.rotationDeg = 22)],
  ["dialogue", (s) => (s.b.textRole = "ordinary")],
  ["no printed pause", (s) => (s.b.sourceText = "音!")],
  ["more than three", (s) => (s.b.sourceText = "音……")],
  [
    "alternate review",
    (s) =>
      s.review.regions.push({
        ...s.review.regions[0],
        id: "near",
        bbox: box(255, 114, 10, 15),
      }),
  ],
  [
    "unselected artwork",
    (s) =>
      s.page.blocks.push({ ...s.b, id: "peer", bbox: box(245, 124, 18, 38) }),
  ],
  [
    "another bubble",
    (s) =>
      s.seg.detections.push(
        makeFilledDetection("bubble", 0, [259, 122, 312, 154]),
      ),
  ],
  ["not authorized by the crop", (s) => (s.c.inpaintWindows[0].w = 290)],
  [
    "already masked",
    (s) => Object.assign(s.validation, mask(52, 49, 207, 124)),
  ],
  [
    "thin comma tails",
    (s) => {
      for (const [x, y] of signs)
        for (let a = 2; a <= 5; a++)
          for (let u = -5; u <= 5; u++) if (u !== 0) s.paint(x + u, y + a, 255);
    },
  ],
  [
    "a uniform white field",
    (s) => {
      for (let y = 60; y <= 170; y++)
        for (let x = 225; x < 324; x++)
          if (s.bitmap[pixel(x, y) * 4] > 112) s.paint(x, y, 255);
    },
  ],
  ["chroma", (s) => (s.bitmap[4 * pixel(247, 126)] = 100)],
  ["transparent scan", (s) => (s.bitmap[4 * pixel(247, 126) + 3] = 120)],
  [
    "hand drawn line crossing the print",
    (s) => {
      for (let y = 80; y <= 152; y++) s.paint(276, y, 8);
    },
  ],
];
it.each(unsafe)("keeps the original mask for %s", (_, change) => {
  const s = fixture();
  change(s);
  unchanged(s);
});
const rejected: [string, Dot[]][] = [
  ["missing stop", signs.slice(0, 2)],
  ["fourth stop", [...signs, [281, 75]]],
  [
    "uneven spacing",
    [
      [247, 126],
      [267, 131],
      [306, 137],
    ],
  ],
  [
    "wrong slope",
    [
      [247, 126],
      [276, 155],
      [306, 137],
    ],
  ],
  [
    "descending quotes",
    [
      [247, 100],
      [276, 129],
      [306, 157],
    ],
  ],
  ["dots too large", [[247, 126, 8], signs[1], signs[2]]],
  ["no light keyline", [[247, 126, 5, 1], signs[1], signs[2]]],
  ["faint pattern", [[247, 126, 5, 6, 88], signs[1], signs[2]]],
  ["touching the frame", [signs[0], signs[1], [324, 137]]],
  ["beneath original geometry", [[233, 126], signs[1], signs[2]]],
  [
    "vertical ornament",
    [
      [247, 70],
      [247, 102],
      [247, 134],
    ],
  ],
];
it.each(rejected)("does not borrow %s", (_, dots) => unchanged(fixture(dots)));

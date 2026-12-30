import {
  clippedReadings,
  possibleClippedReading,
} from "../src/main/bubbleLayout/clippedReading";
import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { measureOutlinedDialogue } from "../src/main/inpainting/outlinedDialoguePaper";
import { restoreOutlinedTexture } from "../src/main/inpainting/outlinedDialogueTexture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";

function panel(horizontal = false, level = 210) {
  const rect = (x: number, y: number, w: number, h: number) =>
    horizontal ? { x: y, y: x, w: h, h: w } : { x, y, w, h };
  const word = rect(90, 120, 26, 77),
    body = rect(92, 104, 22, 90);
  const {
    page,
    b,
    width,
    height,
    bitmap,
    selection,
    paint,
    detect,
    segmentation,
  } = paperScene(word, 24);
  const at = (x: number, y: number) =>
    horizontal ? x * width + y : y * width + x;
  b.sourceDirection = horizontal ? "horizontal" : "vertical";
  b.sourceFontSizeConfidence = 0.9;
  b.sourceText = "しゅん…";
  b.translatedText = "시무룩…";
  const run = received(page);
  const native = detect("text", word, false);
  const region = plane(word, 0);
  const segmentationWithCrop = {
    ...segmentation,
    contextualText: new Map([[b.id, region]]),
  };
  const o: Parameters<typeof measureOutlinedDialogue>[0] = {
    ...selection,
    blockIds: [b.id],
    workflowDialogueRunId: run,
    typographySegmentation: segmentationWithCrop,
    measureIdeogramOutline: !horizontal,
    measureQwenBrush: horizontal,
  };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      bitmap.fill(level + ((x * 3 + y) % 5) - 2, 4 * i, 4 * i + 3);
    }
  const clean = Buffer.from(bitmap);
  paint(body.x, body.y, body.w, body.h, 254);
  const put = (x: number, y: number, tone: number, on = true) => {
    const i = at(x, y);
    bitmap.fill(tone, 4 * i, 4 * i + 3);
    if (on && y >= 120) {
      native[i] = 10;
      const target = horizontal
        ? (x - 90) * word.w + y - 120
        : (y - 120) * word.w + x - 90;
      region.data[target] = 1;
    }
  };
  for (const y0 of [108, 133, 158, 179])
    for (let j = 0; j < (y0 === 179 ? 10 : 18); j++)
      for (let x = 96; x < 110; x++)
        if (j < 4 || (j >= 8 && j < 12) || x === 97 || (x >= 104 && x <= 107))
          put(x, y0 + j, 26);
  const plan: FluxPlan = {
    modelMask: region,
    compositeMask: plane(word),
    constraint: plane(word),
    featherPx: 3,
    usesTypographySegmentation: true,
    speechBubble: false,
  };
  return {
    o,
    b,
    plan,
    at,
    clean,
    body,
    word,
    put,
    paint,
    detect,
    region,
    native,
    bitmap,
    page,
    segmentation,
    segmentationWithCrop,
  };
}
type Scene = ReturnType<typeof panel>;
const measure = ({ o, b, plan }: Scene) => measureOutlinedDialogue(o, b, plan);
it.each([false, true])(
  "removes the clipped leading character and keyline from approved automatic print, horizontal=%s",
  (horizontal) => {
    const f = panel(horizontal),
      original = Buffer.from(f.bitmap);
    const patch = measure(f);
    if (!patch) throw Error("missing outline");
    expect(f.bitmap.equals(original)).toBe(true);
    pasteQwenPaperGradient(patch, f.bitmap, f.o.width);
    let changed = 0,
      worst = 0;
    for (let p = 0; p < f.bitmap.length; p += 4) {
      if (original[p] !== f.bitmap[p]) changed++;
      worst = Math.max(worst, Math.abs(f.clean[p] - f.bitmap[p]));
    }
    expect(changed).toBe(f.body.w * f.body.h);
    expect(worst).toBeLessThanOrEqual(4);
    expect(f.bitmap[4 * f.at(98, 110)]).toBeGreaterThan(206);
  },
);

it("binds the entire closed head, outside the OCR feather, to the same automatic erase receipt", () => {
  const { o, b, at, bitmap } = panel();
  const ctx = buildPatternPageMask({
    ...o,
    mode: "flux-region",
    collectSourceGlyphEvidence: true,
  });
  expect(ctx.inpaintWindows).toHaveLength(0);
  expect(ctx.validationBlockIds).toEqual([b.id]);
  expect(ctx.measuredPaper?.[0]?.patch).toBe(ctx.validationWindowMasks[0]);
  expect(ctx.pageMask[at(98, 110)]).toBe(1);
  expect(ctx.pageMask[at(90, 110)]).toBe(0);
  pasteMeasuredPaper(ctx, bitmap, o.width);
  expect(bitmap[4 * at(98, 110)]).toBeGreaterThan(206);
});

const declines: [string, (s: Scene) => void][] = [
  [
    "sound detection",
    ({ o, b, segmentation, region }) => {
      o.typographySegmentation = {
        ...segmentation,
        contextualText: new Map([
          [b.id, { ...region, label: "onomatopoeia" as const }],
        ]),
      };
    },
  ],
  [
    "unmeasured scale",
    ({ b }) => {
      delete b.sourceFontSizeConfidence;
    },
  ],
  [
    "long joined mark",
    ({ put }) => {
      for (let y = 124; y <= 163; y++) put(106, y, 10);
    },
  ],
  [
    "detached neighbouring print",
    ({ o, b, page }) => {
      const near = {
        ...b,
        id: "outside",
        bbox: pixelsToBbox(
          { x: 95, y: 103, w: 6, h: 10 },
          page.width,
          page.height,
        ),
      };
      page.blocks.push(near);
      o.selectedDialogue = new Set([b.id, near.id]);
      o.blockIds = [b.id, near.id];
      o.workflowDialogueRunId = received(page);
    },
  ],
  [
    "manual selection",
    ({ o, b }) => {
      o.blockId = b.id;
    },
  ],
  [
    "old workflow",
    ({ o }) => {
      o.workflowDialogueRunId = "other";
    },
  ],
  [
    "missing contextual detector",
    ({ o, segmentation }) => {
      o.typographySegmentation = segmentation;
    },
  ],
  [
    "nonautomatic settings",
    ({ o }) => {
      o.measureIdeogramOutline = false;
    },
  ],
  [
    "mask protection",
    ({ o }) => {
      o.hasProtectedMask = true;
    },
  ],
  [
    "hard owner",
    ({ o, b, body }) => {
      o.sourceEraseConstraintsByBlock = { [b.id]: plane(body) };
    },
  ],
  [
    "another owner over the cut head",
    ({ o }) => {
      o.sourceEraseConstraintsByBlock = {
        second: plane({ x: 95, y: 102, w: 6, h: 11 }),
      };
    },
  ],
  [
    "a neighbour over the head",
    ({ page, b }) =>
      page.blocks.push({
        ...b,
        id: "next",
        bbox: pixelsToBbox(
          { x: 95, y: 103, w: 6, h: 10 },
          page.width,
          page.height,
        ),
      }),
  ],
  [
    "balloon limit",
    ({ o, b }) => {
      o.bubbleLayoutConstraintBlockIds = [b.id];
    },
  ],
  [
    "shared window",
    ({ plan }) => {
      plan.sharedDialogueIds = ["merged"];
    },
  ],
  [
    "non-text decoration",
    ({ b }) => {
      b.textRole = "sound";
    },
  ],
  [
    "lettering target",
    ({ o, b }) => {
      o.sharedInpaintGroupIdsByBlock = { [b.id]: ["a"] };
    },
  ],
  [
    "single letter",
    ({ b }) => {
      b.sourceText = "う!";
    },
  ],
  [
    "blocked generation",
    ({ b }) => {
      b.imageGenerationBlocked = "sexual";
    },
  ],
  [
    "no source font",
    ({ b }) => {
      delete b.sourceFontFacePx;
    },
  ],
  [
    "weak scale",
    ({ b }) => {
      b.sourceFontSizeConfidence = 0.3;
    },
  ],
  [
    "oversized",
    ({ b }) => {
      b.sourceFontFacePx = 90;
    },
  ],
  [
    "short and wide",
    ({ b }) => {
      b.bbox.w = 135;
    },
  ],
  [
    "wrong scale",
    ({ o }) => {
      o.width++;
    },
  ],
  [
    "missing native instance",
    ({ segmentation }) => {
      segmentation.detections.length = 0;
    },
  ],
  [
    "second text below head",
    ({ detect }) => {
      detect("text", { x: 93, y: 106, w: 12, h: 8 });
    },
  ],
  [
    "conflicting word",
    ({ detect }) => {
      detect("text", { x: 93, y: 117, w: 9, h: 15 });
    },
  ],
  [
    "overlapping balloon",
    ({ detect }) => {
      detect("bubble", { x: 86, y: 102, w: 26, h: 30 });
    },
  ],
  [
    "revised source",
    ({ b }) => {
      b.sourceText = "修正済み";
    },
  ],
  [
    "colour",
    ({ bitmap, at }) => {
      bitmap[at(95, 109) * 4] = 145;
    },
  ],
  [
    "broken white outline",
    ({ put }) => {
      for (let x = 92; x < 106; x++) put(x, 112, 195, false);
    },
  ],
  [
    "unclaimed ink",
    ({ put }) => {
      for (let y = 130; y < 150; y++) put(112, y, 14, false);
    },
  ],
  [
    "outside line",
    ({ put }) => {
      for (let y = 124; y < 185; y++) put(91, y, 14);
    },
  ],
  [
    "lack of extent",
    ({ paint }) => {
      paint(92, 104, 22, 13, 210);
    },
  ],
  [
    "second lost letter",
    ({ region }) => {
      region.data.fill(0, 26 * 13, 26 * 27);
    },
  ],
  [
    "earlier erasure",
    ({ page }) => {
      page.inpaintedImagePath = "existing.png";
    },
  ],
];
it.each(declines)(
  "leaves %s under the model's normal protection",
  (_, invalid) => {
    const f = panel();
    invalid(f);
    const original = Buffer.from(f.bitmap);
    expect(Boolean(measure(f))).toBe(false);
    expect(f.bitmap.equals(original)).toBe(true);
  },
);
function background() {
  const w = 114,
    h = 145,
    gray = new Uint8Array(w * h),
    outline = new Uint8Array(w * h);
  const rect = { x: 45, y: 26, w: 20, h: 95 },
    bounds = { x: 200, y: 110, w, h };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      gray[i] = 210 + ((x + y * 2) % 5) - 2;
      if (x >= 45 && x < 65 && y >= 26 && y < 121) {
        outline[i] = 1;
        gray[i] = 255;
      }
    }
  function strand(
    side: -1 | 1,
    y: number,
    slope: number,
    curve = 0,
    diameter = 1.9,
  ) {
    for (let u = 0; u < 25; u++) {
      const x = (side < 0 ? 44 : 65) + side * u;
      const center = y + slope * u + curve * u * u;
      for (let row = 0; row < h; row++) {
        const coverage = Math.max(
          0,
          Math.min(1, diameter / 2 + 0.5 - Math.abs(row - center)),
        );
        const p = row * w + x;
        if (coverage) gray[p] = Math.round(gray[p] * (1 - coverage));
      }
    }
  }
  return { rect, bounds, outline, gray, em: 25, strand };
}
it("connects two fine pen ends through the texture, without thickening the source", () => {
  const f = background();
  f.strand(-1, 70, -0.24, -0.014);
  f.strand(1, 74, 0.04);
  const original = f.gray.slice();
  const p = restoreOutlinedTexture(f);
  if (!p) throw Error("missing texture");
  expect(f.gray).toEqual(original);
  const { w, h } = f.bounds;
  for (let x = 45; x < 65; x++) {
    const ink = [];
    for (let y = 0; y < h; y++) {
      const i = y * w + x;
      if (p.data[i] && p.pixels[3 * i] < 160) ink.push(y);
    }
    expect(ink.length).toBeGreaterThanOrEqual(1);
    expect(ink.length).toBeLessThanOrEqual(4);
    expect(ink[0]).toBeGreaterThanOrEqual(69);
    expect(ink[0]).toBeLessThanOrEqual(75);
  }
  for (let i = 0; i < p.data.length; i++)
    if (original[i] < 150) expect(p.data[i]).toBe(0);
});

type Sample = ReturnType<typeof background>;
const unsafe: [string, (f: Sample) => void][] = [
  ["one loose end", (f) => f.strand(1, 74, 0.04)],
  [
    "two parallel rulings",
    (f) => {
      f.strand(-1, 70, 0);
      f.strand(1, 74, 0.04);
    },
  ],
  [
    "different pens",
    (f) => {
      f.strand(-1, 70, -0.24, -0.011, 4.9);
      f.strand(1, 74, 0.04);
    },
  ],
  [
    "far tips",
    (f) => {
      f.strand(-1, 54, -0.24, -0.007);
      f.strand(1, 84, 0.04);
    },
  ],
  [
    "dark paper",
    (f) => {
      f.gray.fill(115);
    },
  ],
  [
    "white paper",
    (f) => {
      f.gray.fill(249);
    },
  ],
  [
    "ambiguous background",
    (f) => {
      for (let i = 0; i < f.gray.length; i += 4) f.gray[i] = 90;
    },
  ],
  [
    "heavy texture",
    (f) => {
      for (let i = 0; i < f.gray.length; i++) f.gray[i] = 210 + (i % 29) - 14;
    },
  ],
  [
    "too few samples",
    (f) => {
      f.outline.fill(1);
    },
  ],
  [
    "no clean donor",
    (f) => {
      for (let i = 0; i < f.gray.length; i++) if (i % 7 === 0) f.gray[i] = 80;
    },
  ],
];
it.each(unsafe)("does not synthesize a line on %s", (_, prepare) => {
  const f = background();
  prepare(f);
  expect(Boolean(restoreOutlinedTexture(f))).toBe(false);
});
it("measures an isolated outlined head once without modifying the detected geometry", () => {
  const s = panel();
  const owner = s.segmentation.detections[0];
  expect(possibleClippedReading(owner)).toBe(false);
  owner.score = 0.36;
  const box = [...owner.box];
  const before = Buffer.from(s.bitmap);
  expect(clippedReadings(s.segmentation, s.bitmap)).toEqual([
    { detected: box, outline: [92, 104, 114, 194] },
  ]);
  expect(owner.box).toEqual(box);
  expect(s.bitmap.equals(before)).toBe(true);
  s.detect("text", { x: 94, y: 68, w: 17, h: 38 });
  expect(clippedReadings(s.segmentation, s.bitmap)).toEqual([]);
});
it("leaves the first OCR region alone when the contour, crop or ink disagrees", () => {
  const scene = () => {
    const s = panel();
    s.segmentation.detections[0].score = 0.36;
    return s;
  };
  const read = (s: Scene) => clippedReadings(s.segmentation, s.bitmap);
  const edits: ((s: Scene) => void)[] = [
    (s) => {
      s.segmentation.detections[0].box = [540, 120, 566, 197];
    },
    (s) => {
      s.bitmap[s.at(101, 148) * 4] = 0;
    },
    (s) => {
      for (let y = 120; y < 128; y++)
        s.native.fill(-10, s.at(90, y), s.at(115, y));
    },
    (s) => {
      for (let y = 180; y < 192; y++)
        s.native.fill(-10, s.at(90, y), s.at(115, y));
    },
    (s) => {
      for (let y = 125; y < 181; y++) s.put(90, y, 24);
    },
    (s) => {
      s.paint(91, 184, 24, 10, 208);
    },
  ];
  for (const edit of edits) {
    const f = scene();
    edit(f);
    expect(read(f), edit.toString()).toEqual([]);
  }
});
it("limits extra readings to two separate words on a crowded page", () => {
  const s = panel();
  s.segmentation.detections[0].score = 0.36;
  for (const offset of [110, 220]) {
    const mask = s.detect("text", { ...s.word, x: s.word.x + offset }, false);
    s.segmentation.detections[s.segmentation.detections.length - 1].score =
      0.36;
    for (let y = 100; y < 204; y++)
      for (let x = 86; x < 121; x++) {
        const pos = s.at(x, y);
        s.bitmap.copy(s.bitmap, 4 * (pos + offset), 4 * pos, 4 * pos + 4);
        mask[pos + offset] = s.native[pos];
      }
  }
  expect(
    clippedReadings(s.segmentation, s.bitmap).map((c) => c.outline[0]),
  ).toEqual([92, 202]);
});

import {
  applyFormatDefaultsToBlock,
  DEFAULT_BLOCK_FORMAT_DEFAULTS,
} from "../src/shared/blockFormat";
import { estimateFontSizePx } from "../src/shared/blockGeometryValues";
import {
  matchesSingleSelection,
  selectedBrushInstance,
} from "../src/main/inpainting/ideogramSoundTip";
import { expect, it, vi } from "vitest";
import { completeIdeogramBrush } from "../src/main/inpainting/ideogramBrushMarks";
import { expandRect, pointInRect } from "../src/main/inpainting/maskGeometry";
import { selectedInkPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import * as selection from "../src/main/inpainting/ideogramOutline";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";

// Page-sized logits and deliberately offset window masks. The default scene
// has two outlined marks, one only partly included by the measured group.
function scene(tap = false, anchor = 98, span = 240) {
  const width = 320,
    height = 320;
  const page = makePage();
  page.width = width;
  page.height = height;
  const block = page.blocks[0];
  const rect = { x: 40, y: 24, w: tap ? 192 : span, h: 272 };
  block.bbox = {
    x: (rect.x * 1000) / width,
    y: (rect.y * 1000) / height,
    w: (rect.w * 1000) / width,
    h: (rect.h * 1000) / height,
  };
  block.sourceText = tap ? "カサ" : "ドン！！";
  block.textRole = "sound";
  const region = {
    id: "sound",
    bbox: { ...block.bbox },
    sourceDetectionIds: ["d"],
    detectorConfidence: 0.99,
  };
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [region],
    manualRegions: [],
    regionOverrides: [],
    resolvedRegions: [
      { regionId: region.id, blockId: block.id, resolvedAt: page.createdAt },
    ],
  };
  const review = page.soundEffectReview;
  const sound = makeFilledDetection("onomatopoeia", 1, [
    rect.x,
    rect.y,
    rect.x + rect.w,
    rect.y + rect.h,
  ]);
  const logits = new Float32Array(width * height).fill(-10);
  sound.mask = { width, height, logits };
  const detections = [sound];
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const options: Parameters<typeof completeIdeogramBrush>[0] = {
    page,
    bitmap,
    width,
    conditionOnTypography: true,
    blockId: block.id,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections,
    },
  };
  const mask = () => ({ bounds: rect, data: new Uint8Array(rect.w * rect.h) });
  const owner = mask(),
    core = mask();
  const plan = selectedInkPlan(
    { ...core, measuredBrush: true, measuredSoundOutline: true },
    owner,
  );
  const index = (x: number, y: number) => (y - rect.y) * rect.w + x - rect.x;
  function draw(x: number, y: number, w: number, h: number, tone: number) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const p = 4 * (j * width + i);
        bitmap.fill(tone, p, p + 3);
      }
  }
  function mark(x: number, y: number, selected: boolean, covered = selected) {
    logits[y * width + x] = 10;
    core.data[index(x, y)] = Number(selected);
    owner.data[index(x, y)] = Number(covered);
  }
  function loop(x: number, y: number, w: number, h: number, selected: boolean) {
    draw(x - 5, y - 5, w + 10, h + 10, 255);
    draw(x, y, w, h, 0);
    draw(x + 3, y + 3, w - 6, h - 6, 255);
    for (let i = 0; i < w; i++)
      for (let j = 0; j < h; j++)
        mark(x + i, y + j, selected, selected || i < w / 3);
  }
  if (tap) {
    for (const start of [68, 98, 128, 158, 188])
      for (let y = 76; y < 126; y++)
        for (let x = start; x < start + 15; x++) {
          draw(x, y, 1, 1, 0);
          mark(x, y, true);
        }
    for (let x = 0; x < 20; x++)
      for (let j = 0; j < 7; j++) {
        const y = 204 + Math.floor(x / 2) + j;
        draw(132 + x, y, 1, 1, 0);
        mark(132 + x, y, x < 3 || x >= 17);
      }
  } else {
    draw(0, 0, width, height, 12);
    loop(anchor, 74, 24, 68, true);
    loop(anchor + 3, 154, 18, 18, true);
    loop(156, 78, 24, 68, false);
    loop(159, 158, 18, 18, false);
    draw(185, 105, 1, 10, 78);
  }
  const apply = () =>
    completeIdeogramBrush(options, block, rect, plan, {
      expandRect,
      pointInRect,
    });
  const at = (x: number, y: number) =>
    readWindowMaskPixel(plan.compositeMask, x, y);
  return {
    page,
    options,
    block,
    review,
    region,
    rect,
    plan,
    owner,
    core,
    detections,
    sound,
    bitmap,
    logits,
    index,
    draw,
    mark,
    apply,
    at,
  };
}

type Scene = ReturnType<typeof scene>;
function manual(s: Scene) {
  s.review.manualRegions.push({
    id: "manual",
    bbox: { ...s.block.bbox },
    detectorConfidence: 1,
    createdAt: s.page.createdAt,
  });
  s.review.resolvedRegions[0].regionId = "manual";
}
function detected(s: Scene, x = 45) {
  manual(s);
  s.block.bubbleLayout = {
    version: 1,
    origin: "detected",
    direction: "horizontal",
    regions: [],
    confidence: 1,
    insetRatio: 0.05,
  };
  s.options.sourceEraseConstraintsByBlock = {
    [s.block.id]: {
      bounds: { x, y: 96, w: 20, h: 30 },
      data: new Uint8Array(600).fill(1),
    },
  };
  s.options.bubbleLayoutConstraintBlockIds = [s.block.id];
}

it("uses the same model input and owns both the hollow punctuation and its antialiased rim", () => {
  const s = scene(),
    { plan, apply, at, bitmap, draw } = s;
  detected(s);
  s.detections.push(makeFilledDetection("panel", 3, [50, 50, 240, 208]));
  const old = plan.modelMask.data.slice();
  draw(186, 90, 1, 38, 0);
  const source = Buffer.from(bitmap);
  apply();
  expect(plan.constraint).toBe(plan.compositeMask);
  expect(plan.modelMask.data).toEqual(old);
  expect(at(175, 110)).toBe(1);
  expect(at(175, 165)).toBe(1);
  expect(at(185, 112)).toBe(1);
  expect(at(186, 112)).toBe(0);
  expect(at(167, 152)).toBe(0);
  expect(at(56, 100)).toBe(0);
  expect(bitmap.equals(source)).toBe(true);
});
it("keeps the write mask on the contour of a rounded punctuation corner", () => {
  const square = scene();
  const rounded = scene();
  rounded.draw(178, 78, 2, 2, 255);
  square.apply();
  rounded.apply();
  expect(square.at(184, 74)).toBe(1);
  expect(rounded.at(184, 74)).toBe(0);
  expect(rounded.at(183, 75)).toBe(1);
  expect(rounded.at(175, 110)).toBe(1);
  expect(rounded.at(175, 165)).toBe(1);
});
it("routes only the Ideogram page selection through the extra write mask", () => {
  const s = scene();
  const prior = vi
    .spyOn(selection, "resolvePrintSelection")
    .mockImplementation(() => ({ ...s.plan }));
  try {
    for (const measureIdeogramOutline of [false, true]) {
      const r = buildPatternPageMask({
        ...s.options,
        mode: "flux-region",
        height: s.page.height,
        measureIdeogramOutline,
      });
      expect(r.pageMask[110 * s.page.width + 175]).toBe(0);
      for (const mask of [
        r.inpaintCompositeMasks[0],
        r.inpaintWindowConstraints[0],
        r.validationWindowMasks[0],
      ])
        expect(mask && readWindowMaskPixel(mask, 175, 110)).toBe(
          Number(measureIdeogramOutline),
        );
    }
  } finally {
    prior.mockRestore();
  }
});

it("recovers only the split-ended tap when review misses a terminal small kana", () => {
  const { apply, plan, at } = scene(true);
  apply();
  expect(readWindowMaskPixel(plan.modelMask, 142, 211)).toBe(0);
  expect(at(142, 211)).toBe(1);
  expect(at(142, 204)).toBe(0);
  expect(plan.constraint).toBe(plan.compositeMask);
});
it("keeps the original route for a direct unreviewed tap with its explicit small kana", () => {
  const s = scene(true);
  delete s.options.blockId;
  delete s.page.soundEffectReview;
  s.apply();
  expect(s.plan.compositeMask).toBe(s.owner);
  s.block.sourceText = "カッ";
  s.apply();
  expect(s.at(142, 211)).toBe(1);
});

const barred: Array<[string, (s: Scene) => void]> = [
  ["ordinary text", (s) => (s.block.textRole = "ordinary")],
  ["prior output", (s) => (s.page.inpaintedImagePath = "prior.png")],
  ["prior mask", (s) => (s.page.inpaintMaskPath = "prior.png")],
  ["excluded region", (s) => (s.block.inpaintExcluded = true)],
  ["no source conditioning", (s) => (s.options.conditionOnTypography = false)],
  ["another region", (s) => (s.options.blockId = "other")],
  ["multiple regions", (s) => (s.options.blockIds = [s.block.id, "other"])],
  ["page selection", (s) => delete s.options.blockId],
  ["a different block list", (s) => (s.options.blockIds = ["other"])],
  ["excluded peers", (s) => (s.options.excludedBlockIds = ["peer"])],
  [
    "shared source",
    (s) =>
      (s.options.sharedInpaintGroupIdsByBlock = { [s.block.id]: ["pair"] }),
  ],
  ["feather", (s) => (s.plan.featherPx = 2)],
  ["dialogue", (s) => (s.plan.speechBubble = true)],
  ["independent constraint", (s) => (s.plan.constraint = s.core)],
  ["region mode", (s) => (s.options.mode = "codex-region")],
  ["no outlined brush", (s) => delete s.plan.measuredSoundOutline],
  ["no brush", (s) => delete s.plan.measuredBrush],
  ["large selection", (s) => (s.rect.w = 4000)],
];
const ambiguous: Array<[string, (s: Scene) => void]> = [
  ["missing review", (s) => delete s.page.soundEffectReview],
  ["missing detector", (s) => delete s.options.typographySegmentation],
  ["moved box", (s) => s.block.bbox.x++],
  [
    "duplicate resolution",
    (s) => s.review.resolvedRegions.push(s.review.resolvedRegions[0]),
  ],
  [
    "other manual region",
    (s) => {
      manual(s);
      s.review.resolvedRegions[0].regionId = s.region.id;
    },
  ],
  ["rejected detection", (s) => (s.review.dismissedRegionIds = ["other"])],
  [
    "geometry override",
    (s) =>
      s.review.regionOverrides.push({
        regionId: s.region.id,
        bbox: s.block.bbox,
        updatedAt: s.page.createdAt,
      }),
  ],
  ["mismatched score", (s) => (s.region.detectorConfidence -= 0.01)],
  [
    "mismatched detector geometry",
    (s) => {
      manual(s);
      s.region.bbox.y += 300;
    },
  ],
  ["weak detector", (s) => (s.sound.score = 0.4)],
  ["two dominant detections", (s) => s.detections.push(s.sound)],
  [
    "nearby text",
    (s) =>
      s.detections.push(makeFilledDetection("text", 0, [174, 172, 189, 200])),
  ],
  [
    "nearby sound",
    (s) =>
      s.detections.push(
        makeFilledDetection("onomatopoeia", 1, [175, 161, 195, 175]),
      ),
  ],
  ["balloon crossing", (s) => detected(s, 170)],
  [
    "manual balloon",
    (s) => {
      detected(s);
      if (s.block.bubbleLayout) s.block.bubbleLayout.origin = "manual";
    },
  ],
  [
    "unbound balloon",
    (s) => {
      detected(s);
      delete s.options.bubbleLayoutConstraintBlockIds;
    },
  ],
  [
    "transparent rim",
    (s) => (s.bitmap[(110 * s.page.width + 181) * 4 + 3] = 90),
  ],
  ["no repeated mark", (s) => (s.block.sourceText = "ドン！")],
  ["no paired dot", (s) => s.draw(101, 154, 18, 18, 255)],
  [
    "short fragment",
    (s) => {
      for (let y = 88; y < 146; y++)
        s.logits.fill(-10, y * 320 + 156, y * 320 + 180);
    },
  ],
  ["lost keyline", (s) => s.draw(180, 75, 8, 68, 0)],
  ["a midtone band in the white keyline", (s) => s.draw(180, 78, 5, 68, 185)],
  ["solid ornament", (s) => s.draw(156, 78, 24, 68, 0)],
  ["dark centre", (s) => s.draw(159, 81, 18, 62, 186)],
  ["filled dot", (s) => s.draw(159, 158, 18, 18, 0)],
  ["incomplete anchor", (s) => (s.owner.data[s.index(100, 99)] = 0)],
  ["missing anchor", (s) => s.draw(98, 74, 24, 68, 255)],
  [
    "partial detector",
    (s) => {
      for (let y = 78; y < 146; y++)
        s.logits.fill(-10, y * 320 + 177, y * 320 + 180);
    },
  ],
  ["missing target", (s) => s.logits.fill(-10)],
  [
    "other loose stroke",
    (s) => {
      for (let y = 80; y < 90; y++)
        for (let x = 70; x < 80; x++) s.mark(x, y, false);
    },
  ],
];
it.each([...barred, ...ambiguous])(
  "preserves the original paired-mark selection for %s",
  (_, edit) => {
    const s = scene();
    edit(s);
    s.apply();
    expect(s.plan.compositeMask).toBe(s.owner);
  },
);
const uncertainTap: Array<[string, (s: Scene) => void]> = [
  ["incomplete main strokes", (s) => (s.core.data[s.index(68, 95)] = 0)],
  [
    "too few large strokes",
    (s) => {
      for (let y = 76; y < 126; y++)
        s.logits.fill(-10, y * 320 + 68, y * 320 + 83);
    },
  ],
  ["dark surround", (s) => s.draw(130, 200, 25, 24, 12)],
  ["wide selection", (s) => (s.rect.h = 150)],
  ["no detector", (s) => s.detections.pop()],
  ["wrong script", (s) => (s.block.sourceText = "ぽん")],
  ["ambiguous ends", (s) => (s.core.data[s.index(142, 211)] = 1)],
  [
    "a nearby balloon",
    (s) =>
      s.detections.push(makeFilledDetection("bubble", 2, [146, 204, 155, 219])),
  ],
];
it.each([...barred, ...uncertainTap])(
  "preserves a diagonal in artwork for %s",
  (_, edit) => {
    const s = scene(true);
    edit(s);
    s.apply();
    expect(s.plan.compositeMask).toBe(s.owner);
  },
);

it("does not use a distant outlined glyph as the reference pair", () => {
  const s = scene(false, 70);
  s.apply();
  expect(s.plan.compositeMask).toBe(s.owner);
});
it("clips a keyline against the crop without sampling wrapped rows", () => {
  const s = scene(false, 98, 145);
  s.draw(184, 110, 1, 5, 45);
  s.apply();
  expect(s.at(175, 110)).toBe(1);
  expect(s.at(184, 110)).toBe(0);
  expect(s.at(185, 110)).toBe(0);
});

it("recovers the same reviewed tap after storing its automatic pixel frame only for an Ideogram brush", () => {
  const raw = scene(true),
    stored = scene(true);
  for (const s of [raw, stored]) {
    s.region.bbox.x += 0.125;
    s.region.bbox.w -= 0.25;
  }
  raw.block.bbox = { ...raw.region.bbox };
  const { block: b, page, rect, options } = stored;
  Object.assign(
    b,
    applyFormatDefaultsToBlock(
      {
        ...b,
        renderBbox: { ...b.bbox },
        renderBboxSpace: "normalized_1000",
        rotationDeg: 0,
        fontSizePx: estimateFontSizePx(b.translatedText, b.bbox, page),
      },
      DEFAULT_BLOCK_FORMAT_DEFAULTS,
    ),
  );
  const initial = structuredClone(b);
  expect(matchesSingleSelection(options, b)).toBe(false);
  expect(selectedBrushInstance(options, b, rect)).toBeUndefined();
  raw.apply();
  stored.apply();
  expect(stored.at(142, 211)).toBe(1);
  expect(stored.at(142, 204)).toBe(0);
  expect(stored.plan.modelMask).toEqual(raw.plan.modelMask);
  expect(stored.plan.compositeMask).toEqual(raw.plan.compositeMask);
  expect(stored.plan.constraint).toBe(stored.plan.compositeMask);
  expect(b).toEqual(initial);
});

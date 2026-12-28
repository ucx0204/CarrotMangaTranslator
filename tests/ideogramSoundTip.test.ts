import { expect, it } from "vitest";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import {
  verifiedSoundPeer,
  protectUnselectedFluxPlan,
} from "../src/main/inpainting/patternBlockEligibility";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import type { TranslationBlock } from "../src/shared/textTypes";

function sample() {
  const page = makePage();
  const b = page.blocks[0];
  b.textRole = "sound";
  const bounds = { x: 100, y: 100, w: 200, h: 200 };
  b.bbox = { ...bounds };
  page.width = page.height = 1000;
  const word: TranslationBlock = {
    ...b,
    id: "neighbor",
    confidence: 0.99,
    bbox: { x: 24, y: 285, w: 480, h: 108 },
    textRole: "ordinary",
  };
  word.workflowOrigin = {
    geometryKey: workflowRegionKey(page, word),
    initialFontSize: word.fontSizePx,
  };
  page.blocks.push(word);
  const region = {
    id: "sound",
    bbox: { ...bounds },
    sourceDetectionIds: ["original"],
    detectorConfidence: 0.99,
  };
  const review = (page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [region],
    regionOverrides: [],
    manualRegions: [],
    resolvedRegions: [
      { regionId: region.id, blockId: b.id, resolvedAt: page.createdAt },
    ],
  });
  const sound = makeFilledDetection("onomatopoeia", 1, [100, 100, 300, 300]);
  const text = makeFilledDetection("text", 0, [24, 309, 504, 393]);
  const segmentation = {
    imageWidth: page.width,
    imageHeight: page.height,
    detections: [text, sound],
  };
  const opts = {
    width: page.width,
    height: page.height,
    page,
    blockId: b.id,
    typographySegmentation: segmentation,
    conditionOnTypography: true,
  };
  const field = (left: number, right: number, stop: number) => {
    const data = new Uint8Array(40000);
    for (let y = 180; y < stop; y++) {
      const i = (y - 100) * 200;
      data.fill(1, i + left - 100, i + right - 100);
    }
    return { bounds, data };
  };
  const plan = {
    modelMask: field(117, 133, 291),
    compositeMask: field(114, 136, 296),
    constraint: field(108, 142, 298),
    spotFace: field(120, 130, 288),
    featherPx: 5,
  };
  const tip = () => {
    const peer = verifiedSoundPeer(opts, b, plan);
    if (typeof peer === "function")
      throw new Error("A brush tip must never reserve cover title regions");
    return peer;
  };
  return { page, opts, b, word, sound, text, region, review, plan, tip };
}

it("keeps only the selected tip and its antialiasing in an unchanged review neighbour margin", () => {
  const { opts, word, plan, tip } = sample();
  const proof = tip();
  expect(proof?.id).toBe(word.id);
  const prior = structuredClone(plan);
  const basic = structuredClone(plan);
  protectUnselectedFluxPlan(basic, opts);
  protectUnselectedFluxPlan(plan, { ...opts, soundPeer: proof });
  for (const k of ["modelMask", "compositeMask", "constraint"] as const) {
    expect(readWindowMaskPixel(basic[k], 125, 287)).toBe(0);
    expect(readWindowMaskPixel(plan[k], 125, 287)).toBe(1);
    expect(readWindowMaskPixel(plan[k], 125, 293)).toBe(0);
    expect(plan[k].data.every((v, i) => !v || !!prior[k].data[i])).toBe(true);
  }
  expect(readWindowMaskPixel(plan.modelMask, 125, 291)).toBe(0);
  expect(readWindowMaskPixel(plan.compositeMask, 125, 291)).toBe(1);
});

it.each([
  { w: 480, h: 400, allow: true },
  { w: 480, h: 420, allow: false },
  { w: 145, h: 108, allow: true },
  { w: 132, h: 108, allow: false },
])(
  "protects a $w × $h neighbour if its mask is oversized or the tip would take more than 1%",
  ({ w, h, allow }) => {
    const { page, word, text, tip, opts, plan } = sample();
    word.bbox = { ...word.bbox, w, h };
    word.workflowOrigin = {
      geometryKey: workflowRegionKey(page, word),
      initialFontSize: word.fontSizePx,
    };
    text.box[2] = word.bbox.x + w;
    text.box[3] = word.bbox.y + h;
    const soundPeer = tip();
    expect(soundPeer?.id).toBe(allow ? word.id : undefined);
    protectUnselectedFluxPlan(plan, { ...opts, soundPeer });
    for (const mask of [plan.modelMask, plan.compositeMask, plan.constraint]) {
      expect(readWindowMaskPixel(mask, 125, 287)).toBe(allow ? 1 : 0);
      expect(readWindowMaskPixel(mask, 125, 293)).toBe(0);
    }
  },
);

it("retains the entire neighbouring rectangle when the detection, selection, geometry, or review changed", () => {
  const q = sample();
  const { opts, b, word, plan } = q;
  const choose = (
    overrides: Partial<Parameters<typeof verifiedSoundPeer>[0]>,
  ) => verifiedSoundPeer({ ...opts, ...overrides }, b, plan);
  expect(choose({ blockId: undefined })).toBeUndefined();
  expect(choose({ blockIds: [b.id, word.id] })).toBeUndefined();
  expect(choose({ excludedBlockIds: [word.id] })).toBeUndefined();
  expect(choose({ typographySegmentation: undefined })).toBeUndefined();
  expect(
    choose({ sourceEraseConstraintsByBlock: { [word.id]: plan.modelMask } }),
  ).toBeUndefined();
  expect(
    choose({ sharedInpaintGroupIdsByBlock: { [b.id]: ["other"] } }),
  ).toBeUndefined();
  expect(choose({ bubbleLayoutConstraintBlockIds: [word.id] })).toBeUndefined();
  expect(
    verifiedSoundPeer(opts, b, { ...plan, spotFace: undefined }),
  ).toBeUndefined();
  const changed: Array<(q: ReturnType<typeof sample>) => void> = [
    (q) => {
      q.word.bbox.y++;
    },
    (q) => {
      q.b.bbox.y++;
    },
    (q) => {
      q.word.workflowOrigin = undefined;
    },
    (q) => {
      q.word.renderBbox = { ...q.word.bbox };
    },
    (q) => {
      q.page.maskProvenance = "retouch-updated";
    },
    (q) => {
      q.page.inpaintMaskPath = "saved.png";
    },
    (q) => {
      q.page.inpaintedImagePath = "page.png";
    },
    (q) => {
      q.region.sourceDetectionIds.push("extra");
    },
    (q) => {
      q.page.soundEffectReview = undefined;
    },
    (q) => {
      q.page.soundEffectReview?.manualRegions.push({
        id: "manual",
        bbox: q.b.bbox,
        detectorConfidence: 1,
        createdAt: q.page.createdAt,
      });
    },
    (q) => {
      q.page.soundEffectReview?.regionOverrides.push({
        regionId: q.region.id,
        bbox: q.b.bbox,
        updatedAt: q.page.createdAt,
      });
    },
    (q) => {
      q.review.resolvedRegions.length = 0;
    },
    (q) => {
      q.text.score = 0.97;
    },
    (q) => {
      q.sound.mask = undefined;
    },
    (q) => {
      q.text.box[1] = 296;
    },
    (q) => {
      q.page.blocks.push({ ...q.word, id: "other" });
    },
    (q) => {
      q.opts.typographySegmentation.detections.push(q.text);
    },
    (q) => {
      q.plan.spotFace.data.fill(0);
    },
    (q) => {
      q.plan.modelMask.data[190 * 200 + 80] = 1;
    },
    (q) => {
      q.plan.modelMask.data.fill(1, 190 * 200 + 17, 190 * 200 + 60);
    },
  ];
  for (const change of changed) {
    const t = sample();
    change(t);
    expect(t.tip(), String(change)).toBeUndefined();
  }
});

function diagonalTip(mirror = false) {
  const s = sample();
  const { plan, sound, opts } = s;
  const bitmap = Buffer.alloc(4 * opts.width * opts.height, 255);
  Object.assign(opts, { bitmap });
  const logits = new Float32Array(opts.width * opts.height).fill(-10);
  sound.mask = { width: opts.width, height: opts.height, logits };
  const xAt = (x: number) => (mirror ? 250 - x : x);
  const index = (x: number, y: number) => xAt(x) + y * opts.width;
  const paint = (x: number, y: number, v: number) => {
    const j = 4 * index(x, y);
    bitmap.fill(v, j, j + 3);
  };
  // Form a ramp well inside the neighbouring box and put one partial
  // diagonal pixel between a white keyline and the darker background.
  for (let y = 180; y < 299; y++)
    for (let x = 110; x < 141; x++) {
      const j = xAt(x) - 100 + (y - 100) * 200;
      if (x + y > 414) plan.modelMask.data[j] = 0;
      if (x + y > 410) plan.spotFace.data[j] = 0;
      if (plan.modelMask.data[j]) logits[index(x, y)] = 10;
      paint(x, y, x + y <= 415 ? 255 : 80);
    }
  for (let y = 285; y <= 289; y++) paint(416 - y, y, 140);
  const prepare = () => {
    const proof = s.tip();
    expect(proof?.id).toBe(s.word.id);
    protectUnselectedFluxPlan(plan, { ...opts, soundPeer: proof });
  };
  const read = (x: number, y: number, m = plan.compositeMask) =>
    readWindowMaskPixel(m, xAt(x), y);
  return { ...s, bitmap, index, paint, prepare, read };
}

it.each([false, true])(
  "includes only the diagonal antialiasing of a verified tip (mirrored %s)",
  (mirror) => {
    const { read, prepare, plan } = diagonalTip(mirror);
    prepare();
    for (let y = 285; y <= 289; y++) {
      const x = 416 - y;
      expect(read(x, y)).toBe(1);
      expect(read(x, y, plan.modelMask)).toBe(0);
      expect(read(x, y, plan.constraint)).toBe(1);
      expect(read(x + 1, y)).toBe(0);
    }
  },
);

type Diagonal = ReturnType<typeof diagonalTip>;
const decorationCases: [string, (s: Diagonal) => void][] = [
  [
    "only two partial pixels",
    (s) => {
      for (let y = 285; y < 288; y++) s.paint(416 - y, y, 80);
    },
  ],
  [
    "the one percent neighbour limit",
    ({ word, text, page }) => {
      // The existing 116 pixels fit. Adding five would exceed 1% of 106 × 112.
      word.bbox = { x: 50, y: 285, w: 102, h: 108 };
      word.workflowOrigin = {
        geometryKey: workflowRegionKey(page, word),
        initialFontSize: word.fontSizePx,
      };
      text.box = [50, 309, 152, 393];
    },
  ],
  [
    "isolated dots",
    (s) => {
      s.paint(130, 286, 80);
      s.paint(128, 288, 80);
    },
  ],
  ["an opaque white ornament", (s) => s.paint(129, 287, 255)],
  ["a broken white edge", (s) => s.paint(128, 286, 190)],
  ["a dark stroke outside", (s) => s.paint(131, 289, 18)],
  [
    "a transparent pixel",
    (s) => {
      s.bitmap[4 * s.index(129, 287) + 3] = 0;
    },
  ],
  [
    "a coloured mark",
    (s) => {
      s.bitmap[4 * s.index(129, 287)] = 31;
    },
  ],
  [
    "a neighbouring glyph",
    (s) => {
      s.text.box = [134, 294, 504, 393];
    },
  ],
];
it.each(decorationCases)("keeps the original tip around %s", (_, change) => {
  const s = diagonalTip();
  change(s);
  s.prepare();
  expect(s.read(128, 286)).toBe(1);
  for (let y = 285; y <= 289; y++) expect(s.read(416 - y, y)).toBe(0);
});

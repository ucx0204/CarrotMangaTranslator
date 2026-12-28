import { expect, it, vi } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import { nativeKoharuTextInstance } from "../src/main/inpainting/koharuTypographyMask";
import type { SoundEdit } from "../src/main/inpainting/ideogramSoundScope";

const width = 240,
  height = 160;
const owner = { x: 36, y: 45, w: 168, h: 72 };
const pixel = (x: number, y: number) => y * width + x;
const inside = (x: number, y: number) => (y - owner.y) * owner.w + x - owner.x;
function paint(bitmap: Buffer, p: number, tone: number) {
  bitmap.fill(tone, 4 * p, 4 * p + 3);
}
function review() {
  const page = makePage(),
    block = page.blocks[0];
  page.width = width;
  page.height = height;
  page.inpaintedImagePath = "erased.png";
  page.inpaintMaskPath = "mask.png";
  page.maskProvenance = "actual-mask";
  block.textRole = "sound";
  block.sourceText = "トントン";
  block.bbox = pixelsToBbox({ x: 40, y: 50, w: 160, h: 60 }, width, height);
  block.renderBbox = { ...block.bbox };
  const region = {
    id: "fx",
    bbox: { ...block.bbox },
    detectorConfidence: 0.99,
    sourceDetectionIds: ["F001"],
  };
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [region],
    regionOverrides: [],
    manualRegions: [
      {
        id: "other",
        bbox: { x: 12, y: 15, w: 40, h: 45 },
        createdAt: page.createdAt,
        detectorConfidence: 1,
      },
    ],
    resolvedRegions: [
      { blockId: block.id, regionId: "fx", resolvedAt: page.createdAt },
    ],
  };
  return { page, block, region, review: page.soundEffectReview };
}

function traces() {
  const original = Buffer.alloc(width * height * 4, 255),
    base = Buffer.from(original),
    target = Buffer.from(original);
  const saved = new Uint8Array(width * height);
  const detection = makeFilledDetection("onomatopoeia", 1, [44, 58, 196, 104]);
  const logits = new Float32Array(width * height).fill(-12);
  detection.mask = { width, height, logits };
  for (let i = 0; i < owner.w * owner.h; i++)
    paint(
      target,
      pixel(owner.x + (i % owner.w), owner.y + Math.floor(i / owner.w)),
      249,
    );
  const strokes: number[] = [];
  function mark(x: number, y: number, w: number, h: number, retained = false) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const p = pixel(i, j);
        logits[p] = 12;
        paint(original, p, 18);
        if (retained) {
          strokes.push(p);
          paint(base, p, 18);
          paint(target, p, 25);
        } else saved[p] = 1;
      }
  }
  mark(54, 71, 19, 17);
  mark(128, 61, 19, 17);
  mark(98, 73, 7, 3, true);
  mark(102, 82, 10, 4, true);
  const edge = pixel(97, 73);
  for (const s of [original, base, target]) paint(s, edge, 173);
  return { original, base, target, strokes, edge, saved, detection, logits };
}
function fixture() {
  const state = review(),
    art = traces(),
    { page, block } = state;
  const { original, base, target, saved, detection } = art;
  const context = createEmptyPatternMaskContext(width, height);
  const core = nativeKoharuTextInstance(detection, page, "onomatopoeia");
  if (!core) throw new Error("Missing synthetic sound detection");
  const composite = {
    bounds: owner,
    data: new Uint8Array(owner.w * owner.h).fill(1),
  };
  const constraint = { bounds: owner, data: composite.data.slice() };
  context.inpaintCompositeMasks.push(composite);
  context.inpaintWindowMasks.push(core);
  context.inpaintWindowConstraints.push(constraint);
  context.inpaintWindowGroupIds.push([]);
  context.inpaintSpeechBubbleWindows.push(false);
  context.inpaintCompositeFeatherPx.push(10);
  context.validationWindowMasks.push(composite);
  context.validationBlockIds.push(block.id);
  const seg = {
    imageWidth: width,
    imageHeight: height,
    detections: [detection],
  };
  const options: SoundEdit["options"] = {
    blockIds: [block.id],
    typographySegmentation: seg,
    preserveExistingInpainting: true,
    inpaintingEngine: { model: "ideogram-4.6-q4" },
  };
  const getSize = vi.fn(() => ({ width, height }));
  const crop = vi.fn(() => {
    const bytes = Buffer.alloc(owner.w * owner.h * 4);
    for (let j = 0; j < owner.h; j++) {
      const k = 4 * pixel(owner.x, owner.y + j);
      original.copy(bytes, j * owner.w * 4, k, k + owner.w * 4);
    }
    return { toBitmap: () => bytes };
  });
  const loadPageImage = vi.fn(async () => ({ getSize, crop }));
  const loadMaskArtifact = vi.fn(async () => saved);
  const edit: SoundEdit = {
    page,
    options,
    loadPageImage,
    loadMaskArtifact,
    runner: { illustratedTitleOptions },
    working: {
      bitmap: base,
      width,
      height,
      assetPath: page.inpaintedImagePath,
    },
  };
  const run = () => pasteMeasuredPaper(context, target, width, edit);
  return {
    ...state,
    ...art,
    options,
    seg,
    context,
    core,
    composite,
    constraint,
    getSize,
    crop,
    loadPageImage,
    loadMaskArtifact,
    edit,
    run,
  };
}

it("finishes a residual kana on verified paper without replacing any neighbouring pixels", async () => {
  const s = fixture();
  const expected = Buffer.from(s.target),
    mask = s.context.pageMask.slice();
  const ink = s.core.data.slice(),
    ownership = s.composite.data.slice();
  s.options.protectedMask = mask.slice();
  s.options.protectedMask[pixel(170, 93)] = 1;
  s.saved[s.strokes[0]] = 1;
  for (const i of [...s.strokes, s.edge]) {
    paint(expected, i, 255);
    mask[i] = 1;
  }
  await s.run();
  expect(s.target.equals(expected)).toBe(true);
  expect(s.context.pageMask).toEqual(mask);
  expect(s.composite.data).toEqual(ownership);
  expect(s.core.data).toEqual(ink);
  expect(s.loadPageImage).toHaveBeenCalledTimes(1);
  expect(s.loadPageImage).toHaveBeenCalledWith(s.page.imagePath, undefined);
  expect(s.crop).toHaveBeenCalledWith({
    x: owner.x,
    y: owner.y,
    width: owner.w,
    height: owner.h,
  });
  expect(s.loadMaskArtifact).toHaveBeenCalledOnce();
});

type Scenario = ReturnType<typeof fixture>;
type Change = [string, (s: Scenario) => void];
const exclusions: Change[] = [
  [
    "an earlier review contract",
    (s) => {
      Object.assign(s.review, { contractVersion: 2 });
    },
  ],
  [
    "an adjacent detector review",
    (s) => {
      s.review.regions.push({
        ...s.region,
        id: "other",
        sourceDetectionIds: ["F002"],
      });
    },
  ],
  [
    "a nonuniform paper edge",
    (s) => {
      for (let y = 65; y < 94; y++)
        for (let x = 90; x < 120; x++) {
          const p = pixel(x, y);
          if (s.base[4 * p + 1] === 255)
            paint(s.base, p, 228 + ((x * x + y * 127 + x * y * 13) % 28));
        }
    },
  ],
  ["the first erase", (s) => (s.options.preserveExistingInpainting = false)],
  [
    "a different renderer",
    (s) => (s.options.inpaintingEngine = { model: "qwen-image-2.1" }),
  ],
  [
    "an unrelated saved image",
    (s) => (s.edit.working.assetPath = "another.png"),
  ],
  ["a drawn edit", (s) => (s.page.maskProvenance = "retouch-updated")],
  ["a workflow erasure", (s) => (s.options.workflowDialogueRunId = "workflow")],
  ["a single manual trim", (s) => (s.options.blockId = s.block.id)],
  ["an omitted block", (s) => (s.options.excludedBlockIds = [s.block.id])],
  ["two selections", (s) => (s.options.blockIds = [s.block.id, "other"])],
  ["a mismatched selection", (s) => (s.options.blockIds = ["other"])],
  [
    "a sibling window",
    (s) => s.context.inpaintCompositeMasks.push(s.composite),
  ],
  [
    "an unverified composite",
    (s) => (s.context.validationWindowMasks[0] = s.core),
  ],
  ["a bubble", (s) => (s.context.inpaintSpeechBubbleWindows[0] = true)],
  [
    "a source constraint",
    (s) =>
      (s.options.sourceEraseConstraintsByBlock = {
        [s.block.id]: s.constraint,
      }),
  ],
  [
    "a moved text box",
    (s) => (s.block.renderBbox = { ...s.block.bbox, x: 11 }),
  ],
  ["ordinary lettering", (s) => (s.block.textRole = "ordinary")],
  ["a nonrepeated effect", (s) => (s.block.sourceText = "カチカチッ")],
  ["a mismatched image size", (s) => s.seg.imageWidth++],
  ["an obsolete detection", (s) => (s.region.detectorConfidence -= 0.01)],
  ["a different detector id", (s) => (s.region.sourceDetectionIds = ["F003"])],
  ["two detectors", (s) => s.seg.detections.push({ ...s.detection })],
  ["a dismissed review", (s) => (s.review.dismissedRegionIds = [s.region.id])],
  [
    "an ambiguous review",
    (s) => s.review.resolvedRegions.push({ ...s.review.resolvedRegions[0] }),
  ],
  ["a merged review", (s) => s.region.sourceDetectionIds.push("F003")],
  [
    "a nearby source block",
    (s) => s.page.blocks.push({ ...s.block, id: "near" }),
  ],
  [
    "a nearby manual review",
    (s) => (s.review.manualRegions[0].bbox = { ...s.block.bbox }),
  ],
  [
    "a competing region",
    (s) => s.review.regions.push({ ...s.region, id: "other" }),
  ],
  [
    "a different block bound to the detector",
    (s) => {
      s.review.resolvedRegions.push({
        ...s.review.resolvedRegions[0],
        blockId: "other",
      });
    },
  ],
  [
    "a nearby override",
    (s) => {
      s.review.regionOverrides.push({
        regionId: "other",
        bbox: { ...s.block.bbox },
        updatedAt: s.page.createdAt,
      });
    },
  ],
  [
    "a missing constraint",
    (s) => (s.context.inpaintWindowConstraints[0] = null),
  ],
  ["a trimmed constraint", (s) => (s.constraint.data[inside(98, 73)] = 0)],
  ["masked detector ink", (s) => (s.composite.data[inside(98, 73)] = 0)],
  ["an unowned edge", (s) => (s.composite.data[inside(97, 73)] = 0)],
  ["a changed detector", (s) => (s.logits[pixel(98, 73)] = -12)],
  [
    "a protected edge",
    (s) => {
      s.options.protectedMask = new Uint8Array(width * height);
      s.options.protectedMask[s.edge] = 1;
    },
  ],
  ["coloured lettering", (s) => (s.base[4 * s.strokes[0]] = 220)],
  ["transparent paper", (s) => (s.base[4 * s.edge + 3] = 0)],
  ["an unrelated hairline", (s) => paint(s.base, pixel(96, 73), 30)],
  ["a shaded margin", (s) => paint(s.base, pixel(92, 73), 190)],
  ["a newly generated margin", (s) => paint(s.target, pixel(92, 73), 80)],
  ["an intact original", (s) => s.original.copy(s.base)],
  ["a failed model with no changes", (s) => s.base.copy(s.target)],
  [
    "an already clean result",
    (s) => {
      for (const p of s.strokes) paint(s.target, p, 255);
    },
  ],
  [
    "a single stroke",
    (s) => {
      for (const p of s.strokes.slice(0, 21)) paint(s.base, p, 255);
    },
  ],
  [
    "a rejected composite",
    (s) => {
      for (let x = 40; x < 200; x++)
        for (let y = 50; y < 106; y++)
          if (x < 85 || x > 122) paint(s.target, pixel(x, y), 0);
    },
  ],
  [
    "an unavailable selection mask",
    (s) => {
      delete s.page.inpaintMaskPath;
    },
  ],
];
async function unchanged(s: Scenario) {
  const before = Buffer.from(s.target),
    mask = Buffer.from(s.context.pageMask);
  await s.run();
  expect(s.target.equals(before)).toBe(true);
  expect(mask.equals(s.context.pageMask)).toBe(true);
}
it.each(exclusions)(
  "keeps the accepted output and skips source decoding for %s",
  async (_, change) => {
    const s = fixture();
    change(s);
    await unchanged(s);
    expect(s.loadPageImage).not.toHaveBeenCalled();
  },
);
const stale: Change[] = [
  [
    "a scan with just one matching half",
    (s) => {
      for (let y = 60; y < 100; y++)
        for (let x = 125; x < 190; x++) paint(s.original, pixel(x, y), 255);
      for (let y = 71; y < 74; y++)
        for (let x = 128; x < 147; x++) paint(s.original, pixel(x, y), 20);
    },
  ],
  [
    "a stroke added after the scan",
    (s) => paint(s.original, s.strokes[0], 255),
  ],
  ["a new mark in the paper", (s) => paint(s.original, s.edge, 255)],
  ["no previous glyph coverage", (s) => s.base.copy(s.original)],
  ["a missing saved footprint", (s) => s.saved.fill(0)],
  [
    "a resized source",
    (s) => s.getSize.mockReturnValue({ width: width + 1, height }),
  ],
  [
    "a cropped scan with missing bytes",
    (s) => s.crop.mockReturnValue({ toBitmap: () => Buffer.alloc(0) }),
  ],
  [
    "an unavailable original",
    (s) => s.loadPageImage.mockRejectedValue(new Error("Missing image")),
  ],
  [
    "an unreadable mask",
    (s) => s.loadMaskArtifact.mockRejectedValue(new Error("Missing mask")),
  ],
];
it.each(stale)(
  "declines %s even when the model leaves two dark marks",
  async (_, change) => {
    const s = fixture();
    change(s);
    await unchanged(s);
    expect(s.loadMaskArtifact).toHaveBeenCalledOnce();
  },
);
it("propagates cancellation while opening the previous mask and leaves the result untouched", async () => {
  const s = fixture(),
    controller = new AbortController();
  const before = Buffer.from(s.target);
  s.options.signal = controller.signal;
  s.loadMaskArtifact.mockImplementationOnce(async () => {
    controller.abort();
    return s.saved;
  });
  await expect(s.run()).rejects.toMatchObject({ name: "AbortError" });
  expect(s.target.equals(before)).toBe(true);
  expect(s.loadPageImage).not.toHaveBeenCalled();
});

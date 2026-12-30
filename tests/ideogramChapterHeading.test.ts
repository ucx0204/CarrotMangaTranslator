import { expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import {
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import type { SoundEdit } from "../src/main/inpainting/ideogramSoundScope";

const width = 384,
  height = 176;
const at = (x: number, y: number) => y * width + x;
function pageFrame() {
  const page = makePage(),
    b = page.blocks[0];
  page.width = width;
  page.height = height;
  page.blocks = [b];
  b.textRole = "sound";
  b.sourceDirection = "horizontal";
  b.sourceText = "[原作]第７話 山本 [漫画] 田中";
  b.translatedText = "제7화 원작 야마모토 작화 다나카";
  b.bbox = { x: 0, y: 0, w: 1000, h: 1000 };
  b.bboxSpace = "normalized_1000";
  b.renderBbox = { ...b.bbox };
  b.renderBboxSpace = "normalized_1000";
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "title",
        bbox: b.bbox,
        createdAt: page.createdAt,
        detectorConfidence: 1,
      },
    ],
    resolvedRegions: [
      { blockId: b.id, regionId: "title", resolvedAt: page.createdAt },
    ],
  };
  return { page, b };
}
function scene() {
  const raw = Buffer.alloc(width * height * 4, 255),
    target = Buffer.from(raw),
    old = Buffer.from(raw),
    saved = new Uint8Array(width * height);
  function mark(
    x: number,
    y: number,
    w: number,
    h: number,
    keep: (x: number, y: number) => boolean,
  ) {
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        if (i > 3 && j > 3 && j < h - 4) continue;
        const k = at(i + x, j + y);
        raw.fill(5, k * 4, k * 4 + 3);
        if (keep(i, j)) {
          target.fill(5, k * 4, k * 4 + 3);
          old.fill(5, k * 4, k * 4 + 3);
        } else saved[k] = 1;
      }
  }
  mark(8, 35, 32, 32, () => true);
  mark(53, 8, 48, 83, () => true);
  mark(125, 35, 32, 32, () => false);
  mark(202, 23, 23, 22, () => false);
  mark(322, 33, 30, 26, (x) => x > 344 - 322);
  mark(322, 92, 30, 26, (x) => x > 344 - 322);
  mark(249, 138, 110, 1, () => true);
  return { raw, target, old, saved };
}
function instance(previous = true) {
  const { page, b } = pageFrame(),
    p = scene();
  const owner = {
    bounds: { x: 116, y: 3, w: 227, h: 126 },
    data: new Uint8Array(227 * 126).fill(1),
  };
  const c = createEmptyPatternMaskContext(width, height);
  c.inpaintCompositeMasks = [owner];
  c.inpaintWindowMasks = [owner];
  c.inpaintWindowConstraints = [owner];
  c.inpaintWindowGroupIds = [[]];
  c.inpaintSpeechBubbleWindows = [false];
  c.inpaintCompositeFeatherPx = [10];
  c.validationBlockIds = [b.id];
  c.validationWindowMasks = [owner];
  c.coverChecks = new Map([[b.id, { ink: owner, protectedOnly: true }]]);
  if (previous) {
    page.inpaintedImagePath = "prior.png";
    page.inpaintMaskPath = "prior-mask.png";
    page.maskProvenance = "actual-mask";
  }
  const d = makeFilledDetection("text", 1, [116, 3, 343, 129]);
  const edit: SoundEdit = {
    page,
    options: {
      blockIds: [b.id],
      inpaintingEngine: { model: "ideogram-4.6-q4" },
      typographySegmentation: {
        imageWidth: width,
        imageHeight: height,
        detections: [d],
      },
      preserveExistingInpainting: true,
    },
    working: {
      bitmap: previous ? p.old : p.raw,
      width,
      height,
      assetPath: page.inpaintedImagePath ?? page.imagePath,
    },
    loadMaskArtifact: async () => p.saved,
    loadPageImage: async () => ({
      getSize: () => ({ width, height }),
      crop: () => ({ toBitmap: () => p.raw }),
    }),
    runner: { illustratedTitleOptions },
  };
  const run = () => pasteMeasuredPaper(c, p.target, width, edit);
  return { ...p, page, b, c, edit, d, run };
}
it.each([true, false])(
  "recovers the missing chapter prefix and clipped credit ends without touching the rule (prior %s)",
  async (prev) => {
    const s = instance(prev),
      origin = Buffer.from(s.raw);
    await s.run();
    expect(s.raw.equals(origin)).toBe(true);
    expect(s.target[4 * at(53, 41)]).toBe(255);
    expect(s.target[4 * at(8, 52)]).toBe(255);
    expect(s.c.pageMask[at(53, 41)]).toBe(1);
    expect(s.target[4 * at(348, 33)]).toBe(255);
    expect(s.target[4 * at(348, 92)]).toBe(255);
    expect(s.target[4 * at(348, 138)]).toBe(5);
    expect(s.c.pageMask[at(348, 138)]).toBe(0);
    if (prev)
      expect(s.saved.some((v, i) => !!(v && s.c.pageMask[i]))).toBe(false);
  },
);
type State = ReturnType<typeof instance>;
it.each([
  ["wrong reading", (s: State) => (s.b.sourceText = "第1話 見出しのみ")],
  [
    "neighbor",
    (s: State) => s.page.blocks.push({ ...s.b, id: "protected-neighbor" }),
  ],
  ["no earlier mask", (s: State) => delete s.edit.loadMaskArtifact],
  ["mask collision", (s: State) => (s.saved[at(53, 9)] = 1)],
  [
    "stale source",
    (s: State) => s.raw.fill(123, 4 * at(53, 12), 4 * at(53, 12) + 3),
  ],
  [
    "no character inside detection",
    (s: State) => s.raw.fill(255, 4 * at(125, 32), 4 * at(160, 68)),
  ],
  ["missing selection", (s: State) => delete s.page.soundEffectReview],
  [
    "damaged mask",
    (s: State) => (s.edit.loadMaskArtifact = async () => new Uint8Array(1)),
  ],
  [
    "unavailable scan",
    (s: State) =>
      (s.edit.loadPageImage = async () => {
        throw new Error("missing");
      }),
  ],
  [
    "unrelated drawing",
    (s: State) => s.raw.fill(69, 4 * at(105, 25), 4 * at(109, 25)),
  ],
  [
    "manual protection",
    (s: State) => {
      s.edit.options.protectedMask = s.saved.slice();
      s.edit.options.protectedMask[at(53, 10)] = 1;
    },
  ],
] as [string, (s: State) => unknown][])(
  "leaves earlier pixels untouched for %s",
  async (_, change) => {
    const s = instance();
    change(s);
    const target = Buffer.from(s.target);
    await s.run();
    expect(s.target.equals(target)).toBe(true);
    expect(s.c.pageMask.some(Boolean)).toBe(false);
  },
);

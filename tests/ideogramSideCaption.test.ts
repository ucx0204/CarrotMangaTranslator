import { expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../src/shared/pageWorkflowPolicy";
import { type MangaPage } from "../src/shared/libraryTypes";
import {
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import {
  bboxToPixelRect,
  rectsTouchOrOverlap,
} from "../src/main/inpainting/maskGeometry";
import { preserveCrossingStripe } from "../src/main/inpainting/ideogramCrossingStripe";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import { type SoundEdit } from "../src/main/inpainting/ideogramSoundScope";

const width = 720,
  height = 320;
const frame = { x: 154, y: 70, w: 412, h: 180 };
const grey = [36, 36, 36, 255],
  ink = [246, 246, 246, 255],
  title = [227, 112, 21, 255];
const empty = [61, 61, 61, 255];
function manualPage() {
  const page = makePage();
  page.width = width;
  page.height = height;
  const b = page.blocks[0];
  b.rotationDeg = 0;
  b.textRole = "sound";
  b.bbox = pixelsToBbox({ ...frame, w: frame.w + 0.2 }, width, height);
  const word: MangaPage["blocks"][number] = {
    ...b,
    id: "scan",
    translatedText: "",
    textRole: "ordinary",
    textDisplayMode: "translation-only",
    bbox: pixelsToBbox({ x: 84, y: 12, w: 48, h: 28 }, width, height),
  };
  word.workflowOrigin = {
    geometryKey: workflowRegionKey(page, word),
    initialFontSize: word.fontSizePx,
    initialFontStyle: { textColor: word.textColor },
  };
  page.blocks = [word, b];
  const stage = (kind: "detect" | "ocr", blocks: MangaPage["blocks"]) =>
    workflowStageKey({ ...page, blocks }, kind);
  page.pageWorkflow = {
    runId: "read",
    planKey: "scan",
    stages: ["detect", "ocr"],
    findings: [],
    steps: {
      detect: {
        status: "completed",
        inputKey: stage("detect", []),
        outputKey: stage("detect", [word]),
      },
      ocr: {
        status: "completed",
        inputKey: stage("ocr", [{ ...word, sourceText: "" }]),
        outputKey: stage("ocr", [word]),
      },
    },
  };
  const review: NonNullable<MangaPage["soundEffectReview"]> = {
    producer: "hayai-regions-v1",
    contractVersion: 3,
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "added",
        bbox: { ...b.bbox },
        detectorConfidence: 1,
        createdAt: page.createdAt,
      },
    ],
    resolvedRegions: [
      { regionId: "added", blockId: b.id, resolvedAt: page.createdAt },
    ],
  };
  page.soundEffectReview = review;
  return { page, b, word, review };
}
// Draw a forked stroke just inside the edge and two short companion
// strokes immediately outside, followed by a row of hollow glyphs.
function draw(source: Buffer, sign: number) {
  const edge = sign > 0 ? frame.x + frame.w : frame.x - 1;
  const pos = (x: number, y: number) =>
    width * (frame.y + 72 + y) + edge + sign * x;
  const paint = (
    x: number,
    y: number,
    w: number,
    h: number,
    color = ink,
    dst = source,
  ) => {
    for (let i = 0; i < w; i++)
      for (let j = 0; j < h; j++) dst.set(color, 4 * pos(x + i, y + j));
  };
  for (const x of [-55, -37]) paint(x, -24, 14, 72, title);
  paint(-11, 0, 3, 24);
  paint(-6, 12, 1, 7);
  paint(-8, 17, 3, 4);
  paint(0, 4, 12, 4);
  paint(1, 16, 12, 4);
  for (const x of [17, 37, 58]) {
    paint(x, 2, 15, 20);
    paint(x + 3, 5, 9, 14, grey);
  }
  return { pos, paint };
}
function fixture(sign = 1) {
  const q = manualPage(),
    { page, b } = q;
  const source = Buffer.alloc(width * height * 4, Buffer.from(grey));
  const result = Buffer.alloc(source.length, Buffer.from(empty));
  const { pos, paint } = draw(source, sign);
  const bounds = bboxToPixelRect(b.bbox, page);
  const owner = { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(1) };
  const c = createEmptyPatternMaskContext(width, height);
  c.pageMask.fill(1);
  c.validationBlockIds = [b.id];
  c.validationWindowMasks = [owner];
  c.inpaintCompositeMasks = [owner];
  c.inpaintWindowMasks = [owner];
  c.inpaintWindowConstraints = [owner];
  c.inpaintWindowGroupIds = [[]];
  c.inpaintSpeechBubbleWindows = [false];
  c.inpaintCompositeFeatherPx = [0];
  const seg = {
    imageWidth: width,
    imageHeight: height,
    detections: [makeFilledDetection("text", 0, [84, 12, 132, 40])],
  };
  const edit: SoundEdit = {
    page,
    working: { bitmap: source, width, height },
    runner: { illustratedTitleOptions },
    options: {
      blockId: b.id,
      typographySegmentation: seg,
      inpaintingEngine: {
        model: sign > 0 ? "ideogram-4.6-q4" : "ideogram-4.6-q8",
      },
    },
  };
  const run = () => pasteMeasuredPaper(c, result, width, edit);
  return { ...q, source, result, pos, paint, owner, c, seg, edit, run };
}
it.each([-1, 1])(
  "restores exactly one printed stroke and its rim towards side %i",
  (side) => {
    const { source, result, c, owner, run, pos, b, page } = fixture(side);
    expect(bboxToPixelRect(b.bbox, page, "center")).toEqual(frame);
    expect(owner.bounds.w).toBe(frame.w + 1);
    const original = Buffer.from(source);
    const expected = Buffer.from(source);
    const mask = new Uint8Array(width * height);
    for (let j = 0; j < frame.h; j++) {
      const start = (frame.y + j) * width + frame.x;
      expected.fill(Buffer.from(empty), 4 * start, 4 * (start + frame.w));
      mask.fill(1, start, start + frame.w);
    }
    for (let y = 0; y < 24; y++)
      for (let x = -11; x <= -6; x++) {
        if (source[4 * pos(x, y)] !== 246) continue;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const n = pos(x + dx, y + dy);
            source.copy(expected, 4 * n, 4 * n, 4 * n + 4);
            mask[n] = 0;
          }
      }
    run();
    expect(result[4 * pos(-10, 2)]).toBe(246);
    expect(result[4 * pos(-43, 2)]).toBe(61);
    expect(result.equals(expected)).toBe(true);
    expect(Buffer.from(c.pageMask).equals(mask)).toBe(true);
    expect(owner.data.every((v) => v === 1)).toBe(true);
    expect(source.equals(original)).toBe(true);
  },
);
type Fixture = ReturnType<typeof fixture>;
function unchanged(cases: Record<string, (f: Fixture) => void>) {
  for (const [name, alter] of Object.entries(cases)) {
    const f = fixture(),
      { result, c, pos, run } = f;
    alter(f);
    const n = pos(-10, 2),
      prior = result.readUInt32LE(4 * n),
      claim = c.pageMask[n];
    run();
    expect(result.readUInt32LE(4 * n), name).toBe(prior);
    expect(c.pageMask[n], name).toBe(claim);
  }
}
it("leaves automatic, ambiguous, edited or constrained selections to the normal eraser", () => {
  unchanged({
    automatic: ({ review }) => {
      review.regions = [review.manualRegions[0]];
      review.manualRegions = [];
    },
    absent: ({ page }) => {
      page.soundEffectReview = undefined;
    },
    another: ({ review }) =>
      review.manualRegions.push({ ...review.manualRegions[0], id: "other" }),
    override: ({ review, page, b }) =>
      review.regionOverrides.push({
        regionId: "added",
        bbox: b.bbox,
        updatedAt: page.createdAt,
      }),
    moved: ({ b }) => (b.bbox.x += 0.001),
    changedPage: ({ word }) => word.bbox.x++,
    stale: ({ page }) => (page.pageWorkflow = undefined),
    differentStatus: ({ page }) => (page.analysisStatus = "completed"),
    prior: ({ page }) => (page.inpaintedImagePath = "previous"),
    rotated: ({ b }) => (b.rotationDeg = 15),
    vertical: ({ b }) => (b.sourceDirection = "vertical"),
    localized: ({ b }) => (b.renderDirection = "vertical"),
    layout: ({ b }) => (b.renderBbox = b.bbox),
    empty: ({ b }) => (b.translatedText = " "),
    changed: ({ b }) => (b.reviewNote = "changed"),
    batch: ({ edit, b }) => (edit.options.blockIds = [b.id, "other"]),
    wrongBlock: ({ edit }) => (edit.options.blockId = "other"),
    excluded: ({ edit }) => (edit.options.excludedBlockIds = ["other"]),
    foreign: ({ seg }) => seg.imageHeight++,
    hit: ({ seg }) => (seg.detections[0].box = [410, 90, 510, 122]),
    cover: ({ c }) => (c.coverChecks = new Map()),
    group: ({ c }) => (c.inpaintWindowGroupIds = [["group"]]),
    hint: ({ edit }) =>
      (edit.runner = {
        illustratedTitleOptions: () => ({ illustratedTitleWindows: ["brush"] }),
      }),
    window: ({ c, owner }) => (c.inpaintWindowMasks = [{ ...owner }]),
    hard: ({ c, owner }) => (c.inpaintWindowConstraints = [{ ...owner }]),
    validation: ({ c, owner }) => (c.validationWindowMasks = [{ ...owner }]),
    feather: ({ c }) => (c.inpaintCompositeFeatherPx = [2]),
    speech: ({ c }) => (c.inpaintSpeechBubbleWindows = [true]),
    partial: ({ owner }) => (owner.data[0] = 0),
    shortened: ({ owner }) => (owner.data = owner.data.slice(1)),
    unmasked: ({ c, pos }) => (c.pageMask[pos(-11, 0)] = 0),
    shifted: ({ owner }) => owner.bounds.x++,
    nearPageEdge: ({ b, page, review, owner }) => {
      b.bbox = pixelsToBbox({ ...frame, x: 254 }, width, height);
      review.manualRegions[0].bbox = { ...b.bbox };
      const bounds = bboxToPixelRect(b.bbox, page);
      owner.bounds = bounds;
      owner.data = new Uint8Array(bounds.w * bounds.h).fill(1);
    },
    explicitPair: ({ page, b, c, owner }) => {
      const second = {
        ...b,
        id: "second",
        bbox: pixelsToBbox({ x: 20, y: 70, w: 30, h: 24 }, width, height),
      };
      page.blocks.push(second);
      c.validationBlockIds.push(second.id);
      c.inpaintCompositeMasks.push(owner);
      c.validationWindowMasks.push(owner);
      c.inpaintWindowGroupIds.push([]);
    },
  });
});
it("requires a separate colored title, a lost forked stroke and an aligned continuation", () => {
  unchanged({
    brackets: ({ paint }) => {
      paint(-8, 0, 3, 24, grey);
      paint(-8, 0, 3, 2);
      paint(-8, 22, 3, 2);
    },
    bar: ({ paint }) => paint(-11, 0, 6, 24),
    whiteTitle: ({ paint }) => paint(-55, -24, 32, 72),
    barePlate: ({ paint }) => paint(-59, -24, 46, 72, title),
    missingHeading: ({ paint }) => paint(-59, -24, 46, 72, grey),
    untouchedTitle: ({ paint, result }) =>
      paint(-59, -24, 46, 72, title, result),
    glare: ({ paint }) => paint(-13, -2, 10, 28, [151, 151, 151, 255]),
    colored: ({ paint }) => paint(-12, 1, 1, 15, title),
    touching: ({ paint }) => paint(-13, 4, 1, 2, [172, 172, 172, 255]),
    partialLoss: ({ paint, result }) => paint(-11, 5, 3, 12, ink, result),
    transparentSource: ({ source, pos }) => (source[pos(-11, 2) * 4 + 3] = 0),
    transparentTitle: ({ source, pos }) => (source[pos(-43, 2) * 4 + 3] = 254),
    transparentOutput: ({ result, pos }) => (result[pos(-5, 0) * 4 + 3] = 253),
    hidden: ({ paint }) => paint(0, 0, 90, 28, grey),
    occlusion: ({ paint }) => paint(0, 0, 15, 12, grey),
    gap: ({ paint }) => paint(16, 0, 18, 24, grey),
    wrongHeight: ({ paint }) => paint(17, -14, 5, 22),
    clippedAgain: ({ paint }) => paint(-2, 4, 3, 3),
    tooShort: ({ paint }) => paint(57, 0, 20, 24, grey),
    noInk: ({ paint }) => paint(37, 2, 15, 20, [206, 206, 206, 255]),
    dimStroke: ({ paint }) => paint(-11, 0, 3, 24, [201, 201, 201, 255]),
    ambiguous: ({ source }) => draw(source, -1),
    crowded: ({ paint }) => {
      for (let j = 0; j < 7; j++)
        for (let i = 0; i < 10; i++) paint(i * 8, -62 + j * 7, 4, 4);
    },
  });
});

// The detector stops just short of two small, staggered voiced strokes.
// Only their continuous outer edge belongs to the additional saved mask.
function rimScene(dx = 0, dy = 0, move = 0) {
  const { page, b, review } = manualPage();
  const box = { x: 250, y: 52, w: 120, h: 224 };
  const call = createEmptyPatternMaskContext(width, height);
  b.bbox = pixelsToBbox(box, width, height);
  review.manualRegions[0].bbox = { ...b.bbox };
  b.sourceText = "ガガ";
  b.translatedText = "두근";
  b.sourceDirection = "vertical";
  const sample = Buffer.alloc(width * height * 4, 28);
  for (let i = 3; i < sample.length; i += 4) sample[i] = 255;
  const target = Buffer.from(sample);
  const data = new Uint8Array(box.w * box.h);
  const at = (x: number, y: number) =>
    box.x + dx + x + (box.y + dy + y) * width;
  const set = (x: number, y: number, v: number, t = v) => {
    const i = 4 * at(x, y);
    sample.fill(v, i, i + 3);
    target.fill(t, i, i + 3);
  };
  const pen = (
    x: number,
    y: number,
    w: number,
    h: number,
    v: number,
    t = v,
  ) => {
    for (let u = x; u < x + w; u++)
      for (let j = y; j < y + h; j++) set(u, j, v, t);
  };
  const draw = (x: number, y: number, w: number, h: number, bar = false) => {
    for (let u = 0; u < w; u++)
      for (let v = 0; v < h; v++) {
        const i = at(x + u, y + v);
        data[x + u + dx + (y + v + dy) * box.w] = 1;
        call.pageMask[i] = 1;
        const lip = bar ? v <= 1 : Math.min(u, w - 1 - u, v, h - 1 - v) < 4;
        set(x + u, y + v, lip ? 244 : 12, 58);
      }
  };
  draw(15, 40, 80, 63);
  draw(15, 122, 80, 94);
  draw(42 + move, 18, 14, 22, true);
  draw(61 + move, 9, 14, 31, true);
  pen(42 + move, 17, 14, 1, 244);
  pen(42 + move, 16, 14, 1, 200);
  pen(61 + move, 8, 14, 1, 85);
  const owner = { bounds: box, data };
  const contextual: {
    bounds: typeof box;
    data: Uint8Array;
    label: "onomatopoeia";
  } = {
    bounds: { ...box },
    data: data.slice(),
    label: "onomatopoeia" as const,
  };
  call.inpaintWindowMasks = [owner];
  call.validationWindowMasks = [owner];
  call.inpaintCompositeMasks = [owner];
  call.inpaintWindowConstraints = [owner];
  call.inpaintWindowGroupIds = [[]];
  call.inpaintCompositeFeatherPx = [0];
  call.inpaintSpeechBubbleWindows = [false];
  call.validationBlockIds = [b.id];
  const detected = [makeFilledDetection("panel", 0, [0, 0, width, height])];
  const edit: SoundEdit = {
    page,
    working: { width, height, bitmap: sample },
    runner: { illustratedTitleOptions },
    options: {
      blockId: b.id,
      typographySegmentation: {
        imageWidth: width,
        imageHeight: height,
        detections: detected,
        contextualText: new Map([[b.id, contextual]]),
      },
      inpaintingEngine: { model: "ideogram-4.6-q4" },
    },
  };
  const run = () => pasteMeasuredPaper(call, target, width, edit);
  return {
    call,
    b,
    page,
    review,
    edit,
    sample,
    target,
    owner,
    contextual,
    detected,
    pen,
    at,
    draw,
    run,
  };
}
type RimCase = ReturnType<typeof rimScene>;
it.each([
  [0, 0],
  [4, 3],
  [-4, -2],
])("records both thin cap corrections translated by %i,%i", async (dx, dy) => {
  const s = rimScene(dx, dy);
  if (dx < 0) s.edit.options.inpaintingEngine = { model: "ideogram-4.6-q8" };
  const before = Buffer.from(s.target),
    source = Buffer.from(s.sample),
    mask = s.call.pageMask.slice(),
    owner = s.owner.data.slice();
  await s.run();
  const expected = new Set<number>();
  for (let x = 0; x < 14; x++)
    for (const [u, v] of [
      [42, 16],
      [42, 17],
      [61, 8],
    ])
      expected.add(s.at(u + x, v));
  let mismatch = 0;
  for (let i = 0; i < mask.length; i++) {
    const changed = s.target.readUInt32LE(4 * i) !== before.readUInt32LE(4 * i);
    const added = !!s.call.pageMask[i] && !mask[i];
    mismatch += Number(
      changed !== expected.has(i) ||
        changed !== added ||
        (!!mask[i] && !s.call.pageMask[i]),
    );
  }
  expect(mismatch).toBe(0);
  expect(s.target[4 * s.at(43, 16)]).toBe(38);
  expect(s.target[4 * s.at(62, 8)]).toBe(43);
  expect(source.equals(s.sample)).toBe(true);
  expect(
    owner.every((v, k) => s.owner.data[k] === v && s.contextual.data[k] === v),
  ).toBe(true);
});
const interruptedRims: [string, (s: RimCase) => void][] = [
  ["no voice mark", (s) => (s.b.sourceText = "カカ")],
  ["source changed", (s) => (s.b.sourceText = "ガカ")],
  ["hidden waterline", (s) => s.pen(38, 17, 4, 1, 246)],
  ["second-row highlight", (s) => s.pen(38, 16, 4, 1, 240)],
  ["double-row highlight", (s) => s.pen(38, 16, 4, 2, 240)],
  [
    "parallel highlights",
    (s) => {
      s.pen(38, 15, 4, 1, 241);
      s.pen(38, 17, 4, 1, 215);
    },
  ],
  ["background crossing from right", (s) => s.pen(75, 8, 6, 1, 239)],
  ["unapproved target", (s) => (s.b.inpaintExcluded = true)],
  ["partial owner", (s) => (s.call.pageMask[s.at(44, 18)] = 0)],
  [
    "untrusted neighboring text",
    (s) => s.detected.push(makeFilledDetection("text", 1, [280, 65, 300, 72])),
  ],
  ["wrong label", (s) => s.contextual.bounds.x++],
  ["already edited", (s) => s.pen(44, 16, 2, 1, 200, 140)],
  [
    "one point",
    (s) => {
      s.pen(42, 16, 14, 2, 28);
      s.pen(49, 17, 1, 1, 248);
    },
  ],
  [
    "short dashes",
    (s) => {
      s.pen(42, 16, 14, 2, 28);
      for (let x = 42; x < 54; x += 3) s.pen(x, 17, 2, 1, 245);
    },
  ],
  ["intact model stroke", (s) => s.pen(61, 11, 14, 26, 18)],
  [
    "third head",
    (s) => {
      s.draw(23, 18, 12, 22, true);
      s.contextual.data.set(s.owner.data);
    },
  ],
  [
    "columns too close",
    (s) => {
      s.draw(56, 18, 4, 22, true);
      s.contextual.data.set(s.owner.data);
    },
  ],
  ["uneven heads", (s) => s.pen(44, 18, 3, 5, 247, 58)],
  ["wide pale shoulder", (s) => s.pen(61, 9, 14, 4, 239, 58)],
  [
    "midtone next to isolated specular ink",
    (s) => s.pen(61, 9, 14, 1, 213, 58),
  ],
  ["one weak shoulder", (s) => s.pen(61, 8, 14, 3, 113, 113)],
  ["two bright spots separated", (s) => s.pen(62, 8, 10, 1, 41)],
  ["standing plate", (s) => s.pen(42, 12, 14, 5, 244)],
  ["open stroke", (s) => s.pen(61, 12, 14, 24, 220, 141)],
];
it.each(interruptedRims)(
  "preserves all existing ownership on %s",
  async (_, change) => {
    const s = rimScene();
    change(s);
    const before = Buffer.from(s.target),
      mask = s.call.pageMask.slice();
    await s.run();
    expect(before.equals(s.target)).toBe(true);
    expect(mask.every((v, k) => s.call.pageMask[k] === v)).toBe(true);
  },
);

it("keeps both corrections inside a component touching the left limit", async () => {
  const s = rimScene(0, 0, -27);
  await s.run();
  expect(s.call.pageMask[s.at(15, 16)]).toBe(1);
  expect(s.call.pageMask[s.at(14, 16)]).toBe(0);
});
it.each(["missing local detection", "shared mask bytes"])(
  "checks %s before extending the rim",
  (problem) => {
    const s = rimScene();
    if (problem === "shared mask bytes") {
      const arr = s.call.pageMask.subarray(0, s.contextual.data.length);
      arr.set(s.contextual.data);
      s.contextual.data = arr;
    } else if (s.edit.options.typographySegmentation) {
      s.edit.options.typographySegmentation = {
        ...s.edit.options.typographySegmentation,
        contextualText: undefined,
      };
    }
    const out = Buffer.from(s.target),
      mask = s.call.pageMask.slice();
    preserveCrossingStripe(
      {
        box: s.owner.bounds,
        width,
        height,
        mask: s.call.pageMask,
        source: s.sample,
        result: s.target,
      },
      s.owner,
      s.page,
      s.b,
      s.edit.options,
      { bboxToPixelRect, rectsTouchOrOverlap },
    );
    expect(s.target.equals(out)).toBe(true);
    expect(mask.every((v, k) => s.call.pageMask[k] === v)).toBe(true);
  },
);

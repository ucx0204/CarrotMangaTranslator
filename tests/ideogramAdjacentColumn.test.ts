import { expect, it } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import type { MangaPage } from "../src/shared/libraryTypes";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../src/shared/pageWorkflowPolicy";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import type { SoundEdit } from "../src/main/inpainting/ideogramSoundScope";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";

const width = 320,
  height = 300;
const box = { x: 140, y: 42, w: 72, h: 168 };
const baseline = box;
const frame = (rect: typeof box) => pixelsToBbox(rect, width, height);
function scanned() {
  const page = makePage();
  page.width = width;
  page.height = height;
  const b = page.blocks[0];
  Object.assign(b, {
    bbox: frame({ x: 12, y: 20, w: 52, h: 25 }),
    textRole: "ordinary",
    translatedText: "",
    textDisplayMode: "translation-only",
  });
  b.workflowOrigin = {
    geometryKey: workflowRegionKey(page, b),
    initialFontSize: b.fontSizePx,
    initialFontStyle: { textColor: b.textColor },
  };
  function receipt(stage: "detect" | "ocr", blocks: MangaPage["blocks"]) {
    return {
      status: "completed" as const,
      inputKey: workflowStageKey({ ...page, blocks }, stage),
      outputKey: workflowStageKey(page, stage),
    };
  }
  page.pageWorkflow = {
    runId: "scan",
    planKey: "type",
    findings: [],
    stages: ["detect", "ocr"],
    steps: {
      detect: receipt("detect", []),
      ocr: receipt("ocr", [{ ...b, sourceText: "" }]),
    },
  };
  return page;
}
function reviewPage(box: typeof baseline) {
  const page = scanned();
  const b: MangaPage["blocks"][number] = {
    ...makePage().blocks[0],
    id: "local",
    textRole: "sound" as const,
    sourceText: "話をしてる？",
    translatedText: "말하는 중?",
    bbox: frame(box),
    sourceDirection: "vertical" as const,
  };
  page.blocks.push(b);
  const manual = {
    id: "m",
    bbox: { ...b.bbox },
    detectorConfidence: 1 as const,
    createdAt: page.createdAt,
  };
  const review: NonNullable<MangaPage["soundEffectReview"]> = {
    producer: "hayai-regions-v1",
    contractVersion: 3,
    manualRegions: [manual],
    regions: [],
    regionOverrides: [],
    resolvedRegions: [
      { blockId: b.id, regionId: manual.id, resolvedAt: page.updatedAt },
    ],
  };
  page.soundEffectReview = review;
  return { page, b, manual, review };
}
// The same diagonal lettering can lean over either corner. Three joined
// bars distinguish its neighbor from a plain square, dot or border.
function artwork(reverse: boolean, box: typeof baseline) {
  const source = Buffer.alloc(width * height * 4, 255);
  const at = (x: number, y: number) =>
    (box.y + y) * width + box.x + (reverse ? box.w - 1 - x : x);
  function pen(x: number, y: number, w: number, h: number, color = 20) {
    for (let u = x; u < x + w; u++)
      for (let v = y; v < y + h; v++) {
        if (box.x + u >= width || box.y + v >= height) continue;
        const p = at(u, v) * 4;
        source.fill(color, p, p + 3);
      }
  }
  function bars(x: number, y: number, n: number, t: number) {
    for (const a of [0, Math.floor((n - t) / 2), n - t]) {
      pen(x + a, y, t, n);
      pen(x, y + a, n, t);
    }
  }
  bars(8, 4, 22, 3);
  for (let i = 0; i < 4; i++) bars(16 + 8 * i, 33 + 28 * i, 17, 3);
  pen(47, 140, 15, 5);
  pen(52, 144, 5, 7);
  pen(54, 153, 4, 4);
  bars(2, 129, 25, 4);
  bars(6, 159, 25, 4);
  bars(4, 188, 20, 3);
  pen(63, 160, 26, 26);
  return { source, pen, at, bars };
}
function setup(reverse = false, box = baseline) {
  const info = reviewPage(box),
    { page, b } = info;
  const ctx = createEmptyPatternMaskContext(width, height);
  const { source, at, pen, bars } = artwork(reverse, box);
  const mask = (): (typeof ctx.inpaintWindowMasks)[number] => ({
    bounds: box,
    data: new Uint8Array(box.w * box.h).fill(1),
  });
  const owner = mask(),
    model = mask();
  ctx.inpaintWindowMasks = [model];
  ctx.inpaintCompositeMasks = [owner];
  ctx.inpaintCompositeFeatherPx = [0];
  ctx.inpaintWindowConstraints = [owner];
  ctx.inpaintWindowGroupIds = [["qwen-printed-art"]];
  ctx.inpaintSpeechBubbleWindows = [false];
  ctx.validationBlockIds = [b.id];
  ctx.validationWindowMasks = [model];
  const seg = {
    imageWidth: width,
    imageHeight: height,
    detections: [makeFilledDetection("panel", 0, [0, 0, width, height])],
  };
  const edit: SoundEdit = {
    page,
    working: { width, height, bitmap: source },
    runner: { illustratedTitleOptions },
    options: {
      blockId: b.id,
      typographySegmentation: seg,
      inpaintingEngine: { model: "ideogram-4.6-q4" },
    },
  };
  const result = Buffer.from(source);
  for (let x = 0; x < box.w; x++)
    for (let y = 0; y < box.h; y++) {
      const i = at(x, y);
      ctx.pageMask[i] = 1;
      result.fill(254, 4 * i, 4 * i + 3);
    }
  const run = () => pasteMeasuredPaper(ctx, result, width, edit);
  const value = (x: number, y: number) => result[4 * at(x, y)];
  return {
    ...info,
    ctx,
    edit,
    seg,
    model,
    owner,
    at,
    source,
    result,
    pen,
    bars,
    value,
    run,
  };
}
type Case = ReturnType<typeof setup>;
it.each([true, false])(
  "keeps the continuing word and clipped corner, reflected=%s",
  (reverse) => {
    const s = setup(reverse);
    if (reverse) s.edit.options.inpaintingEngine = { model: "ideogram-4.6-q8" };
    const before = Buffer.from(s.result);
    s.run();
    expect(s.value(2, 129)).toBe(20);
    expect(s.value(8, 161)).toBe(20);
    expect(s.value(66, 164)).toBe(20);
    expect(s.value(54, 154)).toBe(254);
    expect(s.value(46, 117)).toBe(254);
    expect(s.value(53, 144)).toBe(254);
    expect(s.ctx.pageMask[s.at(66, 164)]).toBe(0);
    expect(s.ctx.pageMask[s.at(54, 154)]).toBe(1);
    let leakage = 0;
    for (let i = 0; i < s.ctx.pageMask.length; i++) {
      const ref = s.ctx.pageMask[i] ? before : s.source;
      leakage += Number(
        ref.readUInt32LE(i * 4) !== s.result.readUInt32LE(i * 4),
      );
    }
    expect(leakage).toBe(0);
    expect(s.owner.data.every((v) => v === 1)).toBe(true);
    expect(s.model.data.every((v) => v === 1)).toBe(true);
  },
);
const blocked: [string, (s: Case) => void][] = [
  ["horizontal text", (s) => (s.b.sourceDirection = "horizontal")],
  ["no translation", (s) => (s.b.translatedText = " ")],
  ["perspective", (s) => (s.b.rotationDeg = 10)],
  ["pure ideographs", (s) => (s.b.sourceText = "青空海朝顔？")],
  ["alternate script", (s) => (s.b.sourceText = "한글문장입니다")],
  ["too short", (s) => (s.b.sourceText = "短い")],
  ["too long", (s) => (s.b.sourceText = "縦".repeat(15))],
  ["uncertain count", (s) => (s.b.sourceText = "あ".repeat(12))],
  ["multiple rows", (s) => (s.b.sourceText = "違う\n段落です")],
  ["not approved", (s) => (s.review.resolvedRegions = [])],
  [
    "automatic candidate",
    (s) => {
      s.review.regions = [s.manual];
      s.review.manualRegions = [];
    },
  ],
  ["moved approval", (s) => s.manual.bbox.x++],
  [
    "invalid confidence",
    (s) => Object.assign(s.manual, { detectorConfidence: 0.8 }),
  ],
  [
    "overridden region",
    (s) =>
      s.review.regionOverrides.push({
        regionId: "x",
        bbox: s.manual.bbox,
        updatedAt: "now",
      }),
  ],
  ["missing review", (s) => (s.page.soundEffectReview = undefined)],
  [
    "neighboring detection",
    (s) => s.review.regions.push({ ...s.manual, id: "other" }),
  ],
  ["overlapping peer", (s) => s.page.blocks.push({ ...s.b, id: "peer" })],
  ["changed scan", (s) => (s.page.blocks[0].sourceText = "Edited")],
  ["multi-selection", (s) => (s.edit.options.blockIds = [s.b.id])],
  ["excluded selection", (s) => (s.edit.options.excludedBlockIds = ["other"])],
  [
    "competing review",
    (s) => s.review.manualRegions.push({ ...s.manual, id: "other" }),
  ],
  [
    "competing nearby region",
    (s) =>
      s.review.manualRegions.push({
        ...s.manual,
        id: "other",
        bbox: { ...s.manual.bbox, x: s.manual.bbox.x + 5 },
      }),
  ],
  [
    "duplicate binding",
    (s) =>
      s.review.resolvedRegions.push({
        ...s.review.resolvedRegions[0],
        regionId: "duplicate",
      }),
  ],
  ["ambiguous corners", (s) => s.bars(51, 143, 21, 3)],
  ["wrong width", (s) => s.seg.imageWidth++],
  ["prior image", (s) => (s.page.inpaintedImagePath = "prior")],
  ["retouch", (s) => (s.page.maskProvenance = "retouch-updated")],
  [
    "other engine",
    (s) => (s.edit.options.inpaintingEngine = { model: "qwen-image-2.1" }),
  ],
  [
    "protected area",
    (s) =>
      s.seg.detections.push(
        makeFilledDetection("text", 1, [box.x, box.y, box.x + 2, box.y + 2]),
      ),
  ],
  ["speech bubble", (s) => (s.ctx.inpaintSpeechBubbleWindows = [true])],
  ["mixed mask", (s) => s.ctx.inpaintWindowGroupIds[0].push("extra")],
  ["feathered ownership", (s) => (s.ctx.inpaintCompositeFeatherPx[0] = 3)],
  [
    "unrelated validation",
    (s) => (s.ctx.validationWindowMasks = [{ ...s.model }]),
  ],
  ["incomplete mask", (s) => (s.ctx.pageMask[s.at(1, 4)] = 0)],
  ["hole in owner", (s) => (s.owner.data[12] = 0)],
  ["hole in model", (s) => (s.model.data[1] = 0)],
  [
    "mask aliases model",
    (s) => (s.model.data = s.ctx.pageMask.subarray(0, s.model.data.length)),
  ],
  [
    "truncated original",
    (s) => (s.edit.working.bitmap = s.source.subarray(0, -2)),
  ],
  ["colored original", (s) => (s.source[4 * s.at(23, 25)] = 90)],
  ["transparent original", (s) => (s.source[4 * s.at(2, 3) + 3] = 0)],
  ["colored response", (s) => (s.result[4 * s.at(2, 3)] = 11)],
  ["dark page", (s) => s.pen(0, 0, 70, 127, 100)],
  ["transparent continuation", (s) => (s.source[4 * s.at(7, 174) + 3] = 0)],
  ["no continuation", (s) => s.pen(0, 182, 36, 40, 255)],
  ["missing third", (s) => s.pen(0, 186, 36, 30, 255)],
  ["joined two glyphs", (s) => s.pen(6, 152, 5, 12)],
  ["touching boundary", (s) => s.pen(24, 145, 12, 4)],
  ["growing into target", (s) => s.pen(22, 144, 18, 3)],
  ["flat sign", (s) => s.pen(2, 129, 25, 25)],
  ["second sign", (s) => s.pen(6, 159, 25, 25)],
  [
    "outline",
    (s) => {
      s.pen(2, 129, 25, 25);
      s.pen(5, 132, 19, 19, 255);
    },
  ],
  [
    "wrong slant",
    (s) => {
      s.pen(0, 0, 40, 28, 255);
      s.bars(44, 4, 20, 3);
    },
  ],
  ["ambiguous top", (s) => s.pen(0, 0, 40, 28, 255)],
  ["break in column", (s) => s.pen(0, 57, 72, 25, 255)],
  ["missing last component", (s) => s.pen(41, 136, 26, 16, 255)],
  [
    "crossing second intact",
    (s) => {
      for (let y = 159; y < 168; y++)
        for (let x = 4; x < 32; x++)
          s.result.fill(10, 4 * s.at(x, y), 4 * s.at(x, y) + 3);
    },
  ],
  ["nearby ink", (s) => s.pen(3, 158, 2, 2)],
];
it.each(blocked)("preserves existing result on %s", (_, change) => {
  const s = setup();
  change(s);
  const before = Buffer.from(s.result),
    mask = s.ctx.pageMask.slice();
  for (let i = 0; i < mask.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    if (x < box.x || x >= box.x + box.w || y < box.y || y >= box.y + box.h)
      s.source.copy(before, 4 * i, 4 * i, 4 * i + 4);
  }
  s.run();
  expect(s.result.equals(before)).toBe(true);
  expect(s.ctx.pageMask.every((v, i) => v === mask[i])).toBe(true);
});
const noDecoration: [string, (s: Case) => void][] = [
  ["absent crossing", (s) => s.pen(61, 159, 32, 30, 255)],
  ["no terminal", (s) => (s.b.sourceText = "文字を並べる")],
  ["missing dot", (s) => s.pen(54, 153, 4, 4, 255)],
  ["separate ink below dot", (s) => s.pen(56, 162, 3, 4)],
  ["touching punctuation", (s) => s.pen(55, 157, 2, 4)],
  ["additional dot", (s) => s.pen(60, 153, 3, 4)],
  [
    "small corner",
    (s) => {
      s.pen(61, 159, 32, 30, 255);
      s.pen(67, 164, 9, 9);
    },
  ],
  ["color beyond corner", (s) => (s.source[4 * s.at(77, 170)] = 90)],
  [
    "dark result",
    (s) => {
      for (let y = 160; y < 168; y++)
        for (let x = 63; x < 72; x++)
          s.result.fill(11, 4 * s.at(x, y), 4 * s.at(x, y) + 3);
    },
  ],
];
it.each(noDecoration)("preserves the word alone for %s", (_, change) => {
  const s = setup();
  change(s);
  const before = s.value(66, 164);
  s.run();
  expect(s.value(2, 129)).toBe(20);
  expect(s.value(66, 164)).toBe(before);
  expect(s.ctx.pageMask[s.at(66, 164)]).toBe(1);
});
it("keeps a distinct higher ornament and one sloped column", () => {
  const s = setup();
  s.bars(46, 5, 19, 3);
  s.run();
  expect(s.value(6, 160)).toBe(20);
});
it("requires room to confirm the continuing column", () => {
  const s = setup(false, { ...box, y: height - box.h - 4 });
  s.run();
  expect(s.value(2, 129)).toBe(254);
  expect(s.value(66, 164)).toBe(254);
});
it("does not wrap the corner around the page", () => {
  const s = setup(false, { ...box, x: width - box.w - 3 });
  s.run();
  expect(s.value(2, 129)).toBe(20);
  expect(s.value(66, 164)).toBe(254);
});
it("stops at a single dark pixel below the punctuation", () => {
  const s = setup();
  s.pen(66, 157, 1, 1);
  s.run();
  expect(s.value(2, 129)).toBe(20);
  expect(s.value(66, 164)).toBe(254);
});
function overlapCase() {
  const s = setup();
  const { page, edit, b, pen, at, result } = s;
  const sibling = { x: 246, y: 29, w: 40, h: 140 };
  const peer = { ...b, id: "earlier", bbox: frame(sibling) };
  page.blocks.push(peer);
  s.review.manualRegions.push({
    ...s.manual,
    id: "first",
    bbox: { ...peer.bbox },
  });
  s.review.resolvedRegions.push({
    regionId: "first",
    blockId: "earlier",
    resolvedAt: page.updatedAt,
  });
  page.inpaintedImagePath = edit.working.assetPath = "already.png";
  page.inpaintMaskPath = "used.png";
  page.maskProvenance = "actual-mask";
  const prior = new Uint8Array(width * height);
  for (let y = 0; y < sibling.h; y++) {
    const k = (sibling.y + y) * width + sibling.x;
    prior.fill(1, k, k + sibling.w);
  }
  const reads: string[] = [];
  edit.loadMaskArtifact = async (path, w, h) => {
    expect(w).toBe(width);
    expect(h).toBe(height);
    reads.push(path);
    return prior;
  };
  pen(0, 0, box.w, 61, 255);
  s.bars(10, 32, 25, 5);
  pen(16, 18, 5, 22);
  pen(34, 20, 4, 24);
  for (let i = 0; i < 11; i++) pen(42 - i, 14 + i, 4, 1);
  function paint(x: number, y: number, w: number, h: number, shade = 32) {
    for (let u = x; u < x + w; u++)
      for (let v = y; v < y + h; v++) {
        const k = 4 * at(u, v);
        result.fill(shade, k, k + 3);
      }
  }
  for (let i = 0; i < 17; i++) paint(42 - i, 14 + i, 3, 1);
  paint(6, 112, 9, 50);
  return { ...s, peer, prior, reads, paint };
}
type Overlap = ReturnType<typeof overlapCase>;
it("verifies the prior manual mask once and keeps the lower line", async () => {
  const s = overlapCase();
  const before = Buffer.from(s.result),
    mask = s.ctx.pageMask.slice();
  await s.run();
  expect(s.reads).toEqual(["used.png"]);
  expect(s.ctx.pageMask.every((v, i) => v === mask[i])).toBe(true);
  expect(s.value(40, 17)).toBe(254);
  expect(s.value(9, 155)).toBe(32);
  let changed = 0,
    leaks = 0;
  for (let i = 0; i < mask.length; i++)
    if (before.readUInt32LE(i * 4) !== s.result.readUInt32LE(i * 4)) {
      changed++;
      const x = (i % width) - box.x,
        y = Math.floor(i / width) - box.y;
      if (s.prior[i] || !mask[i] || x < 25 || x > 45 || y < 13 || y > 31)
        leaks++;
    }
  expect(changed).toBe(51);
  expect(leaks).toBe(0);
});
const unchanged: [string, (s: Overlap) => void][] = [
  ["prior differs from baseline", (s) => (s.edit.working.assetPath = "other")],
  ["decoded mask unavailable", (s) => (s.edit.loadMaskArtifact = undefined)],
  ["derived mask", (s) => (s.page.maskProvenance = "derived-diff")],
  ["missing origin", (s) => (s.page.inpaintedImagePath = undefined)],
  ["moved mask", (s) => (s.page.inpaintMaskPath = undefined)],
  [
    "another text detection",
    (s) =>
      s.seg.detections.push(makeFilledDetection("text", 1, [170, 50, 180, 60])),
  ],
  [
    "assigned bubble",
    (s) => (s.edit.options.bubbleLayoutConstraintBlockIds = ["earlier"]),
  ],
  [
    "other geometry",
    (s) => (s.ctx.inpaintWindowGroupIds[0] = ["qwen-printed-stamp"]),
  ],
  ["one mask hole", (s) => (s.ctx.pageMask[s.at(23, 30)] = 0)],
  ["previous binding gone", (s) => s.review.resolvedRegions.pop()],
  ["previous region missing", (s) => s.review.manualRegions.pop()],
  ["unreviewed prior", (s) => s.page.blocks.pop()],
  ["shifted sibling", (s) => (s.peer.bbox.y += 3)],
  [
    "shared composite",
    (s) => {
      s.owner.bounds = { ...box, w: 130 };
      s.owner.data = new Uint8Array(130 * box.h).fill(1);
    },
  ],
  ["leading punctuation", (s) => (s.b.sourceText = "？何かの声！")],
  ["insufficient ink", (s) => s.pen(12, 13, 37, 46, 255)],
  ["missing partial", (s) => s.paint(23, 10, 27, 25, 254)],
  [
    "decorative dot",
    (s) => {
      s.paint(23, 10, 27, 25, 254);
      s.paint(32, 14, 5, 5);
    },
  ],
  [
    "isolated punctuation",
    (s) => {
      s.paint(23, 10, 27, 25, 254);
      s.paint(33, 14, 3, 10);
      s.paint(33, 27, 3, 3);
    },
  ],
  ["two strokes", (s) => s.paint(20, 40, 4, 6)],
  [
    "thin line",
    (s) => {
      s.paint(23, 10, 27, 25, 254);
      s.paint(39, 14, 1, 20);
    },
  ],
  ["broad gloss", (s) => s.paint(30, 14, 12, 16)],
  ["branched stroke", (s) => s.paint(40, 20, 2, 1)],
  ["interrupted ornament", (s) => s.paint(39, 20, 3, 1)],
  [
    "reverse diagonal",
    (s) => {
      s.paint(23, 10, 27, 25, 254);
      for (let i = 0; i < 17; i++) s.paint(26 + i, 14 + i, 3, 1);
    },
  ],
  ["dark paper", (s) => s.paint(20, 10, 30, 32, 232)],
  ["two faint marks", (s) => s.paint(43, 12, 2, 1, 225)],
  [
    "faint spot on ink",
    (s) => {
      s.pen(43, 12, 1, 1);
      s.paint(43, 12, 1, 1, 225);
    },
  ],
  ["empty remainder", (s) => s.pen(0, 65, 72, 100, 255)],
  ["solid sign", (s) => s.pen(10, 14, 36, 43)],
  ["single nonwhite edge", (s) => s.paint(43, 12, 1, 1, 217)],
  [
    "faint wash",
    (s) => {
      s.paint(21, 10, 30, 25, 237);
      for (let i = 0; i < 17; i++) s.paint(42 - i, 14 + i, 3, 1);
    },
  ],
];
it.each(unchanged)(
  "does not read any previous mask on %s",
  async (_, change) => {
    const s = overlapCase();
    change(s);
    const before = Buffer.from(s.result);
    await s.run();
    expect(s.reads).toEqual([]);
    expect(s.result.equals(before)).toBe(true);
  },
);
const suspended: [string, (s: Overlap) => void][] = [
  ["one prior pixel in current mask", (s) => (s.prior[s.at(0, 0)] = 1)],
  ["one previous pixel outside its box", (s) => (s.prior[0] = 1)],
  ["empty prior mask", (s) => s.prior.fill(0)],
  [
    "other dimensions",
    (s) => (s.edit.loadMaskArtifact = async () => new Uint8Array(20)),
  ],
  [
    "read error",
    (s) =>
      (s.edit.loadMaskArtifact = async () => {
        throw new Error("missing");
      }),
  ],
  [
    "page revision change",
    (s) =>
      (s.edit.loadMaskArtifact = async () => {
        s.page.updatedAt = "other";
        return s.prior;
      }),
  ],
  [
    "mask path changed",
    (s) =>
      (s.edit.loadMaskArtifact = async () => {
        s.page.inpaintMaskPath = "different";
        return s.prior;
      }),
  ],
];
it.each(suspended)("keeps the validated result on %s", async (_, change) => {
  const s = overlapCase();
  change(s);
  const before = Buffer.from(s.result);
  await s.run();
  expect(s.result.equals(before)).toBe(true);
});
function frameCase() {
  const bounds = { x: 128, y: 33, w: 76, h: 224 };
  const s = setup(false, bounds);
  const { pen, at, result, source } = s;
  s.b.sourceText = "ペラペラ";
  source.fill(255);
  result.fill(255);
  function paint(x: number, y: number, w: number, h: number, shade = 155) {
    for (let u = x; u < x + w; u++)
      for (let v = y; v < y + h; v++) {
        const k = 4 * at(u, v);
        result.fill(shade, k, k + 3);
      }
  }
  function pane(x: number, y: number, w: number, h: number) {
    pen(x, y, w, h, 155);
    paint(x, y, w, h);
  }
  pane(44, 0, 1, 224);
  pane(54, 0, 1, 224);
  for (const y of [10, 16, 69, 83, 145, 151, 209, 215]) pane(54, y, 22, 1);
  function hollow(x: number, y: number) {
    pen(x, y, 32, 5);
    pen(x, y + 27, 32, 5);
    pen(x, y, 5, 32);
    pen(x + 27, y, 5, 32);
  }
  hollow(31, 63);
  hollow(31, 175);
  for (const y of [12, 124]) {
    pen(14, y, 6, 24);
    pen(27, y, 6, 23);
    pen(51, y - 4, 6, 11);
  }
  function stroke(x: number, y: number, n: number, rate: number, t = 3) {
    for (let d = 0; d < n; d++) pen(x + d, Math.round(y + rate * d) - 1, 1, t);
  }
  stroke(-9, 95, 37, -0.4);
  stroke(43, 76, 9, 0);
  stroke(66, 74, 19, 0.1);
  stroke(-9, 134, 18, 0);
  stroke(39, 140, 46, -0.22);
  return { ...s, bounds, stroke, paint, hollow };
}
type FrameCase = ReturnType<typeof frameCase>;
it.each(["ideogram-4.6-q4", "ideogram-4.6-q8"] as const)(
  "traces both sides of repeated lettering in %s",
  async (engine) => {
    const s = frameCase();
    s.edit.options.inpaintingEngine = { model: engine };
    const owner = s.owner.data.slice(),
      model = s.model.data.slice();
    await s.run();
    expect(s.value(15, 85)).toBe(20);
    expect(s.value(47, 76)).toBe(20);
    expect(s.value(32, 79)).toBeLessThan(180);
    expect(s.value(17, 136)).toBeLessThan(180);
    expect(s.value(15, 17)).toBe(255);
    expect(s.value(33, 187)).toBe(255);
    expect(s.value(44, 99)).toBe(155);
    expect(s.ctx.pageMask[s.at(47, 76)]).toBe(0);
    expect(s.ctx.pageMask[s.at(32, 79)]).toBe(1);
    expect(s.owner.data.every((v, i) => v === owner[i])).toBe(true);
    expect(s.model.data.every((v, i) => v === model[i])).toBe(true);
    const missed = s.ctx.pageMask.some(
      (v, i) =>
        !v && s.result.readUInt32LE(i * 4) !== s.source.readUInt32LE(i * 4),
    );
    expect(missed).toBe(false);
  },
);
const interrupted: [string, (s: FrameCase) => void][] = [
  ["nonrepeating text", (s) => (s.b.sourceText = "ミホデス")],
  ["ordinary text", (s) => (s.b.textRole = "ordinary")],
  ["previous brush", (s) => (s.page.maskProvenance = "retouch-updated")],
  ["another selection", (s) => (s.edit.options.blockIds = ["peer", s.b.id])],
  ["text protected", (s) => (s.owner.data[7] = 0)],
  ["arc protected", (s) => (s.ctx.pageMask[s.at(14, 136)] = 0)],
  ["transparent source", (s) => (s.source[4 * s.at(38, 84) + 3] = 0)],
  ["vertical missing", (s) => s.paint(44, 0, 1, 224, 255)],
  ["window not registered", (s) => s.paint(58, 0, 18, 224, 255)],
  ["shadow", (s) => s.paint(0, 0, 18, 224, 110)],
  ["filled decoration", (s) => s.pen(31, 175, 32, 32)],
  ["right pane over painted", (s) => s.paint(65, 63, 11, 38, 12)],
  [
    "unequal rows",
    (s) => {
      s.pen(31, 175, 32, 32, 255);
      s.hollow(5, 175);
    },
  ],
  ["letter preserved", (s) => s.paint(31, 63, 32, 32, 20)],
  ["other punctuation", (s) => s.pen(51, 8, 6, 11, 255)],
  ["another stroke", (s) => s.pen(12, 196, 13, 3)],
  ["missing corner", (s) => s.pen(66, 70, 10, 12, 255)],
  ["interrupted outer side", (s) => s.pen(-8, 80, 8, 25, 255)],
  ["nonopaque beyond border", (s) => (s.source[4 * s.at(78, 75) + 3] = 0)],
  ["changed hue outside", (s) => (s.source[4 * s.at(-2, 135)] = 106)],
  ["missing lower connection", (s) => s.pen(76, 122, 9, 30, 255)],
  ["large blank gap", (s) => s.pen(0, 130, 11, 8, 255)],
  ["faded side", (s) => s.pen(66, 70, 10, 12, 119)],
  [
    "central dash moved",
    (s) => {
      s.pen(43, 75, 9, 3, 255);
      s.pen(5, 51, 10, 3);
    },
  ],
  [
    "another start",
    (s) => {
      s.pen(0, 130, 10, 9, 255);
      s.pen(12, 157, 10, 3);
    },
  ],
  [
    "unrelated second line",
    (s) => {
      s.pen(0, 130, 10, 9, 255);
      s.pen(0, 45, 9, 3);
    },
  ],
  ["unregistered second line outside", (s) => s.pen(-2, 131, 1, 1)],
  [
    "thin pen",
    (s) => {
      s.pen(0, 130, 9, 9, 255);
      s.pen(0, 134, 9, 1);
    },
  ],
  [
    "sharp bend",
    (s) => {
      s.pen(0, 79, 28, 15, 255);
      s.stroke(0, 91, 9, -1);
      s.stroke(9, 83, 19, 0);
    },
  ],
  [
    "ink loss",
    (s) => {
      s.pen(65, 132, 2, 6, 255);
      s.pen(65, 134, 2, 1);
    },
  ],
  [
    "split at one column and ends early",
    (s) => {
      s.pen(65, 132, 1, 6, 255);
      s.pen(65, 134, 1, 1);
      s.pen(77, 125, 2, 18, 255);
    },
  ],
  [
    "incompatible tangents",
    (s) => {
      s.pen(0, 130, 9, 9, 255);
      s.pen(0, 161, 9, 3);
    },
  ],
  [
    "conflicting line weights",
    (s) => {
      s.pen(-9, 128, 18, 10, 255);
      s.pen(39, 127, 46, 17, 255);
      s.stroke(-9, 134, 18, 0, 2);
      s.stroke(39, 140, 46, -0.22, 2);
    },
  ],
  [
    "broad wash",
    (s) => {
      s.pen(-9, 132, 18, 5, 87);
      s.stroke(-9, 134, 18, 0);
      for (let x = 39; x < 85; x++)
        s.pen(x, Math.round(140 - 0.22 * (x - 39)) - 2, 1, 5, 87);
      s.stroke(39, 140, 46, -0.22);
    },
  ],
  [
    "two incompatible arcs would create a kink",
    (s) => {
      s.pen(-9, 79, 37, 22, 255);
      s.pen(43, 75, 9, 3, 255);
      s.stroke(-9, 97.31, 37, -0.3);
      s.stroke(43, 74.11, 9, -0.3);
    },
  ],
  [
    "threadlike edge",
    (s) => {
      for (let x = 52; x < 74; x++) {
        const y = Math.round(140 - 0.22 * (x - 39));
        s.pen(x, y - 1, 1, 3, 255);
        s.pen(x, y, 1, 1);
      }
    },
  ],
  ["side touches margin", (s) => s.pen(0, 89, 1, 5, 255)],
  ["standalone dot", (s) => s.pen(0, 89, 1, 6, 65)],
  ["earlier shape", (s) => s.pen(9, 132, 26, 15, 255)],
  ["tone on edge", (s) => s.paint(0, 80, 31, 20, 100)],
];
it.each(interrupted)("retains model paper on %s", async (_, modify) => {
  const s = frameCase();
  modify(s);
  const base = Buffer.from(s.result),
    mask = s.ctx.pageMask.slice();
  await s.run();
  let diff = 0;
  for (let y = 0; y < s.bounds.h; y++)
    for (let x = 0; x < s.bounds.w; x++) {
      const i = s.at(x, y);
      diff += Number(s.result.readUInt32LE(i * 4) !== base.readUInt32LE(i * 4));
    }
  expect(diff).toBe(0);
  expect(s.ctx.pageMask.every((v, i) => v === mask[i])).toBe(true);
});

// Two outlined letters cross a pale curve. Both bridges have to be
// supported by unmasked paper and a dark continuation on the outer bank.
function stripeCase(dx = 0, dy = 0) {
  const bounds = { x: 130, y: 42, w: 112, h: 224 };
  const s = setup(false, bounds),
    { w, h } = bounds;
  const { at, ctx, owner, source, result, edit, b } = s;
  b.sourceText = "ダダ";
  b.sourceDirection = "horizontal";
  b.renderDirection = "horizontal";
  ctx.inpaintWindowMasks = [owner];
  ctx.validationWindowMasks = [owner];
  ctx.inpaintWindowGroupIds = [[]];
  ctx.pageMask.fill(0);
  owner.data.fill(0);
  source.fill(255);
  function write(i: number, v: number, dst = source) {
    dst.fill(v, 4 * i, 4 * i + 3);
  }
  function field(x: number, y: number) {
    const z = y - x,
      t = x + y;
    const a = x >= 18 && x < 90 && y >= 8 && y < 100;
    const ribbon = (t >= 195 && t <= 209) || (t >= 229 && t <= 255);
    const b = x >= 10 && x <= 96 && y >= 118 && y < 214 && (x >= 85 || ribbon);
    if (a) return Math.min(x - 18, 89 - x, y - 8, 99 - y) < 3 ? 248 : 32;
    if (b)
      return [195, 196, 208, 209, 229, 230, 254, 255].includes(t) || x === 96
        ? 250
        : 23;
    return paper(t, z);
  }
  function paper(t: number, z: number) {
    const white =
      (t >= 154 && t <= 194 && z >= 111 && z <= 123) ||
      (t >= 210 && t <= 228 && z >= 109 && z <= 123) ||
      (t >= 256 &&
        t <= 281 &&
        z >= 121 + 0.7 * Math.max(0, t - 267) &&
        z <= 129 + 0.4 * Math.max(0, t - 267));
    return white ? 251 : 64;
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = at(x, y),
        shade = field(x - dx, y - dy);
      const masked = shade !== 64 && shade !== 251;
      owner.data[x + y * w] = ctx.pageMask[i] = Number(masked);
      write(i, shade === 64 ? ((x + y - dx - dy) % 3) * 32 + 31 : shade);
      write(i, masked ? 88 : source[4 * i], result);
    }
  const captured = {
    label: "onomatopoeia" as const,
    bounds: { ...bounds },
    data: owner.data.slice(),
  };
  const contextual = new Map([[b.id, captured]]);
  edit.options.typographySegmentation = {
    ...s.seg,
    contextualText: contextual,
  };
  function paint(
    first: number,
    last: number,
    low: number,
    high: number,
    shade: number,
    dst = source,
  ) {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const z = y - x,
          t = x + y;
        if (t >= first && t <= last && z >= low && z <= high)
          write(at(x, y), shade, dst);
      }
  }
  return { ...s, contextual, captured, paint, bounds };
}
type StripeCase = ReturnType<typeof stripeCase>;
it.each([
  [0, 0],
  [6, -3],
  [-4, 5],
])(
  "joins a screened stripe through two strokes translated by %i,%i",
  async (dx, dy) => {
    const s = stripeCase(dx, dy),
      mask = s.ctx.pageMask.slice(),
      owner = s.owner.data.slice(),
      prior = Buffer.from(s.result);
    await s.run();
    const value = (x: number, y: number) => s.value(x + dx, y + dy);
    expect(value(43, 159)).toBeGreaterThan(235);
    expect(value(60, 182)).toBeGreaterThan(235);
    expect(value(35, 51)).toBe(88);
    expect(value(67, 181)).toBeLessThan(88);
    expect(value(50, 168)).toBe(251);
    const leak = mask.some(
      (v, k) =>
        !v && s.result.readUInt32LE(k * 4) !== prior.readUInt32LE(k * 4),
    );
    expect(leak).toBe(false);
    expect(mask.every((v, k) => s.ctx.pageMask[k] === v)).toBe(true);
    expect(
      owner.every((v, k) => s.owner.data[k] === v && s.captured.data[k] === v),
    ).toBe(true);
  },
);
const unconfirmed: [string, (s: StripeCase) => void][] = [
  [
    "off-center bright plate",
    (s) => {
      for (let t = 210; t <= 228; t++)
        s.paint(t, t, 100, 140, (t % 3) * 31 + 29);
      s.paint(210, 228, 103, 117, 248);
    },
  ],
  [
    "displaced taper",
    (s) => {
      for (let t = 256; t <= 281; t++)
        s.paint(t, t, 115, 145, (t % 3) * 31 + 29);
      s.paint(256, 281, 127, 135, 248);
    },
  ],
  [
    "different lower height",
    (s) => {
      for (let y = 184; y < 224; y++)
        for (let x = 0; x < 112; x++) {
          const k = x + 112 * y;
          s.owner.data[k] = s.captured.data[k] = s.ctx.pageMask[s.at(x, y)] = 0;
        }
    },
  ],
  ["flat bank", (s) => s.paint(152, 194, 124, 142, 27)],
  [
    "shifted central island",
    (s) => {
      s.paint(210, 228, 108, 123, 49);
      s.paint(210, 228, 103, 117, 247);
    },
  ],
  ["opening widening suddenly", (s) => s.paint(210, 228, 104, 113, 245)],
  [
    "turning the wrong way",
    (s) => {
      s.paint(256, 281, 115, 143, 35);
      s.paint(256, 281, 110, 117, 246);
    },
  ],
  ["narrow but straight", (s) => s.paint(256, 281, 121, 129, 246)],
  [
    "no curvature",
    (s) => {
      s.paint(256, 281, 118, 129, 246);
      s.paint(256, 281, 130, 143, 65);
    },
  ],
  [
    "anchor not straight",
    (s) => {
      s.paint(188, 194, 80, 120, 242);
    },
  ],
  ["narrow bank", (s) => s.paint(176, 185, 95, 112, 247)],
  ["dash touching", (s) => s.paint(222, 224, 114, 116, 64)],
  ["dark seam", (s) => s.paint(219, 219, 114, 117, 31)],
  [
    "gap not fully owned",
    (s) => {
      const x = 43,
        y = 159,
        k = x + y * 112;
      s.owner.data[k] = s.captured.data[k] = s.ctx.pageMask[s.at(x, y)] = 0;
      s.pen(x, y, 1, 1, 249);
    },
  ],
  [
    "many traces",
    (s) => {
      for (let y = 77; y < 109; y += 11)
        for (let x = 3; x < 109; x += 11) {
          s.pen(x, y, 8, 8, 244);
          for (let j = 0; j < 64; j++) {
            const u = x + (j % 8),
              v = y + Math.floor(j / 8),
              k = u + v * 112;
            s.owner.data[k] =
              s.captured.data[k] =
              s.ctx.pageMask[s.at(u, v)] =
                0;
          }
        }
    },
  ],
  ["omitted binding", (s) => s.contextual.clear()],
  [
    "wrong candidate",
    (s) => {
      s.contextual.clear();
      s.contextual.set("other", s.captured);
    },
  ],
  ["second binding", (s) => s.contextual.set("other", s.captured)],
  [
    "wrong role",
    (s) =>
      (s.edit.options.typographySegmentation = {
        ...s.seg,
        contextualText: new Map([
          [s.b.id, { bounds: s.bounds, data: s.owner.data }],
        ]),
      }),
  ],
  ["shifted instance", (s) => s.captured.bounds.x++],
  ["truncated mask", (s) => (s.captured.data = s.captured.data.slice(1))],
  ["one unconfirmed pixel", (s) => (s.captured.data[112 * 160 + 42] = 0)],
  [
    "other contact",
    (s) =>
      s.seg.detections.push(
        makeFilledDetection("text", 2, [148, 150, 163, 171]),
      ),
  ],
  ["source changed", (s) => (s.b.sourceText = "ライ")],
  ["unreviewed drawing", (s) => (s.review.manualRegions = [])],
  ["stale state", (s) => (s.page.analysisStatus = "completed")],
  ["stale source", (s) => (s.page.blocks[0].sourceText += "内")],
  ["color", (s) => (s.source[4 * s.at(55, 125)] = 180)],
  ["edge alpha", (s) => (s.result[4 * s.at(111, 223) + 3] = 0)],
  ["unaligned paper", (s) => (s.ctx.pageMask[s.at(43, 159)] = 0)],
  ["uncovered", (s) => s.paint(190, 280, 91, 141, 240, s.result)],
  ["broken indigo", (s) => s.paint(190, 280, 91, 141, 233)],
  ["no screen", (s) => s.paint(230, 280, 129, 164, 199)],
  ["no aperture", (s) => s.paint(210, 228, 106, 128, 84)],
  ["no taper", (s) => s.paint(255, 290, 113, 137, 120)],
  ["missing anchor", (s) => s.paint(150, 194, 110, 126, 25)],
  ["extra blank", (s) => s.paint(256, 281, 110, 133, 255)],
  [
    "other direction",
    (s) => {
      s.paint(256, 281, 115, 138, 35);
      s.paint(256, 281, 90, 105, 246);
    },
  ],
  ["ambiguous start", (s) => s.paint(174, 193, 124, 144, 235)],
  [
    "merged masks",
    (s) => {
      for (let y = 92; y < 148; y++) {
        s.owner.data[85 + y * 112] = 1;
        s.captured.data[85 + y * 112] = 1;
        s.ctx.pageMask[s.at(85, y)] = 1;
      }
    },
  ],
  ["unoutlined letters", (s) => s.pen(0, 0, 112, 103, 14)],
  [
    "off page ownership",
    (s) => (s.owner.bounds = { ...s.bounds, x: s.bounds.x + 1 }),
  ],
];
it.each(unconfirmed)("does not continue a stripe on %s", async (_, change) => {
  const s = stripeCase();
  change(s);
  const out = Buffer.from(s.result);
  await s.run();
  expect(s.result.equals(out)).toBe(true);
});

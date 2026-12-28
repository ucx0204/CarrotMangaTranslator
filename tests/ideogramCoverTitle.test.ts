import { titleInstance } from "../src/main/inpainting/ideogramSoundTip";
import { expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../src/shared/pageWorkflowPolicy";
import { pixelsToBbox } from "../src/shared/geometry";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { TranslationBlock as Block } from "../src/shared/textTypes";
import { bboxToPixelRect as rect } from "../src/main/inpainting/maskGeometry";
import { coverTitle } from "../src/main/inpainting/ideogramCoverTitle";
import type { CoverChecks } from "../src/main/inpainting/ideogramTitleTypes";
import { type TitlePlan } from "../src/main/inpainting/ideogramReviewedTitle";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";

const width = 512,
  height = 640,
  n = width * height;
const at = (x: number, y: number) => y * width + x;
const box = (x: number, y: number, w: number, h: number) =>
  pixelsToBbox({ x, y, w, h }, width, height);
const cool = [246, 133, 23, 255],
  warm = [13, 168, 223, 255],
  paper = [250, 249, 248, 255];
function receipt(page: MangaPage, blocks: Block[]) {
  const before = { ...page, blocks },
    empty = { ...page, blocks: [] };
  const blank = {
    ...page,
    blocks: blocks.map((b) => ({ ...b, sourceText: "" })),
  };
  page.pageWorkflow = {
    runId: "receipt",
    planKey: "scan",
    stages: ["detect", "ocr"],
    findings: [],
    steps: {
      detect: {
        status: "completed",
        inputKey: workflowStageKey(empty, "detect"),
        outputKey: workflowStageKey(before, "detect"),
      },
      ocr: {
        status: "completed",
        inputKey: workflowStageKey(blank, "ocr"),
        outputKey: workflowStageKey(before, "ocr"),
      },
    },
  };
}

function fixture(column = false) {
  const page = makePage();
  Object.assign(page, { width, height, analysisStatus: "completed" });
  const text = column ? "秋の月夜" : "星空";
  const word = (
    id: string,
    bbox: Block["bbox"],
    confidence: number,
    sourceText: string,
  ): Block => {
    const b: Block = {
      ...page.blocks[0],
      id,
      bbox,
      confidence,
      sourceText,
      translatedText: "",
      textRole: "ordinary",
      textDisplayMode: "translation-only",
      sourceDirection: column ? "vertical" : "horizontal",
      rotationDeg: 0,
    };
    b.workflowOrigin = {
      geometryKey: workflowRegionKey(page, b),
      initialFontSize: b.fontSizePx,
      initialFontStyle: { textColor: b.textColor },
    };
    return b;
  };
  const peer = word(
    "ocr",
    column ? box(180, 35, 170, 500) : box(60, 139, 325, 195),
    0.91,
    column ? "見上げた" + text : "星海",
  );
  const other = word(
    "other",
    column ? box(120, 155, 73, 180) : box(427, 140, 60, 205),
    0.85,
    "別の文章",
  );
  const b: Block = {
    ...page.blocks[0],
    id: "sound",
    bbox: column ? box(160, 160, 200, 360) : box(40, 120, 360, 240),
    sourceText: text,
    textRole: "sound",
    rotationDeg: 0,
  };
  const review: NonNullable<MangaPage["soundEffectReview"]> = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "manual",
        bbox: { ...b.bbox },
        detectorConfidence: 1,
        createdAt: page.createdAt,
      },
    ],
    resolvedRegions: [
      { regionId: "manual", blockId: b.id, resolvedAt: page.updatedAt },
    ],
  };
  page.soundEffectReview = review;
  page.blocks = [peer, other, b];
  const seal = () => receipt(page, [peer, other]);
  seal();
  const direct = () => {
    page.analysisStatus = "idle";
    page.pageWorkflow = undefined;
    page.soundEffectReview = undefined;
    page.blocks = [b];
  };
  const source = Buffer.alloc(n * 4, Buffer.from([17, 100, 80, 255]));
  const title = makeFilledDetection(
    "text",
    0,
    column ? [180, 35, 350, 535] : [60, 139, 385, 334],
  );
  title.score = 0.9100002;
  const label = makeFilledDetection(
    "text",
    0,
    column ? [120, 155, 193, 335] : [427, 140, 487, 345],
  );
  label.score = 0.85;
  const logits = new Float32Array(n).fill(-1);
  const side = new Float32Array(n).fill(-1);
  title.mask = { width, height, logits };
  label.mask = { width, height, logits: side };
  const fill = (
    x0: number,
    y0: number,
    w: number,
    h: number,
    rgb: number[],
    field = logits,
  ) => {
    for (let y = y0; y < y0 + h; y++)
      for (let x = x0; x < x0 + w; x++) {
        field[at(x, y)] = 1;
        source.set(rgb, at(x, y) * 4);
      }
  };
  if (column) {
    fill(201, 74, 90, 70, cool);
    fill(164, 187, 7, 44, cool, side);
    for (let x = 185; x < 346; x++)
      for (let y = 144; y < 178; y++) source.set(paper, 4 * at(x, y));
    for (let y = 178; y <= 458; y += 40) fill(225, y, 86, 20, warm);
  } else {
    fill(88, 160, 72, 150, paper);
    fill(230, 160, 72, 150, [55, 57, 60, 255]);
    fill(435, 182, 12, 55, cool, side);
  }
  const seg = {
    imageWidth: width,
    imageHeight: height,
    detections: [title, label],
  };
  const options: Parameters<typeof buildPatternPageMask>[0] = {
    width,
    height,
    mode: "flux-region",
    page,
    bitmap: source,
    blockId: b.id,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    typographySegmentation: seg,
  };
  const bounds = rect(b.bbox, page, "center");
  const full = { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(1) };
  const plan: TitlePlan = {
    modelMask: full,
    compositeMask: full,
    constraint: full,
    featherPx: 8,
    usesTypographySegmentation: true,
  };
  const context: CoverChecks = {};
  const proof = () => coverTitle(options, b, plan, rect, context);
  return {
    page,
    b,
    peer,
    other,
    review,
    seal,
    direct,
    source,
    logits,
    side,
    fill,
    title,
    label,
    seg,
    options,
    plan,
    proof,
    full,
    context,
    bounds,
  };
}
type Sample = ReturnType<typeof fixture>;
it.each([false, true])(
  "reserves only the selected native title with its measured margin, column %s",
  (column) => {
    const s = fixture(column);
    const grant = s.proof();
    if (!grant) throw Error("missing verified peer");
    const r = rect(s.peer.bbox, s.page);
    const keep = grant(s.peer.id, r);
    if (!keep) throw Error("missing peer mask");
    expect(grant(s.peer.id, r)).toBe(keep);
    expect(grant("unrelated", r)).toBeUndefined();
    expect(keep.data.some(Boolean)).toBe(true);
    expect(keep.data.some((v) => !v)).toBe(true);
    expect(s.plan.compositeMask).toBe(s.plan.constraint);
    expect(s.plan.featherPx).toBe(0);
    expect(s.plan.modelMask === s.full).toBe(!column);
    expect(s.context.coverChecks?.has(s.b.id)).toBe(true);
    if (column) expect(s.plan.compositeMask.data[40 * s.bounds.w + 8]).toBe(0);
  },
);
function action(column: boolean, direct: boolean) {
  const s = fixture(column);
  if (direct) s.direct();
  const c = buildPatternPageMask(s.options);
  const check = c.coverChecks?.get(s.b.id);
  if (!check) throw Error("no ink check");
  const result = Buffer.from(s.source);
  const edit = {
    page: s.page,
    working: { width, height, bitmap: s.source },
    options: {
      ...s.options,
      inpaintingEngine: { model: "ideogram-4.6-q8" as const },
    },
    runner: { illustratedTitleOptions },
  };
  const paste = () => pasteMeasuredPaper(c, result, width, edit);
  return { ...s, c, check, result, paste };
}
it.each([true, false])(
  "binds a column to the same source grid and fades only the inner edge, direct %s",
  (direct) => {
    const { c, source, result, paste, check } = action(true, direct);
    expect(check.blend).toBeGreaterThan(1);
    const m = c.inpaintCompositeMasks[0],
      r = m.bounds;
    for (let j = 0; j < m.data.length; j++)
      if (m.data[j]) {
        const i = at(r.x + (j % r.w), r.y + Math.floor(j / r.w));
        c.pageMask[i] = 1;
        result.set([87, 60, 130, 255], 4 * i);
      }
    paste();
    const col = 240 - r.x;
    let y = 0;
    while (y < r.h && !m.data[y * r.w + col]) y++;
    const start = at(240, r.y + y);
    expect(result[start * 4]).toBeGreaterThan(200);
    expect(result[4 * (start + width * 14)]).toBe(87);
    for (const i of [at(238, 130), at(167, 191), start - width])
      expect(result.readUInt32LE(i * 4)).toBe(source.readUInt32LE(i * 4));
  },
);
it.each([0, 60])(
  "rolls back changed background and just %i altered glyph pixels",
  (amount) => {
    const { c, result, source, paste, check } = action(false, false);
    const m = check.ink,
      r = m.bounds;
    c.pageMask.fill(1);
    let changed = 0;
    for (let i = 0; i < m.data.length; i++)
      if (!m.data[i] || changed++ < amount)
        result[4 * at(r.x + (i % r.w), r.y + Math.floor(i / r.w))] ^= 63;
    paste();
    expect(result.equals(source)).toBe(true);
    expect(c.pageMask.some(Boolean)).toBe(false);
  },
);
it.each([false, true])(
  "keeps the same verified title and neighbour mask after idle manual entry, column %s",
  (column) => {
    const stored = fixture(column);
    const manual = fixture(column);
    manual.page.analysisStatus = "idle";
    if (column) {
      manual.page.inpaintedImagePath = "work.png";
      manual.page.inpaintMaskPath = "mask.png";
      manual.page.maskProvenance = "actual-mask";
    }
    const first = stored.proof();
    const second = manual.proof();
    if (!first || !second) throw Error("missing verified title");
    const r = rect(manual.peer.bbox, manual.page);
    const a = first(stored.peer.id, r),
      b = second(manual.peer.id, r);
    if (!a || !b) throw Error("missing peer mask");
    expect(Buffer.from(b.data).equals(a.data)).toBe(true);
    expect(
      Buffer.from(manual.plan.modelMask.data).equals(
        stored.plan.modelMask.data,
      ),
    ).toBe(true);
    expect(
      Buffer.from(manual.plan.compositeMask.data).equals(
        stored.plan.compositeMask.data,
      ),
    ).toBe(true);
    expect(manual.plan.constraint).toBe(manual.plan.compositeMask);
    expect(manual.page.analysisStatus).toBe("idle");
  },
);
function scanned({ page }: Sample) {
  page.analysisStatus = "idle";
  const run = page.pageWorkflow;
  if (!run) throw Error("missing OCR receipt");
  return run;
}
const negatives: [string, (s: Sample) => unknown, boolean?][] = [
  [
    "reworked paper",
    (s) => {
      s.page.analysisStatus = "idle";
      s.page.maskProvenance = "retouch-updated";
    },
  ],
  [
    "an inferred prior mask",
    (s) => {
      s.page.analysisStatus = "idle";
      s.page.maskProvenance = "derived-diff";
    },
    true,
  ],
  [
    "a pending translation",
    (s) => {
      s.page.analysisStatus = "idle";
      s.page.translationCompletion = {
        workflow: "erase-original",
        status: "pending",
      };
    },
  ],
  [
    "an interrupted scan",
    (s) => {
      const step = scanned(s).steps.ocr;
      if (!step) throw Error("missing OCR step");
      step.status = "failed";
    },
  ],
  [
    "a longer pending workflow",
    (s) => {
      scanned(s).stages = ["detect", "ocr", "translate"];
    },
  ],
  [
    "an empty detection",
    (s) => {
      scanned(s).emptyDetectionKey = "old";
    },
  ],
  [
    "unresolved review findings",
    (s) => {
      scanned(s).findings.push({ blockId: s.peer.id, rule: "review" });
    },
  ],
  [
    "earlier workflow erasures",
    (s) => {
      s.page.analysisStatus = "idle";
      s.page.erasedWorkflowRegions = { [s.peer.id]: "still-here" };
    },
  ],
  [
    "an idle page with an error",
    (s) => {
      s.page.analysisStatus = "idle";
      s.page.lastError = "error";
    },
  ],
  [
    "an idle page without a receipt",
    (s) => {
      s.page.analysisStatus = "idle";
      s.page.pageWorkflow = undefined;
    },
  ],
  [
    "an idle page with translated peer",
    (s) => {
      s.page.analysisStatus = "idle";
      s.peer.translatedText = "edited";
    },
  ],
  [
    "an idle page with a modified source",
    (s) => {
      s.page.analysisStatus = "idle";
      s.peer.sourceText += "x";
    },
    true,
  ],
  [
    "an idle selection moved by a fraction",
    (s) => {
      s.page.analysisStatus = "idle";
      s.b.bbox = { ...s.b.bbox, x: s.b.bbox.x + 0.001 };
    },
  ],
  [
    "work in progress",
    (s) => {
      s.page.analysisStatus = "running";
    },
  ],
  [
    "failed analysis",
    (s) => {
      s.page.analysisStatus = "failed";
    },
  ],
  ["unrelated role", (s) => (s.b.textRole = "ordinary")],
  ["moved source", (s) => (s.b.bbox.x += 0.001)],
  [
    "moved render",
    (s) =>
      Object.assign(s.b, {
        renderBboxSpace: "normalized_1000",
        renderBbox: { ...s.b.bbox, y: s.b.bbox.y + 0.001 },
      }),
  ],
  [
    "pixel-based render",
    (s) =>
      Object.assign(s.b, { renderBboxSpace: "pixels", renderBbox: s.b.bbox }),
  ],
  ["rotation", (s) => (s.b.rotationDeg = 0.001)],
  ["small area", (s) => (s.b.bbox = box(40, 120, 160, 150))],

  [
    "two regions",
    (s) => s.review.manualRegions.push({ ...s.review.manualRegions[0] }),
  ],
  ["stale linkage", (s) => (s.review.resolvedRegions[0].blockId = "other")],
  [
    "duplicate binding",
    (s) =>
      s.review.resolvedRegions.push({
        ...s.review.resolvedRegions[0],
        blockId: "extra",
      }),
  ],
  ["a dismissed selection", (s) => (s.review.dismissedRegionIds = ["past"])],
  ["mismatched page", (s) => s.page.width++],
  ["a changed peer", (s) => (s.peer.translatedText = "보관")],
  ["manual label style", (s) => s.peer.fontSizePx++],
  [
    "a second transformed sound",
    (s) => s.page.blocks.push({ ...s.b, id: "peer", rotationDeg: 35 }),
  ],
  ["a stale OCR run", (s) => (s.page.pageWorkflow = undefined)],
  [
    "a shared mask",
    (s) => (s.options.sharedInpaintGroupIdsByBlock = { [s.b.id]: ["shared"] }),
  ],
  ["an altered block list", (s) => (s.options.blockId = "other")],
  [
    "a selected subset",
    (s) => {
      s.options.blockId = undefined;
      s.options.blockIds = ["other"];
    },
  ],
  ["wide word outside the scale", (s) => (s.b.sourceText = "風の中の人の物語")],
  ["a short Latin word", (s) => (s.b.sourceText = "abc")],
  ["distinct spelling", (s) => (s.b.sourceText = "光線")],
  ["wrong suffix", (s) => (s.b.sourceText = "秋の風景"), true],
  ["missing native ownership", (s) => s.full.data.fill(0)],
  [
    "missing measured source",
    (s) => (s.plan.usesTypographySegmentation = false),
  ],
  ["an absent detector", (s) => (s.options.typographySegmentation = undefined)],
  [
    "a neighbouring balloon",
    (s) =>
      s.seg.detections.push(
        makeFilledDetection("bubble", 1, [11, 21, 100, 198]),
      ),
  ],
  ["an extra hit of similar size", (s) => s.seg.detections.push(s.title)],
  ["missing printed shape", (s) => s.logits.fill(-1)],
  ["sparse printed shape", (s) => s.logits.fill(-1, 0, at(0, 250))],
  ["missing opacity", (s) => (s.source[at(88, 160) * 4 + 3] = 30)],
  ["an ambiguous score", (s) => (s.other.confidence = s.peer.confidence)],
  ["a disconnected detection", (s) => (s.title.score = 0.84)],
  [
    "a nonmatching original extent",
    (s) => {
      s.peer.bbox = box(60, 139, 80, 80);
      if (s.peer.workflowOrigin)
        s.peer.workflowOrigin.geometryKey = workflowRegionKey(s.page, s.peer);
      s.seal();
    },
  ],
  ["flat lettering", (s) => s.source.fill(255)],
  [
    "monochrome drawing",
    (s) => {
      for (let i = 0; i < n; i++)
        if (s.logits[i] < 0) s.source.set(paper, 4 * i);
    },
  ],
  ["same colour letters", (s) => s.fill(164, 187, 7, 44, warm, s.side), true],
  ["contact with the frame", (s) => s.fill(228, 160, 3, 23, warm), true],
  ["contact with neighbouring ink", (s) => s.fill(182, 190, 48, 3, warm), true],
  [
    "loose tips",
    (s) => {
      for (let y = 203; y < 455; y += 40)
        for (let x = 230; x < 285; x += 10) s.fill(x, y, 3, 3, warm);
    },
    true,
  ],
];
it.each(negatives)("retains ownership with %s", (_name, edit, column) => {
  const s = fixture(column);
  edit(s);
  const before = s.full.data.slice();
  expect(s.proof()).toBeUndefined();
  expect(s.plan.modelMask).toBe(s.full);
  expect(s.plan.compositeMask).toBe(s.full);
  expect(s.plan.constraint).toBe(s.full);
  expect(Buffer.from(s.full.data).equals(before)).toBe(true);
  expect(s.plan.featherPx).toBe(8);
});
it("validates exact aligned sources and accepts a single explicit ID", () => {
  const s = fixture(true);
  s.options.blockId = undefined;
  s.options.blockIds = [s.b.id];
  s.b.renderBboxSpace = "normalized_1000";
  s.b.renderBbox = { ...s.b.bbox };
  s.logits[at(243, 184)] = -1;
  expect(s.proof()).toBeTypeOf("function");
});
it("accepts other contrasting inks and protects a neighbouring character", () => {
  const s = fixture(true);
  for (let j = 0; j < n; j++) {
    const a = 4 * j,
      m = s.source[a];
    s.source[a] = s.source[a + 2];
    s.source[a + 2] = m;
  }
  expect(s.proof()).toBeTypeOf("function");
});
it("retains an earlier background and a successful secondary sound on rollback", () => {
  const { page, c, result, paste, source, check } = action(false, false);
  const sibling: Block = {
    ...page.blocks[2],
    id: "secondary",
    bbox: box(458, 490, 38, 60),
  };
  page.blocks.push(sibling);
  c.validationBlockIds.push(sibling.id);
  const good = at(469, 515);
  result[good * 4] ^= 63;
  const expected = result[good * 4];
  c.pageMask.fill(1);
  const i = at(check.ink.bounds.x + 10, check.ink.bounds.y + 10);
  result[i * 4] ^= 34;
  paste();
  expect(result[good * 4]).toBe(expected);
  expect(result[i * 4]).toBe(source[i * 4]);
  expect(c.pageMask[good]).toBe(1);
  expect(c.pageMask[i]).toBe(0);
});
it("never rolls back another selection that extends into this measured title", () => {
  const { page, c, result, paste, source } = action(false, false);
  const sibling: Block = {
    ...page.blocks[2],
    id: "secondary",
    bbox: box(391, 202, 48, 42),
  };
  page.blocks.push(sibling);
  c.validationBlockIds.push(sibling.id);
  c.pageMask.fill(1);
  const i = at(398, 217);
  result[i * 4] ^= 34;
  paste();
  expect(result[i * 4]).not.toBe(source[i * 4]);
  expect(c.pageMask[i]).toBe(1);
});
it("preserves masked-out pixels while blending near a white edge", () => {
  const { result, paste, source, c } = action(true, false);
  source.set([12, 10, 8, 255], 4 * at(225, 159));
  const owner = c.inpaintCompositeMasks[0];
  for (let y = 160; y < 520; y++)
    for (let x = 160; x < 360; x++) {
      const j = (y - 160) * 200 + x - 160;
      if (!owner.data[j]) continue;
      const i = at(x, y);
      c.pageMask[i] = Number(x !== 230);
      result.set([70, 60, 50, 255], 4 * i);
      if (x === 225) source.set([12, 10, 8, 255], 4 * (i - width));
    }
  paste();
  let d = 0;
  while (d < 360 && !owner.data[d * 200 + 70]) d++;
  expect(result[4 * at(230, d + 160)]).toBe(70);
});
it("leaves a title touching the page edge without inventing a halo", () => {
  const { result, paste, source, c } = action(true, false);
  const owner = c.inpaintCompositeMasks[0];
  owner.bounds = { ...owner.bounds, y: 0 };
  result.fill(52);
  const before = Buffer.from(source);
  paste();
  expect(source.equals(before)).toBe(true);
});
it("declines a page-sized OCR peer even if it contains the entire title", () => {
  const s = fixture(),
    wide = 2 * width;
  s.page.width = wide;
  s.options.width = wide;
  s.seg.imageWidth = wide;
  for (const box of [s.b.bbox, s.review.manualRegions[0].bbox, s.other.bbox]) {
    box.x /= 2;
    box.w /= 2;
  }
  s.peer.bbox = { x: 0, y: 0, w: 1000, h: 1000 };
  for (const b of [s.peer, s.other])
    if (b.workflowOrigin)
      b.workflowOrigin.geometryKey = workflowRegionKey(s.page, b);
  s.seal();
  s.options.bitmap = Buffer.alloc(wide * height * 4);
  for (let y = 0; y < height; y++)
    s.source.copy(
      s.options.bitmap,
      4 * y * wide,
      4 * y * width,
      4 * (y + 1) * width,
    );
  for (const mark of [s.title, s.label]) {
    const logits = new Float32Array(wide * height).fill(-1);
    const src = mark === s.title ? s.logits : s.side;
    for (let y = 0; y < height; y++)
      logits.set(src.subarray(y * width, (y + 1) * width), y * wide);
    mark.mask = { width: wide, height, logits };
  }
  expect(s.proof()).toBeUndefined();
  expect(s.context.coverChecks?.has(s.b.id)).toBe(true);
});
it("declines a mark without a valid original raster", () => {
  const s = fixture();
  s.title.mask = undefined;
  expect(titleInstance(s.title, s.page, s.bounds)).toBeUndefined();
});
it("keeps a reviewed vertical OCR peer ambiguous when two unchanged detections overlap", () => {
  const s = fixture(true);
  s.b.sourceText = s.peer.sourceText;
  s.b.bbox = box(184, 160, 124, 360);
  s.review.manualRegions[0].bbox = { ...s.b.bbox };
  s.b.renderBbox = { ...s.b.bbox };
  s.b.renderBboxSpace = "normalized_1000";
  s.other.bbox = { ...s.peer.bbox };
  if (s.other.workflowOrigin)
    s.other.workflowOrigin.geometryKey = workflowRegionKey(s.page, s.other);
  s.seal();
  const c = buildPatternPageMask(s.options);
  expect(c.reviewedTitle).toBeUndefined();
});
it("does not introduce a check for an unrelated direct selection", () => {
  const s = fixture();
  s.direct();
  s.b.sourceText = "!";
  expect(s.proof()).toBeUndefined();
  expect(s.context.coverChecks).toBeUndefined();
});
it("retains a successful measured horizontal title", () => {
  const { source, result, paste, c } = action(false, false);
  result.fill(86);
  paste();
  expect(result.equals(source)).toBe(false);
  expect(c.pageMask.some(Boolean)).toBe(true);
});
it.each([true, false])(
  "keeps a smaller selection incomplete only when its letters are protected (%s)",
  (blocked) => {
    const s = fixture();
    s.peer.translatedText = "사용자 편집";
    s.b.bbox = box(40, 120, 160, 215);
    s.review.manualRegions[0].bbox = { ...s.b.bbox };
    if (!blocked) {
      s.peer.bbox = box(420, 321, 20, 20);
    }
    const c = buildPatternPageMask(s.options);
    const check = c.coverChecks?.get(s.b.id);
    expect(check?.protectedOnly).toBe(true);
    const result = Buffer.from(s.source);
    const m = c.inpaintCompositeMasks[0],
      r = m.bounds;
    let background = 0;
    for (let j = 0; j < m.data.length; j++) {
      if (!m.data[j]) continue;
      const x = r.x + (j % r.w),
        y = r.y + Math.floor(j / r.w),
        i = at(x, y);
      if (x >= 40 && x < 200 && y >= 120 && y < 335 && s.logits[i] < 0) {
        background++;
        c.pageMask[i] = 1;
        result[4 * i] ^= 65;
      }
    }
    expect(background).toBeGreaterThan(0);
    pasteMeasuredPaper(c, result, width, {
      page: s.page,
      working: { width, height, bitmap: s.source },
      options: { ...s.options, inpaintingEngine: { model: "ideogram-4.6-q4" } },
      runner: { illustratedTitleOptions },
    });
    expect(result.equals(s.source)).toBe(blocked);
    expect(c.pageMask.some(Boolean)).toBe(!blocked);
  },
);

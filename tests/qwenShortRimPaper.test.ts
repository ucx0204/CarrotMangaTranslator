import { strict as assert } from "node:assert";
import { it } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { completeWorkflowReceipt } from "../src/main/application/pageWorkflowReceipts";
import {
  workflowRegionKey,
  workflowStageKey,
} from "../src/shared/pageWorkflowPolicy";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { retryDialoguePaper } from "../src/main/inpainting/qwenDialoguePaperRetry";
import {
  initialDialogueRun,
  translatedQwenPage,
} from "../src/main/inpainting/qwenAutomaticDialogue";
import { measureShortRim } from "../src/main/inpainting/qwenShortRimPaper";
import { bboxToPixelRect } from "../src/main/inpainting/maskGeometry";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { PageWorkflowReceipt } from "../src/shared/pageWorkflowReceipt";

const width = 128,
  height = 144;
const word = { x: 44, y: 28, w: 28, h: 60 };
const at = (x: number, y: number) => y * width + x;
const coordinate = (x: number, y: number) => at(x + word.x, y + word.y);
const local = (x: number, y: number) => y * word.w + x;
const rect = {
  x: (word.x * 1000) / width,
  y: (word.y * 1000) / height,
  w: (word.w * 1000) / width,
  h: (word.h * 1000) / height,
};
type Input = Parameters<typeof buildPatternPageMask>[0];

function translated(drop: boolean) {
  let page: MangaPage = {
    ...makePage(),
    width,
    height,
    analysisStatus: "completed",
  };
  const b = page.blocks[0];
  b.bbox = { ...rect };
  b.textRole = "ordinary";
  b.sourceFontFacePx = 16;
  b.sourceFontSizeConfidence = 0.88;
  b.workflowOrigin = {
    geometryKey: workflowRegionKey(page, b),
    initialFontSize: 16,
  };
  b.sourceText = "ABC";
  b.translatedText = "result";
  const recognized = { ...b, translatedText: "" };
  const before = drop
    ? [{ ...recognized, id: "removed", sourceText: "unused" }, recognized]
    : [recognized];
  const stages: NonNullable<PageWorkflowReceipt["stages"]> = [
    "detect",
    "ocr",
    "translate",
    "typography",
    "layout",
  ];
  const receipt: PageWorkflowReceipt = {
    runId: "auto",
    planKey: "plan",
    stages,
    steps: {},
    findings: [],
  };
  const empty = { ...page, blocks: [] };
  const detected = {
    ...page,
    blocks: before.map((k) => ({ ...k, sourceText: "" })),
  };
  const read = { ...page, blocks: before };
  const chain = [empty, detected, read, page, page, page];
  for (const [i, stage] of stages.entries()) {
    page = completeWorkflowReceipt(
      page.pageWorkflow ?? receipt,
      chain[i],
      chain[i + 1],
      stage,
    );
  }
  b.bubbleLayout = {
    version: 1,
    direction: "horizontal",
    origin: "detected",
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
    insetRatio: 0,
    confidence: 0.92,
    modelId: "layout",
    sourceImageRevision: "scan",
  };
  b.renderBbox = { ...rect };
  b.renderBboxSpace = "normalized_1000";
  assert(page.pageWorkflow);
  return { page, b, receipt: page.pageWorkflow };
}

function fixture(drop = true) {
  const { page, b, receipt } = translated(drop);
  const bitmap = Buffer.alloc(width * height * 4, 255);
  for (let i = 0; i < bitmap.length; i += 4) bitmap[i] = 254;
  const owner = { bounds: word, data: new Uint8Array(word.w * word.h).fill(1) };
  const logits = new Float32Array(width * height).fill(-10);
  const text = makeFilledDetection("text", 0, [
    word.x,
    word.y,
    word.x + word.w,
    word.y + word.h,
  ]);
  text.mask = { width, height, logits };
  const sg = { imageWidth: width, imageHeight: height, detections: [text] };
  function draw(
    x: number,
    y: number,
    w: number,
    h: number,
    g: number,
    detected = false,
  ) {
    for (let k = y; k < y + h; k++)
      for (let j = x; j < x + w; j++) {
        const p = coordinate(j, k);
        bitmap.fill(g, p * 4, p * 4 + 3);
        logits[p] = detected ? 10 : -10;
      }
  }
  function letter(row: number, weight: number, dx = 0) {
    const y = row * 20 + 4;
    draw(8 + dx, y, weight, 12, 55, true);
    draw(20 + dx - weight, y, weight, 12, 55, true);
    draw(8 + dx, y + 5, 12, weight, 55, true);
  }
  draw(-14, -14, 14, 88, 172);
  draw(-14, -14, 56, 11, 172);
  draw(0, -14, 2, 88, 43);
  draw(26, 24, 14, 2, 75);
  letter(0, 2);
  letter(1, 3);
  letter(2, 4);
  draw(7, 6, 1, 3, 227);
  bitmap[4 * coordinate(9, 5)] = 65;
  const o: Input = {
    page,
    bitmap,
    width,
    height,
    conditionOnTypography: true,
    mode: "flux-region",
    measureIdeogramOutline: false,
    measureQwenBrush: true,
    typographySegmentation: sg,
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    bubbleLayoutConstraintBlockIds: [b.id],
  };
  const direct = () =>
    retryDialoguePaper(
      undefined,
      { ...o, selectedDialogue: new Set(page.blocks.map((z) => z.id)) },
      b,
      word,
      () => undefined,
    );
  const original = () => translatedQwenPage(o, bboxToPixelRect);
  return {
    o,
    page,
    b,
    receipt,
    owner,
    logits,
    text,
    sg,
    bitmap,
    draw,
    letter,
    direct,
    original,
  };
}
type Sample = ReturnType<typeof fixture>;

it("reproduces the same short patch before layout only in a fresh automatic run", () => {
  for (const drop of [false, true]) {
    const f = fixture(drop);
    const expected = buildPatternPageMask(f.o);
    f.o.blockIds = [f.b.id];
    f.receipt.stages = [
      "detect",
      "ocr",
      "translate",
      "typography",
      "erase",
      "layout",
    ];
    delete f.receipt.steps.layout;
    assert.equal(f.direct(), undefined);
    const {
      bubbleLayout: _layout,
      renderBbox: _box,
      renderBboxSpace: _space,
      ...b
    } = f.b;
    const page = { ...f.page, blocks: [b] };
    f.o.workflowDialogueRunId = initialDialogueRun(
      page,
      f.receipt,
      f.o.blockIds,
    );
    assert.equal(f.o.workflowDialogueRunId, "auto");
    assert(f.original());
    assert.deepEqual(buildPatternPageMask(f.o), expected);
    f.o.workflowDialogueRunId = "different";
    assert.equal(f.direct(), undefined);
    f.o.workflowDialogueRunId = "auto";
    f.b.bold = !f.b.bold;
    assert(!f.original());
    assert.equal(f.direct(), undefined);
  }
});

it("reconstructs a short column from measured paper after an empty translation is dropped", () => {
  const f = fixture();
  assert(f.original());
  const patch = f.direct();
  assert(patch);
  assert.deepEqual(Array.from(patch.pixels), [254, 255, 255]);
  const old = buildPatternPageMask({ ...f.o, blockIds: [f.b.id] });
  assert.equal(old.inpaintWindows.length, 1);
  const result = buildPatternPageMask(f.o);
  assert.equal(result.inpaintWindows.length, 0);
  assert.deepEqual(result.validationBlockIds, [f.b.id]);
  assert.deepEqual(result.validationWindowMasks[0], patch);
  const out = Buffer.from(f.bitmap);
  pasteMeasuredPaper(result, out, width);
  for (let i = 0; i < result.pageMask.length; i++) {
    const x = (i % width) - word.x,
      y = Math.floor(i / width) - word.y;
    const hit = f.logits[i] > 0 || (x === 7 && y >= 6 && y < 9);
    assert.equal(!!result.pageMask[i], hit);
    assert.equal(
      out.readUInt32LE(i * 4),
      hit ? 0xfffffffe : f.bitmap.readUInt32LE(i * 4),
    );
  }
  assert.throws(
    () => buildPatternPageMask({ ...f.o, signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
});

it("verifies both source stages, the translation and styles on each fresh attempt", () => {
  const f = fixture(false);
  assert(f.direct());
  const { detect, ocr } = f.receipt.steps;
  assert(detect && ocr);
  assert.equal(detect.outputKey, workflowStageKey(f.page, "detect"));
  assert.equal(ocr.outputKey, workflowStageKey(f.page, "ocr"));
  delete detect.resumeKey;
  delete ocr.resumeKey;
  assert(f.direct());
  ocr.resumeKey = "stale";
  assert(!f.direct());
  delete ocr.resumeKey;
  f.b.bold = !f.b.bold;
  assert(!f.direct());
});

function rejects(edits: ((f: Sample) => void)[]) {
  for (const edit of edits) {
    const f = fixture();
    edit(f);
    assert.equal(f.direct(), undefined, edit.toString());
  }
}

it("does not trust stale receipts, manual geometry, legacy blanks or previous results", () => {
  rejects([
    (f) => {
      delete f.page.pageWorkflow;
    },
    (f) => {
      delete f.receipt.stages;
    },
    (f) => {
      f.receipt.stages = ["ocr"];
    },
    (f) => {
      delete f.receipt.steps.layout;
    },
    (f) => {
      f.receipt.steps.erase = {
        status: "completed",
        inputKey: "x",
        outputKey: "y",
      };
    },
    (f) => {
      const { ocr } = f.receipt.steps;
      assert(ocr);
      ocr.resumeKey = "stale";
    },
    (f) => {
      const { detect } = f.receipt.steps;
      assert(detect);
      detect.inputKey = detect.outputKey;
    },
    (f) => {
      const { detect } = f.receipt.steps;
      assert(detect);
      detect.outputKey = workflowStageKey(f.page, "detect");
    },
    (f) => {
      const { translate } = f.receipt.steps;
      assert(translate);
      translate.resumeKey = "stale";
    },
    (f) => {
      const { layout } = f.receipt.steps;
      assert(layout);
      layout.inputKey = "bad";
    },
    (f) => {
      f.b.translatedText = "";
    },
    (f) => {
      Reflect.deleteProperty(f.b, "translatedText");
    },
    (f) => {
      f.b.bbox.x++;
    },
    (f) => {
      f.b.fontSizePx++;
    },
    (f) => {
      f.b.textRole = "sound";
    },
    (f) => {
      f.b.inpaintExcluded = true;
    },
    (f) => {
      f.page.inpaintedImagePath = "old";
    },
    (f) => {
      f.page.inpaintMaskPath = "old";
    },
    (f) => {
      f.page.erasedWorkflowRegions = {};
    },
    (f) => {
      delete f.b.renderBbox;
    },
    (f) => {
      assert(f.b.renderBbox);
      f.b.renderBbox.y += 20;
    },
    (f) => {
      assert(f.b.bubbleLayout);
      f.b.bubbleLayout.origin = "manual";
    },
    (f) => {
      assert(f.b.bubbleLayout);
      delete f.b.bubbleLayout.sourceImageRevision;
    },
  ]);
  const f = fixture();
  delete f.b.bubbleLayout;
  delete f.b.renderBbox;
  delete f.b.renderBboxSpace;
  assert(!f.original());
  f.o.bubbleLayoutConstraintBlockIds = [];
  assert(f.original());
  delete f.o.sourceEraseConstraintsByBlock;
  Reflect.deleteProperty(f.b, "sourceText");
  assert(!f.original());
  assert.equal(
    measureShortRim(f.o, f.b, { frame: word, word, em: 16 }, () =>
      assert.fail("a missing reading cannot register ink"),
    ),
    undefined,
  );
  const stale = fixture();
  delete stale.o.sourceEraseConstraintsByBlock;
  assert(!stale.original());
});

it("keeps partial and manual erasure, shared text and every unowned pixel out", () => {
  rejects([
    (f) => {
      delete f.b.sourceFontSizeConfidence;
    },
    (f) => {
      f.o.blockId = f.b.id;
    },
    (f) => {
      f.o.blockIds = [f.b.id];
    },
    (f) => {
      f.o.excludedBlockIds = [f.b.id];
    },
    (f) => {
      f.o.measureIdeogramOutline = true;
      f.o.measureQwenBrush = false;
    },
    (f) => {
      f.o.sharedInpaintGroupIdsByBlock = { [f.b.id]: ["g"] };
    },
    (f) => {
      f.o.sourceEraseConstraintsByBlock = {
        ...f.o.sourceEraseConstraintsByBlock,
        peer: f.owner,
      };
    },
    (f) => {
      f.owner.data[local(9, 4)] = 0;
    },
    (f) => {
      f.owner.data[local(7, 7)] = 0;
    },
    (f) => {
      f.page.blocks.push({ ...f.b, id: "nearby" });
    },
    (f) => {
      f.sg.detections.push(f.text);
    },
    (f) => {
      f.sg.detections.push({ ...f.text, label: "onomatopoeia" });
    },
    (f) => {
      f.logits.fill(10);
    },
    (f) => {
      f.logits.fill(-10);
    },
    (f) => {
      f.logits[coordinate(24, 9)] = 10;
    },
    (f) => {
      f.b.sourceFontSizeConfidence = 0.5;
    },
    (f) => {
      f.b.sourceFontFacePx = 22;
    },
    (f) => {
      f.b.sourceFontFacePx = 11;
    },
    (f) => {
      f.b.sourceText = "...";
    },
    (f) => {
      f.b.sourceText = "？！";
    },
    (f) => {
      f.b.sourceText = "A";
    },
    (f) => {
      f.b.confidence = 0.2;
    },
  ]);
});

it("preserves disconnected marks, repeated ornaments and nearby pen strokes", () => {
  rejects([
    (f) => {
      f.draw(8, 4, 12, 12, 255);
      f.draw(9, 5, 7, 3, 51, true);
      f.draw(9, 5, 3, 5, 51, true);
    },
    (f) => {
      f.draw(8, 24, 12, 12, 255);
      f.draw(8, 30, 3, 12, 61, true);
      f.draw(17, 30, 3, 12, 61, true);
      f.draw(8, 34, 12, 3, 61, true);
    },
    (f) => {
      f.draw(0, 0, word.w, word.h, 255);
    },
    (f) => {
      f.draw(0, -10, 2, 80, 255);
      f.draw(26, 24, 14, 2, 255);
    },
    (f) => {
      f.draw(3, 19, 2, 1, 88, true);
    },
    (f) => {
      f.draw(8, 4, 12, 12, 63, true);
    },
    (f) => {
      f.draw(8, 4, 12, 12, 253);
      f.letter(0, 2, 6);
    },
    (f) => {
      f.draw(8, 4, 12, 12, 253);
      f.letter(0, 2, 5);
    },
    (f) => {
      f.draw(8, 4, 12, 12, 253);
      f.letter(0, 2, -2);
    },
    (f) => {
      f.draw(8, 4, 12, 12, 253);
      f.draw(8, 4, 3, 7, 51, true);
    },
    (f) => {
      f.draw(8, 4, 12, 12, 253);
    },
    (f) => {
      f.draw(7, 0, 1, 55, 76, true);
    },
    (f) => {
      f.draw(0, 13, 9, 1, 44, true);
    },
    (f) => {
      f.draw(7, 2, 1, 2, 77, true);
    },
    (f) => {
      f.draw(8, 4, 4, 3, 66, false);
    },
    (f) => {
      f.draw(8, 4, 5, 4, 170, false);
    },
    (f) => {
      f.draw(8, 4, 12, 5, 55, false);
    },
    (f) => {
      for (let r = 0; r < 3; r++) {
        f.draw(8, 20 * r + 4, 12, 12, 255);
        f.letter(r, 2);
      }
    },
    (f) => {
      for (let y = 0; y < 60; y += 3)
        for (let x = 0; x < 28; x += 3) f.draw(x, y, 1, 1, 140);
    },
  ]);
});

it("rejects colored stock, translucent fringes, pale rules and low contrast texture", () => {
  rejects([
    (f) => {
      f.bitmap[4 * coordinate(9, 5)] = 245;
    },
    (f) => {
      f.bitmap[4 * coordinate(7, 7) + 3] = 188;
    },
    (f) => {
      f.bitmap[4 * coordinate(-3, -3) + 3] = 240;
    },
    (f) => {
      f.draw(5, 30, 1, 4, 207);
    },
    (f) => {
      f.draw(0, 0, 28, 60, 246);
    },
    (f) => {
      for (let i = 0; i < f.bitmap.length; i += 4)
        if (f.bitmap[i + 1] === 255) f.bitmap[i] = 249;
    },
    (f) => {
      for (let y = 0; y < 60; y += 4)
        for (let x = 4; x < 28; x += 4) f.draw(x, y, 1, 1, 246);
    },
    (f) => {
      for (let y = 0; y < 60; y++) f.draw(22, y, 4, 1, 253 - y / 10);
    },
  ]);
});

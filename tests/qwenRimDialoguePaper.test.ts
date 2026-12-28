import { strict as assert } from "node:assert";
import { it } from "vitest";
import {
  automaticQwenPaper,
  makeFilledDetection,
  makePage,
} from "./koharuTypographyMask.fixture";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { retryDialoguePaper } from "../src/main/inpainting/qwenDialoguePaperRetry";
import { measureQwenRimPaper } from "../src/main/inpainting/qwenRimDialoguePaper";
import { expandRect } from "../src/main/inpainting/maskGeometry";

const width = 160,
  height = 224;
const word = { x: 32, y: 40, w: 64, h: 144 };
const at = (x: number, y: number) => y * width + x;
const local = (x: number, y: number) => (y - word.y) * word.w + x - word.x;
type Input = Parameters<typeof buildPatternPageMask>[0];

function fixture(em = 20) {
  const page = { ...makePage(), width, height },
    b = page.blocks[0];
  b.bbox = { x: 200, y: 40e3 / height, w: 400, h: 144e3 / height };
  b.textRole = "ordinary";
  b.sourceText = "ABCDEF";
  b.sourceFontFacePx = em;
  b.bubbleLayout = {
    version: 1,
    direction: "vertical",
    origin: "detected",
    regions: [],
    insetRatio: 0,
    confidence: 1,
  };
  b.workflowOrigin = {
    initialFontSize: em,
    geometryKey: workflowRegionKey(page, b),
  };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const owner = { bounds: word, data: new Uint8Array(word.w * word.h).fill(1) };
  const text = makeFilledDetection("text", 0, [32, 40, 96, 184]);
  const logits = new Float32Array(width * height).fill(-10);
  text.mask = { width, height, logits };
  function mark(
    x: number,
    y: number,
    w: number,
    h: number,
    g: number,
    detected = false,
  ) {
    for (let v = y; v < y + h; v++)
      for (let u = x; u < x + w; u++) {
        const p = at(u, v);
        bitmap.fill(g, 4 * p, 4 * p + 3);
        logits[p] = detected ? 10 : -10;
      }
  }
  mark(0, 0, width, height, 253);
  // The two dark banks disagree with the clean paper on the opposite banks.
  mark(18, 26, 14, 172, 164);
  mark(32, 26, 78, 14, 164);
  mark(32, 26, 4, 172, 22);
  for (let y = 40; y < 184; y++) owner.data.fill(0, local(32, y), local(36, y));
  for (let y = 46; y < 178; y += 22) {
    mark(38, y, 11, 13, 40, true);
    mark(43, y + 5, 2, 4, 253);
    mark(49, y, 1, 13, 199);
    mark(37, y, 1, 13, 203);
    mark(51, y + 1, 1, 3, 241);
  }
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [text],
  };
  const o: Input = {
    page,
    width,
    height,
    bitmap,
    conditionOnTypography: true,
    mode: "flux-region",
    typographySegmentation: segmentation,
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    bubbleLayoutConstraintBlockIds: [b.id],
  };
  automaticQwenPaper(o);
  const retry = (changes: Partial<Input> = {}) =>
    retryDialoguePaper(
      undefined,
      { ...o, ...changes, selectedDialogue: new Set([b.id]) },
      b,
      word,
      () => undefined,
    );
  return { o, b, page, owner, text, bitmap, logits, mark, segmentation, retry };
}

function sideMarks() {
  const f = fixture(32);
  for (const y of [55, 92, 132, 157]) {
    f.mark(80, y, 1, 6, 48, true);
    f.mark(83, y, 1, 6, 65, true);
    f.mark(81, y + 5, 2, 1, 105, true);
  }
  return f;
}

it("uses measured stock for a rim crossing the word, keeping the detector and the entire drawing immutable", () => {
  const f = fixture();
  const before = buildPatternPageMask({ ...f.o, measureQwenBrush: false });
  assert.throws(
    () => buildPatternPageMask({ ...f.o, signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
  const plan = buildPatternPageMask(f.o);
  assert.equal(before.inpaintWindows.length, 1);
  assert.equal(plan.inpaintWindows.length, 0);
  assert.deepEqual(plan.validationBlockIds, [f.b.id]);
  const patch = plan.measuredPaper?.[0].patch;
  assert(patch);
  assert.deepEqual(Array.from(patch.pixels), [253, 253, 253]);
  assert.equal(plan.validationWindowMasks[0], patch);
  const out = Buffer.from(f.bitmap);
  pasteMeasuredPaper(plan, out, width);
  for (let i = 0; i < plan.pageMask.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    if (!plan.pageMask[i]) {
      assert.equal(out.readUInt32LE(4 * i), f.bitmap.readUInt32LE(4 * i));
      assert(f.logits[i] < 0);
    } else {
      assert(
        x >= 38 && x <= 51 && y >= 46 && y < 169 && f.owner.data[local(x, y)],
      );
      assert.equal(out.readUInt32LE(4 * i), 0xfffdfdfd);
    }
  }
  assert.deepEqual(f.bitmap, fixture().bitmap);
  assert.deepEqual(f.logits, fixture().logits);
});

it("preserves one-pixel pen loops inside the text detection beside a heavy column", () => {
  const f = sideMarks();
  assert(f.retry());
  const plan = buildPatternPageMask(f.o),
    out = Buffer.from(f.bitmap);
  assert.equal(plan.inpaintWindows.length, 0);
  pasteMeasuredPaper(plan, out, width);
  assert.equal(out[at(39, 49) * 4], 253);
  for (let y = 40; y < 184; y++)
    for (let x = 75; x < 90; x++) {
      const p = at(x, y);
      assert.equal(plan.pageMask[p], 0);
      assert.equal(out.readUInt32LE(4 * p), f.bitmap.readUInt32LE(4 * p));
    }
  assert.equal(fixture(32).retry(), undefined);
  f.mark(54, 80, 1, 8, 76, true);
  assert.equal(f.retry(), undefined);
});

it("requires a fresh whole automatic pass, independent ownership and a single corroborating detection", () => {
  const f = fixture();
  assert(f.retry());
  for (const change of [
    { measureIdeogramOutline: true, measureQwenBrush: false },
    { measureQwenBrush: false },
    { blockId: f.b.id },
    { blockIds: [f.b.id] },
    { excludedBlockIds: [f.b.id] },
    { sourceEraseConstraintsByBlock: undefined },
    { sourceEraseConstraintsByBlock: {} },
    {
      sourceEraseConstraintsByBlock: {
        [f.b.id]: { ...f.owner, outlinedReading: f.owner },
      },
    },
    { sourceEraseConstraintsByBlock: { [f.b.id]: f.owner, peer: f.owner } },
    { sharedInpaintGroupIdsByBlock: { [f.b.id]: ["group"] } },
    { bubbleLayoutConstraintBlockIds: [] },
    { page: { ...f.page, inpaintedImagePath: "existing.png" } },
    { page: { ...f.page, analysisStatus: "idle" as const } },
    { typographySegmentation: undefined },
    {
      typographySegmentation: {
        ...f.segmentation,
        detections: [f.text, f.text],
      },
    },
    {
      typographySegmentation: {
        ...f.segmentation,
        detections: [
          f.text,
          makeFilledDetection("onomatopoeia", 1, [38, 46, 50, 70]),
        ],
      },
    },
  ])
    assert.equal(f.retry(change), undefined);
  const far = {
    bounds: { x: 90, y: 42, w: 2, h: 3 },
    data: new Uint8Array(6).fill(1),
  };
  assert(
    f.retry({
      sourceEraseConstraintsByBlock: { [f.b.id]: f.owner, peer: far },
    }),
  );
  f.logits.fill(10);
  assert.equal(f.retry(), undefined);
});

it("does not extend an owner or silently drop a detected stroke", () => {
  const f = fixture();
  f.owner.data[local(49, 50)] = 0;
  const patch = f.retry();
  assert(patch);
  assert.equal(
    patch.data[(50 - patch.bounds.y) * patch.bounds.w + 49 - patch.bounds.x],
    0,
  );
  f.owner.data[local(38, 50)] = 0;
  assert.equal(f.retry(), undefined);
  const g = fixture();
  for (let y = 46; y < 59; y++) g.owner.data[local(49, y)] = 0;
  assert.equal(g.retry(), undefined);
});

it("rejects ambiguous ink, screens, interior lines, damaged double borders and clipped type", () => {
  const veto = (mutate: (f: ReturnType<typeof fixture>) => void) => {
    const f = fixture();
    mutate(f);
    assert.equal(f.retry(), undefined);
  };
  veto((f) => f.mark(38, 46, 11, 13, 110));
  veto((f) => f.mark(35, 48, 4, 2, 13, true));
  veto((f) => f.mark(32, 40, 4, 144, 253));
  veto((f) => f.mark(60, 26, 2, 172, 26));
  veto((f) => f.mark(63, 55, 13, 8, 77));
  veto((f) => f.mark(78, 68, 3, 4, 64, true));
  veto((f) => {
    f.mark(76, 80, 1, 7, 32, true);
    f.mark(80, 80, 1, 7, 32, true);
    f.mark(77, 86, 3, 1, 32, true);
  });
  veto((f) => f.mark(55, 46, 1, 120, 12, true));
  veto((f) => f.mark(55, 41, 4, 4, 12, true));
  veto((f) => f.mark(56, 76, 1, 1, 184));
  veto((f) => f.mark(37, 41, 17, 50, 253));
  veto((f) => f.mark(32, 40, 3, 144, 20, true));
  veto((f) => f.mark(76, 46, 14, 122, 253, true));
  veto((f) => f.mark(91, 26, 4, 170, 0, true));
  veto((f) => f.owner.data.fill(1));
  veto((f) => f.mark(32, 26, 4, 172, 253));
  veto((f) => {
    f.mark(26, 30, 2, 160, 0);
    f.owner.data.fill(1);
  });
  veto((f) => f.logits.fill(-10));
  veto((f) => {
    for (let y = 42; y < 182; y += 3)
      for (let x = 58; x < 93; x += 3) f.mark(x, y, 1, 1, 55);
  });
  veto((f) => {
    for (let y = 46; y < 111; y += 16) f.mark(64, y, 1, 4, 66, true);
  });
  const f = fixture();
  f.mark(57, 45, 1, 1, 54);
  f.mark(21, 52, 2, 20, 16);
  f.mark(54, 52, 2, 2, 25, true);
  assert(f.retry());
});

it("leaves tinted, translucent, uneven and grey backgrounds to the original path", () => {
  const f = fixture();
  const edits = [
    (b: Buffer) => {
      b[at(77, 74) * 4] = 250;
    },
    (b: Buffer) => {
      b[at(77, 39) * 4 + 3] = 222;
    },
    (b: Buffer) => {
      b[at(77, 39) * 4 + 2] = 221;
    },
    (b: Buffer) => {
      b[at(77, 39) * 4] = 200;
    },
    (b: Buffer) => {
      b.fill(255);
    },
    (b: Buffer) => {
      for (let i = 0; i < b.length; i += 4)
        if (b[i] === 253) b.fill(247, i, i + 3);
    },
    (b: Buffer) => {
      for (let y = 40; y < 184; y++)
        for (let x = 60; x < 92; x++)
          b.fill(
            255 - Math.round((x - 60) / 6),
            at(x, y) * 4,
            at(x, y) * 4 + 3,
          );
    },
  ];
  for (const edit of edits) {
    const bitmap = Buffer.from(f.bitmap);
    edit(bitmap);
    assert.equal(f.retry({ bitmap }), undefined);
  }
});

it("rejects oversized grids and missing or implausible scales before registering ink", () => {
  const { o, b } = fixture();
  const frame = expandRect(word, width, height, 10);
  const fail = () => assert.fail("unexpected registration");
  for (const em of [undefined, 0, 90])
    assert.equal(
      measureQwenRimPaper(o, { ...b, sourceFontFacePx: em }, frame, fail),
      undefined,
    );
  assert.equal(
    measureQwenRimPaper(o, b, { ...frame, w: 640, h: 1220 }, fail),
    undefined,
  );
});

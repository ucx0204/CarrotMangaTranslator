import { strict as assert } from "node:assert";
import { it } from "vitest";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { measureQwenRimPaper } from "../src/main/inpainting/qwenRimDialoguePaper";
import { expandRect } from "../src/main/inpainting/maskGeometry";
import {
  width,
  height,
  word,
  at,
  local,
  fixture,
  sideMarks,
} from "./rimPaperScene.fixture";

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

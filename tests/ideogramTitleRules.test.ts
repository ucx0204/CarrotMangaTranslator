import { expect, it } from "vitest";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { preserveIdeogramRules } from "../src/main/inpainting/ideogramTitleRules";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";

function cover(vertical = false) {
  const width = vertical ? 176 : 400,
    height = vertical ? 400 : 176;
  const bounds = {
    x: 40,
    y: 40,
    w: vertical ? 96 : 320,
    h: vertical ? 320 : 96,
  };
  const size = width * height;
  const page = makePage();
  Object.assign(page, { width, height });
  const block = page.blocks[0];
  block.textRole = "sound";
  block.sourceText = "冬の物語";
  block.bbox = {
    x: 40000 / width,
    y: 40000 / height,
    w: (1000 * bounds.w) / width,
    h: (1000 * bounds.h) / height,
  };
  const source = Buffer.alloc(size * 4, 255);
  const at = (x: number, y: number) =>
    vertical ? (40 + x) * width + 40 + y : (40 + y) * width + 40 + x;
  function ink(x: number, y: number, color: number[], buffer: Buffer = source) {
    buffer.set(color, at(x, y) * 4);
  }
  function stripe(y: number, start = 50, end = 270, bgr = [118, 151, 171]) {
    for (let x = start; x < end; x++) {
      ink(x, y, bgr);
      for (const sign of [-1, 1]) {
        ink(x, y + sign, [177, 209, 222]);
        ink(x, y + sign * 2, [224, 244, 251]);
      }
    }
  }
  const context = createEmptyPatternMaskContext(width, height);
  const core = new Uint8Array(size);
  for (let row = 29; row < 68; row++)
    for (let j = 68; j < 252; j++) {
      if (j % 20 >= 8) continue;
      core[at(j, row)] = 1;
      ink(j, row, [80, 107, 118]);
    }
  stripe(8);
  stripe(86);
  const owner = core.slice();
  const mask = { bounds: { x: 0, y: 0, w: width, h: height }, data: owner };
  Object.assign(context, {
    inpaintWindows: [bounds],
    inpaintWindowMasks: [{ ...mask, data: core }],
    inpaintWindowGroupIds: [[]],
    inpaintWindowConstraints: [mask],
    inpaintCompositeMasks: [mask],
    inpaintCompositeFeatherPx: [0],
    inpaintSpeechBubbleWindows: [false],
    usesKoharuTypographyComposite: true,
    validationWindowMasks: [mask],
    validationBlockIds: [block.id],
    blocksErased: 1,
    pageMask: core.slice(),
  });
  const result = Buffer.from(source);
  for (let i = 0; i < size; i++)
    if (core[i]) result.fill(255, i * 4, i * 4 + 3);
  function lose(y: number, start = 130, end = 146) {
    for (let x = start; x < end; x++)
      for (let d = -2; d <= 2; d++) {
        ink(x, y + d, [252, 252, 252], result);
        context.pageMask[at(x, y + d)] = owner[at(x, y + d)] = 1;
      }
  }
  const apply = () =>
    preserveIdeogramRules({ source, result, context, width }, bounds);
  const engine: InpaintingEngine = {
    model: "ideogram-4.6-q8",
    backend: "cpu",
    runtimePath: "",
    runRootDir: "",
    async dispose() {},
    async inpaint() {},
  };
  const request: Parameters<typeof runPatternInpaintingEngine>[0] = {
    bitmap: result,
    width,
    height,
    maskContext: context,
    toneReference: { source, page },
    inputImagePath: page.imagePath,
    engine,
  };
  return {
    source,
    result,
    context,
    core,
    owner,
    at,
    lose,
    apply,
    ink,
    stripe,
    bounds,
    request,
    page,
    block,
    engine,
  };
}

it.each([false, true])(
  "preserves a pair of coloured title rules and both original shoulders (vertical %s)",
  async (vertical) => {
    const { source, result, context, at, lose, request } = cover(vertical);
    const clean = Buffer.from(result);
    const mask = context.pageMask.slice();
    lose(8);
    lose(86, 183, 202);
    await runPatternInpaintingEngine(request);
    expect(result.equals(clean)).toBe(true);
    expect(Buffer.from(context.pageMask).equals(mask)).toBe(true);
    expect(result.readUInt32LE(4 * at(137, 8))).toBe(
      source.readUInt32LE(4 * at(137, 8)),
    );
    expect(result.readUInt32LE(4 * at(124, 43))).not.toBe(
      source.readUInt32LE(4 * at(124, 43)),
    );
  },
);

it("leaves a one-sided loss and neighbouring artwork alone", () => {
  const { result, apply, lose, source, at, context, owner } = cover();
  const clean = Buffer.from(result);
  lose(8, 50, 54);
  lose(8);
  owner[at(135, 9)] = 0;
  context.pageMask[at(138, 10)] = 0;
  result[4 * at(140, 9) + 3] = 40;
  result.fill(30, 4 * at(144, 6), 4 * at(144, 6) + 3);
  const before = Buffer.from(result);
  apply();
  for (const i of [
    at(51, 8),
    at(135, 9),
    at(138, 10),
    at(140, 9),
    at(144, 6),
  ]) {
    expect(result.readUInt32LE(i * 4)).toBe(before.readUInt32LE(i * 4));
  }
  expect(result.readUInt32LE(at(140, 8) * 4)).toBe(
    clean.readUInt32LE(at(140, 8) * 4),
  );
  expect(result.readUInt32LE(at(140, 8) * 4)).toBe(
    source.readUInt32LE(at(140, 8) * 4),
  );
});

it.each([false, true])(
  "requires an intact flank on both sides, even by an endpoint (inner damage %s)",
  (interior) => {
    const s = cover();
    s.lose(8, 61, 66);
    if (interior) s.lose(8, 77, 86);
    const before = Buffer.from(s.result);
    s.apply();
    expect(s.result.equals(before)).toBe(true);
  },
);

type Scene = ReturnType<typeof cover>;
const invalidStripe: Array<[string, (s: Scene) => void]> = [
  ["an existing gap in the original", (s) => s.ink(149, 8, [255, 255, 255])],
  ["an opaque black panel border", (s) => s.stripe(8, 50, 270, [7, 7, 7])],
  ["a grey speed line", (s) => s.stripe(8, 50, 270, [144, 144, 144])],
  ["a discoloured patch", (s) => s.ink(139, 8, [30, 154, 185])],
  ["contrasting stripes", (s) => s.stripe(86, 50, 270, [66, 143, 167])],
  ["a missing shoulder", (s) => s.ink(142, 9, [255, 255, 255])],
  ["a transparent stripe", (s) => (s.source[4 * s.at(142, 8) + 3] = 0)],
  ["a transparent shoulder", (s) => (s.source[4 * s.at(142, 7) + 3] = 120)],
  ["repeated speed lines", (s) => s.stripe(18)],
  ["an absent lower rule", (s) => s.stripe(86, 50, 270, [255, 255, 255])],
  [
    "an unrelated short fragment",
    (s) => s.stripe(86, 50, 124, [255, 255, 255]),
  ],
  [
    "different extents",
    (s) => {
      s.stripe(86, 50, 270, [255, 255, 255]);
      s.stripe(86, 90, 230);
    },
  ],
  ["typography touching the line", (s) => (s.core[s.at(135, 11)] = 1)],
  [
    "any other window touching the line",
    (s) => {
      const mask = new Uint8Array(1).fill(1);
      s.context.inpaintWindowMasks.push({
        bounds: { x: 179, y: 46, w: 1, h: 1 },
        data: mask,
      });
    },
  ],
  ["a pair of bars without intervening type", (s) => s.core.fill(0)],
  [
    "an incomplete contrast loss",
    (s) => {
      s.ink(135, 8, [148, 178, 182]);
      s.ink(135, 8, [207, 207, 207], s.result);
    },
  ],
  ["a neighbouring colour edit", (s) => s.ink(139, 8, [74, 92, 141], s.result)],
  [
    "damage outside the recorded mask",
    (s) => (s.context.pageMask[s.at(139, 8)] = 0),
  ],
  ["an edited alpha channel", (s) => (s.result[4 * s.at(139, 8) + 3] = 0)],
  ["a large erased section", (s) => s.lose(8, 130, 230)],
  ["two distant repairs", (s) => s.lose(8, 221, 228)],
  ["a separate nearby loss", (s) => s.lose(8, 119, 120)],
  [
    "a dialogue window",
    (s) => (s.context.inpaintSpeechBubbleWindows[0] = true),
  ],
  [
    "an unmeasured region",
    (s) => (s.context.usesKoharuTypographyComposite = false),
  ],
  [
    "too many windows",
    (s) => (s.context.inpaintWindows = Array(7).fill(s.bounds)),
  ],
  ["a wide panel", (s) => (s.bounds.h = 160)],
];
it.each(invalidStripe)("preserves the existing result for %s", (_, edit) => {
  const s = cover();
  s.lose(8);
  edit(s);
  const before = Buffer.from(s.result),
    mask = s.context.pageMask.slice();
  s.apply();
  expect(s.result.equals(before)).toBe(true);
  expect(Buffer.from(s.context.pageMask).equals(mask)).toBe(true);
});

const outsideProfile: Array<[string, (s: Scene) => void]> = [
  ["a different backend", (s) => (s.engine.model = "qwen-image-2.1")],
  ["a prior edit", (s) => (s.page.inpaintedImagePath = "old.png")],
  ["an alternate input", (s) => (s.request.inputImagePath = "copy.png")],
  ["a previously saved mask", (s) => (s.page.inpaintMaskPath = "mask.png")],
  [
    "a block outside the selection",
    (s) => (s.context.validationBlockIds[0] = "peer"),
  ],
  ["a short reading", (s) => (s.block.sourceText = "ー")],
  ["parallel title glyphs", (s) => (s.block.sourceText = "一ー二ニ")],
  [
    "a source constraint",
    (s) =>
      (s.request.sourceEraseConstraintsByBlock = {
        [s.block.id]: s.context.inpaintCompositeMasks[0],
      }),
  ],
  [
    "shared letters",
    (s) =>
      (s.request.sharedInpaintGroupIdsByBlock = { [s.block.id]: ["other"] }),
  ],
  [
    "a balloon constraint",
    (s) => (s.request.bubbleLayoutConstraintBlockIds = [s.block.id]),
  ],
  [
    "a detected panel",
    (s) =>
      (s.request.typographySegmentation = {
        imageWidth: s.page.width,
        imageHeight: s.page.height,
        detections: [makeFilledDetection("panel", 3, [8, 5, 300, 102])],
      }),
  ],
  [
    "a detected speech balloon",
    (s) =>
      (s.request.typographySegmentation = {
        imageWidth: s.page.width,
        imageHeight: s.page.height,
        detections: [makeFilledDetection("bubble", 2, [84, 24, 280, 103])],
      }),
  ],
];
it.each(outsideProfile)("does not restore a line for %s", async (_, edit) => {
  const s = cover();
  s.lose(8);
  edit(s);
  const before = Buffer.from(s.result);
  await runPatternInpaintingEngine(s.request);
  expect(s.result.equals(before)).toBe(true);
});

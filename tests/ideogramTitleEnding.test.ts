import { expect, it, vi } from "vitest";
import * as poisson from "../src/main/inpainting/retouchPoisson";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import {
  createEmptyPatternMaskContext,
  restoreTitleRules,
} from "../src/main/inpainting/patternMaskContext";
import { finishTitleEnding } from "../src/main/inpainting/ideogramTitleEnding";
import {
  nativeKoharuTextInstance,
  trimWindowMask,
} from "../src/main/inpainting/koharuTypographyMask";
import { pixelsToBbox } from "../src/shared/geometry";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";

const width = 282,
  height = 158,
  n = width * height;
const at = (x: number, y: number) => y * width + x;
const word = { x: 30, y: 30, w: 216, h: 88 };
const bounds = { x: 0, y: 0, w: width, h: height };
const paper = [245, 248, 249];

// The exported box ends inside the last character. The same instance still
// has logits on the far side of the cut and on the detached terminal mark.
function cover(ink = [140, 57, 94]) {
  const page = makePage(),
    context = createEmptyPatternMaskContext(width, height);
  page.width = width;
  page.height = height;
  const block = page.blocks[0];
  block.bbox = pixelsToBbox(word, width, height);
  block.sourceText = "とある夜道。";
  block.textRole = "sound";
  const mark = makeFilledDetection("text", 0, [52, 42, 225, 110]);
  const logits = new Float32Array(n).fill(-3);
  mark.mask = { width, height, logits };
  const source = Buffer.alloc(4 * n, Buffer.from([...paper, 255]));
  const occupied = new Uint8Array(n);
  const hard = { bounds, data: new Uint8Array(n) };
  const owner = { bounds, data: new Uint8Array(n) };
  for (let y = word.y; y < word.y + word.h; y++) {
    for (let x = word.x; x < word.x + word.w; x++) {
      const i = at(x, y);
      hard.data[i] = 1;
      if ([43, 245].includes(x) || [39, 111].includes(y))
        source.set(ink, 4 * i);
      const d = Math.hypot(x - 235, y - 91);
      const stem = x >= 213 && x < 218 && y >= 60 && y <= 93;
      const bar = x >= 207 && x <= 235 && y >= 60 && y <= 64;
      if (!bar && !stem && d > 4.4) continue;
      logits[i] = 3;
      source.set(d < 2.5 ? [210, 220, 226] : ink, 4 * i);
      occupied[i] = 1;
      if (x < 229) context.pageMask[i] = owner.data[i] = 1;
    }
  }
  const native = nativeKoharuTextInstance(mark, page);
  if (!native) throw Error("missing native lettering");
  const core = trimWindowMask(native);
  Object.assign(context, {
    inpaintWindows: [word],
    inpaintWindowMasks: [core],
    inpaintCompositeMasks: [owner],
    inpaintWindowGroupIds: [[]],
    inpaintWindowConstraints: [hard],
    inpaintCompositeFeatherPx: [16],
    inpaintSpeechBubbleWindows: [false],
    validationBlockIds: [block.id],
    validationWindowMasks: [owner],
    blocksErased: 1,
    usesKoharuTypographyComposite: true,
  });
  const result = Buffer.from(source);
  for (let i = 0; i < n; i++) if (owner.data[i]) result.set(paper, 4 * i);
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [mark],
  };
  const engine: InpaintingEngine = {
    model: "ideogram-4.6-q8",
    backend: "cpu",
    runtimePath: "",
    runRootDir: "",
    async inpaint() {},
    async dispose() {},
  };
  const request: Parameters<typeof runPatternInpaintingEngine>[0] = {
    width,
    height,
    bitmap: result,
    maskContext: context,
    engine,
    toneReference: { source, page },
    inputImagePath: page.imagePath,
    typographySegmentation: segmentation,
  };
  const image = { source, result, page, context, width };
  const finish = () =>
    finishTitleEnding(
      image,
      restoreTitleRules(page, context),
      segmentation.detections,
    );
  return {
    block,
    context,
    core,
    hard,
    owner,
    mark,
    logits,
    page,
    segmentation,
    request,
    source,
    result,
    engine,
    occupied,
    ink,
    finish,
  };
}
type Cover = ReturnType<typeof cover>;

it.each(["ideogram-4.6-q8", "ideogram-4.6-q4"] as const)(
  "clears only the clipped stroke and its dot on %s, recording each new pixel",
  async (model) => {
    const s = cover(model.endsWith("4") ? [48, 128, 122] : undefined);
    s.engine.model = model;
    const before = Buffer.from(s.result),
      former = s.context.pageMask.slice();
    const original = Buffer.from(s.source),
      registration = s.logits.slice();
    const expected = Buffer.from(s.result);
    for (let i = 0; i < n; i++) if (s.occupied[i]) expected.set(paper, 4 * i);
    await runPatternInpaintingEngine(s.request);
    expect(s.result.equals(expected)).toBe(true);
    expect(s.source.equals(original)).toBe(true);
    expect(s.logits.every((v, i) => v === registration[i])).toBe(true);
    expect(s.context.pageMask.every((v, i) => v === s.occupied[i])).toBe(true);
    expect(
      s.context.pageMask.every((v, i) =>
        v === former[i]
          ? s.result.readUInt32LE(4 * i) === before.readUInt32LE(4 * i)
          : !former[i] && s.hard.data[i] === 1,
      ),
    ).toBe(true);
    expect(s.owner.data.every((v, i) => v === former[i])).toBe(true);
    s.finish();
    expect(s.result.equals(expected)).toBe(true);
  },
);

function excludeLogits(s: Cover, x: number, y: number, w: number, h: number) {
  for (let j = y; j < y + h; j++) s.logits.fill(-3, at(x, j), at(x + w, j));
}
function ornament(s: Cover, x: number, y: number) {
  s.source.set(s.ink, 4 * at(x, y));
  s.result.set(s.ink, 4 * at(x, y));
}

const unchanged: [string, (s: Cover) => void][] = [
  ["a non-Ideogram title", (s) => (s.engine.model = "qwen-image-2.1")],
  ["a FLUX title", (s) => (s.engine.model = "flux-klein")],
  ["a previous edit", (s) => (s.page.inpaintMaskPath = "old.png")],
  ["a partial selection", (s) => (s.request.blockId = s.block.id)],
  [
    "a custom erasure",
    (s) => (s.request.sourceEraseConstraintsByBlock = { [s.block.id]: s.hard }),
  ],
  ["a shared word", (s) => s.context.inpaintWindowGroupIds[0].push("shared")],
  ["a vertical reading", (s) => (s.block.sourceDirection = "vertical")],
  ["a tilted title", (s) => (s.block.rotationDeg = 7)],
  [
    "a word without terminal punctuation",
    (s) => (s.block.sourceText = "明日の朝には"),
  ],
  [
    "a neighbouring detection",
    (s) =>
      s.segmentation.detections.push(
        makeFilledDetection("text", 0, [228, 83, 247, 98]),
      ),
  ],
  [
    "a panel",
    (s) =>
      s.segmentation.detections.push(
        makeFilledDetection("panel", 3, [1, 1, 10, 8]),
      ),
  ],
  [
    "a clipped selection",
    (s) => (s.block.bbox = pixelsToBbox({ ...word, w: 208 }, width, height)),
  ],
  ["a detector already including the end", (s) => (s.mark.box[2] = 241)],
  ["no source logits", (s) => (s.mark.mask = undefined)],
  ["a full rectangular response", (s) => s.logits.fill(2)],
  ["a tip with no detector support", (s) => excludeLogits(s, 228, 52, 12, 16)],
  ["an unregistered matching ring", (s) => excludeLogits(s, 230, 86, 11, 11)],
  [
    "a continuing coloured horizontal rule",
    (s) => {
      for (let x = 236; x <= 245; x++) ornament(s, x, 62);
    },
  ],
  [
    "a frame attached to the matching ring",
    (s) => {
      for (let y = 96; y <= 111; y++) ornament(s, 235, y);
    },
  ],
  [
    "a separate dot directly next to a matching ornament",
    (s) => ornament(s, 241, 91),
  ],
  [
    "a different ink at the end",
    (s) => {
      for (let y = 86; y <= 96; y++)
        for (let x = 230; x <= 240; x++) {
          const i = at(x, y);
          if (s.occupied[i]) {
            s.source.set([57, 140, 94], 4 * i);
            s.result.set([57, 140, 94], 4 * i);
          }
        }
    },
  ],
  ["partly transparent paper", (s) => (s.source[4 * at(236, 97) + 3] = 220)],
  ["a transparent tip", (s) => (s.result[4 * at(234, 63) + 3] = 127)],
  ["a hard ownership cut", (s) => (s.hard.data[at(231, 91)] = 0)],
  [
    "a protected earlier brush mark",
    (s) => (s.context.pageMask[at(234, 63)] = 1),
  ],
  ["a different earlier result", (s) => s.result[4 * at(229, 62)]++],
  ["a failed preceding erasure", (s) => s.result.set(s.ink, 4 * at(217, 63))],
  [
    "a featherless solid block",
    (s) => (s.context.inpaintCompositeFeatherPx[0] = 0),
  ],
  [
    "an unregistered validation window",
    (s) => (s.context.validationWindowMasks[0] = s.core),
  ],
  [
    "a strongly tinted surface",
    (s) => {
      for (let y = 84; y <= 99; y++)
        for (let x = 229; x <= 243; x++) {
          const i = at(x, y);
          if (!s.occupied[i]) s.result.set([255, 233, 193], 4 * i);
        }
    },
  ],
];
it.each(unchanged)(
  "keeps the complete original result for %s",
  async (_, change) => {
    const s = cover();
    change(s);
    const result = Buffer.from(s.result),
      mask = s.context.pageMask.slice();
    await runPatternInpaintingEngine(s.request);
    expect(s.result.equals(result)).toBe(true);
    expect(s.context.pageMask.every((v, i) => v === mask[i])).toBe(true);
  },
);

it("preserves the write boundary of another disjoint selection", () => {
  const s = cover();
  const peer = {
    bounds: { x: 231, y: 91, w: 1, h: 1 },
    data: new Uint8Array([1]),
  };
  s.context.inpaintWindowMasks.push(peer);
  const before = Buffer.from(s.result);
  s.finish();
  expect(s.result.equals(before)).toBe(true);
});

it("interpolates the surrounding light paper and keeps a one-pixel exclusion", async () => {
  const s = cover();
  const protectedPixel = at(235, 91);
  s.hard.data[protectedPixel] = 0;
  for (let y = 84; y <= 98; y++) {
    for (let x = 228; x <= 242; x++) {
      const p = at(x, y);
      if (s.occupied[p]) continue;
      const value = [x, 238 + (y - 84), 241];
      s.source.set(value, 4 * p);
      s.result.set(value, 4 * p);
    }
  }
  const before = Buffer.from(s.result);
  await runPatternInpaintingEngine(s.request);
  expect(s.result.readUInt32LE(4 * protectedPixel)).toBe(
    before.readUInt32LE(4 * protectedPixel),
  );
  expect(s.context.pageMask[protectedPixel]).toBe(0);
  expect(s.result[4 * at(239, 91)]).toBeGreaterThan(s.result[4 * at(231, 91)]);
  expect(s.result[4 * at(235, 95) + 1]).toBeGreaterThan(
    s.result[4 * at(235, 87) + 1],
  );
  expect(
    s.context.pageMask.every(
      (v, p) =>
        v ===
        Number(s.source.readUInt32LE(4 * p) !== s.result.readUInt32LE(4 * p)),
    ),
  ).toBe(true);
});

it("abandons both fragments when interpolation fails on a later channel", async () => {
  const s = cover(),
    before = Buffer.from(s.result),
    mask = s.context.pageMask.slice();
  const solve = poisson.solvePoissonChannel;
  const spy = vi
    .spyOn(poisson, "solvePoissonChannel")
    .mockImplementationOnce(solve)
    .mockImplementationOnce(() => {
      throw new poisson.PoissonConvergenceError();
    });
  try {
    await runPatternInpaintingEngine(s.request);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(s.result.equals(before)).toBe(true);
    expect(s.context.pageMask.every((v, i) => v === mask[i])).toBe(true);
  } finally {
    spy.mockRestore();
  }
});

it("leaves the engine output and mask untouched on cancellation", async () => {
  const s = cover(),
    before = Buffer.from(s.result),
    mask = s.context.pageMask.slice();
  s.request.signal = AbortSignal.abort(new Error("cancel title"));
  await expect(runPatternInpaintingEngine(s.request)).rejects.toThrow(
    "cancel title",
  );
  expect(s.result.equals(before)).toBe(true);
  expect(s.context.pageMask.every((v, i) => v === mask[i])).toBe(true);
});

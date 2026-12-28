import { expect, it } from "vitest";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";
import { pixelsToBbox } from "../src/shared/geometry";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import {
  nativeKoharuTextInstance,
  trimWindowMask,
} from "../src/main/inpainting/koharuTypographyMask";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";

const width = 160,
  height = 296,
  n = width * height,
  at = (x: number, y: number) => x + y * width;
const gold = [28, 208, 244],
  pink = [124, 56, 220],
  cloth = [186, 171, 211];
const word = { x: 40, y: 32, w: 52, h: 232 },
  bounds = { x: 44, y: 40, w: 44, h: 216 };
const local = (x: number, y: number) =>
  x - bounds.x + (y - bounds.y) * bounds.w;
function column() {
  const page = makePage();
  page.width = width;
  page.height = height;
  const block = page.blocks[0];
  block.textRole = "sound";
  block.bbox = pixelsToBbox(word, width, height);
  block.sourceText = "冬の物語";
  block.sourceDirection = "vertical";
  const mark = makeFilledDetection("text", 0, [54, 48, 78, 248]);
  const logits = new Float32Array(n).fill(-1);
  mark.mask = { width, height, logits };
  const source = Buffer.alloc(4 * n, Buffer.from([...pink, 255]));
  const data = new Uint8Array(bounds.w * bounds.h);
  const context = createEmptyPatternMaskContext(width, height);
  for (const [start, end] of [
    [40, 92],
    [96, 142],
    [158, 206],
    [223, 256],
  ]) {
    for (let y = start; y < end; y++)
      for (let x = 44; x < 88; x++) {
        context.pageMask[at(x, y)] = data[local(x, y)] = 1;
        if (x < 54 || x >= 78 || y < start + 8 || y >= end - 8) continue;
        logits[at(x, y)] = 1;
        source.set(gold, 4 * at(x, y));
      }
  }
  const mask = nativeKoharuTextInstance(mark, page);
  if (!mask) throw Error("invalid test detection");
  const core = trimWindowMask(mask);
  const hard = {
    bounds: { ...bounds },
    data: new Uint8Array(data.length).fill(1),
  };
  const owner = { bounds: { ...bounds }, data };
  Object.assign(context, {
    inpaintWindows: [word],
    inpaintWindowMasks: [core],
    inpaintWindowGroupIds: [[]],
    inpaintWindowConstraints: [hard],
    inpaintCompositeMasks: [owner],
    inpaintCompositeFeatherPx: [0],
    inpaintSpeechBubbleWindows: [false],
    usesKoharuTypographyComposite: true,
    validationWindowMasks: [owner],
    validationBlockIds: [block.id],
    blocksErased: 1,
  });
  const model = Buffer.from(source);
  for (let i = 0; i < n; i++) if (context.pageMask[i]) model.set(cloth, 4 * i);
  const result = Buffer.from(source);
  const engine: InpaintingEngine = {
    model: "ideogram-4.6-q8",
    backend: "cpu",
    runtimePath: "",
    runRootDir: "",
    async inpaint(bitmap) {
      bitmap.set(model);
    },
    async dispose() {},
  };
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [mark, makeFilledDetection("panel", 3, [101, 0, 159, height])],
  };
  const request: Parameters<typeof runPatternInpaintingEngine>[0] = {
    engine,
    inputImagePath: page.imagePath,
    toneReference: { source, page },
    width,
    height,
    bitmap: result,
    maskContext: context,
    typographySegmentation: segmentation,
  };
  const run = () => runPatternInpaintingEngine(request);
  return {
    page,
    block,
    source,
    model,
    result,
    context,
    owner,
    core,
    hard,
    mark,
    logits,
    engine,
    request,
    segmentation,
    run,
  };
}
type Cover = ReturnType<typeof column>;
function difference(b: Buffer, a: Buffer, i: number) {
  return Math.max(
    ...[0, 1, 2].map((c) => Math.abs(a[4 * i + c] - b[4 * i + c])),
  );
}
function compare(s: Cover) {
  const { source, result, context, owner, model, hard } = s;
  let drift = 0,
    uncovered = 0,
    extra = 0,
    slope = 0;
  for (let i = 0; i < n; i++) {
    const id = local(i % width, Math.floor(i / width));
    const inside =
      i % width >= 44 && i % width < 88 && i >= 40 * width && i < 256 * width;
    if (difference(model, result, i)) {
      if (!inside || !hard.data[id] || source[4 * i + 3] !== result[4 * i + 3])
        drift++;
      if (!owner.data[id]) extra++;
    }
    if (Boolean(context.pageMask[i]) !== !!difference(source, result, i))
      uncovered++;
    for (const j of [i - width, i - 1]) {
      if (
        !inside ||
        !owner.data[id] ||
        !owner.data[id - (i === j + 1 ? 1 : bounds.w)] ||
        i % width === 44
      )
        continue;
      for (let c = 0; c < 3; c++) {
        const step = (k: number) => result[4 * k + c] - model[4 * k + c];
        slope = Math.max(slope, Math.abs(step(i) - step(j)));
      }
    }
  }
  expect({ drift, uncovered }).toEqual({ drift: 0, uncovered: 0 });
  expect(slope).toBeLessThanOrEqual(10);
  expect(extra).toBeGreaterThan(200);
}
it.each(["ideogram-4.6-q4", "ideogram-4.6-q8"] as const)(
  "matches the outer glow for %s after generation, preserving the scene and every ownership mask",
  async (name) => {
    const s = column();
    s.engine.model = name;
    if (name.endsWith("q4")) {
      s.request.blockIds = [s.block.id];
      s.request.preserveExistingInpainting = true;
      s.segmentation.detections.pop();
      s.request.signal = new AbortController().signal;
    }
    s.hard.data[local(66, 148)] = 0;
    for (let x = 44; x < 88; x++) s.model.set([40, 32, 20], 4 * at(x, 115));
    const { source, result, model, core, owner, hard, context } = s;
    const inputs = structuredClone({ core, owner, hard });
    const before = Buffer.from(source);
    await s.run();
    expect({ core, owner, hard }).toEqual(inputs);
    expect(context.validationWindowMasks[0]).toBe(owner);
    expect(source.equals(before)).toBe(true);
    compare(s);
    const bank = at(44, 60);
    expect(difference(result, source, bank)).toBeLessThan(
      0.2 * difference(model, source, bank),
    );
    expect(difference(result, model, at(66, 60))).toBeLessThan(3);
    expect(difference(result, model, at(65, 93))).toBeGreaterThan(10);
    expect(difference(result, model, at(57, 148))).toBeGreaterThan(0);
    expect(difference(result, model, at(65, 148))).toBe(0);
    for (let y = 142; y < 158; y++)
      expect(difference(result, model, at(66, y))).toBe(0);
    for (let y = 206; y < 223; y++)
      expect(difference(result, model, at(65, y))).toBe(0);
    expect(result[4 * at(47, 114)] - result[4 * at(47, 115)]).toBeGreaterThan(
      130,
    );
  },
);
const rejected: Array<[string, (s: Cover) => void]> = [
  ["gold ink cut by the outer edge", (s) => s.source.set(gold, 4 * at(44, 56))],
  [
    "a detector covering another column",
    (s) => (s.mark.box = [11, 45, 77, 247]),
  ],
  ["a malformed confidence", (s) => (s.mark.score = 1.001)],
  [
    "nonmatching rim colour",
    (s) => {
      for (let i = 0; i < n; i++)
        if (s.context.pageMask[i] && s.logits[i] < 0)
          s.source.set([154, 138, 101], 4 * i);
    },
  ],
  [
    "a neighboring title touching the owner",
    (s) => {
      s.page.blocks.push({ ...s.block, id: "peer" });
      s.context.inpaintWindows.push({ ...word });
      s.context.validationBlockIds.push("peer");
      s.context.validationWindowMasks.push(s.owner);
    },
  ],
  [
    "foreign use of the frame",
    (s) => s.context.inpaintWindows.push({ ...word }),
  ],
  ["a stale model origin", (s) => s.core.bounds.y++],
  ["a stale model width", (s) => s.core.bounds.w++],
  ["a stale model height", (s) => s.core.bounds.h++],
  ["a non-text label", (s) => (s.mark.label = "onomatopoeia")],
  ["a blank detector mark", (s) => (s.mark.mask = undefined)],
  ["a corner with no hard permission", (s) => (s.hard.data[0] = 0)],
  ["measured speech", (s) => (s.context.usesKoharuTypographyComposite = false)],

  ["a different model", (s) => (s.engine.model = "qwen-image-2.1")],
  ["Flux", (s) => (s.engine.model = "flux-klein")],
  ["an ordinary caption", (s) => (s.block.textRole = "ordinary")],
  ["a horizontal reading", (s) => (s.block.sourceDirection = "horizontal")],
  ["rotated type", (s) => (s.block.rotationDeg = 7)],
  ["a partial selection", (s) => (s.request.blockId = s.block.id)],
  ["a retry", (s) => (s.request.preserveExistingInpainting = true)],
  ["a prior mask", (s) => (s.page.inpaintMaskPath = "used.png")],
  ["a previous image", (s) => (s.page.inpaintedImagePath = "used.png")],
  [
    "unowned source ink",
    (s) => (s.request.sourceEraseConstraintsByBlock = { peer: s.hard }),
  ],
  ["an excluded block", (s) => (s.block.inpaintExcluded = true)],
  ["a missing validation", (s) => (s.context.validationBlockIds = [])],
  ["a stale validation", (s) => (s.context.validationBlockIds[0] = "peer")],
  [
    "a detached validation",
    (s) => (s.context.validationWindowMasks[0] = structuredClone(s.owner)),
  ],
  ["a grouped reading", (s) => (s.context.inpaintWindowGroupIds[0] = ["key"])],
  ["a speech balloon", (s) => (s.context.inpaintSpeechBubbleWindows[0] = true)],
  [
    "a missing hard constraint",
    (s) => (s.context.inpaintWindowConstraints[0] = null),
  ],
  ["a protected model pixel", (s) => (s.hard.data[local(64, 60)] = 0)],
  [
    "a clipped selection",
    (s) => (s.block.bbox = pixelsToBbox({ ...word, x: 45 }, width, height)),
  ],
  [
    "a panel crossing the selection",
    (s) => (s.segmentation.detections[1].box = [65, 40, 112, 122]),
  ],
  [
    "another detector reading",
    (s) =>
      s.segmentation.detections.push(
        makeFilledDetection("text", 0, [62, 116, 72, 124]),
      ),
  ],
  ["a bad detector size", (s) => s.segmentation.imageWidth++],
  ["a weak detection", (s) => (s.mark.score = 0.49)],
  ["a non-finite score", (s) => (s.mark.score = Number.NaN)],
  ["an empty instance", (s) => s.logits.fill(-1)],
  ["a shifted instance", (s) => s.core.bounds.x++],
  ["a shaved stroke", (s) => (s.logits[at(60, 65)] = -1)],
  ["a wide owner", (s) => (s.owner.bounds.w = 80)],
  ["a narrow owner", (s) => (s.owner.bounds.w = 32)],
  ["a large field", (s) => (s.owner.bounds.h = 960)],
  ["a missing page margin", (s) => (s.owner.bounds.y = 2)],
  ["a transparent original", (s) => (s.source[4 * at(53, 68) + 3] = 251)],
  ["a transparent prediction", (s) => (s.model[4 * at(73, 80) + 3] = 251)],
  ["an additional recorded pixel", (s) => (s.context.pageMask[at(67, 93)] = 1)],
  ["an edit in the gap", (s) => (s.model[4 * at(67, 93)] = 8)],
  ["a model that failed to erase the lettering", (s) => s.model.set(s.source)],
  ["an unchanged glyph pixel", (s) => s.model.set(gold, 4 * at(60, 66))],
  [
    "missing gold ink",
    (s) => {
      for (let i = 0; i < n; i++)
        if (s.logits[i] > 0) s.source.set([32, 56, 78], 4 * i);
    },
  ],
  [
    "a pale rim",
    (s) => {
      for (let i = 0; i < n; i++)
        if (s.context.pageMask[i] && s.logits[i] < 0)
          s.source.set([204, 210, 205], 4 * i);
    },
  ],
  [
    "a naturally magenta prediction",
    (s) => {
      for (let i = 0; i < n; i++)
        if (s.context.pageMask[i]) s.model.set([122, 62, 218], 4 * i);
    },
  ],
  [
    "an already continuous edge",
    (s) => {
      for (let i = 0; i < n; i++)
        if (!s.context.pageMask[i]) {
          s.source.set(cloth, 4 * i);
          s.model.set(cloth, 4 * i);
        }
    },
  ],
];
it.each(rejected)(
  "keeps the engine output and mask for %s",
  async (_, edit) => {
    const s = column();
    edit(s);
    const before = s.context.pageMask.slice();
    await s.run();
    expect(s.result.equals(s.model)).toBe(true);
    expect(Buffer.from(s.context.pageMask).equals(before)).toBe(true);
  },
);
it("respects cancellation without committing a partial channel", async () => {
  const s = column(),
    before = s.context.pageMask.slice();
  s.request.signal = AbortSignal.abort(new Error("cancelled"));
  await expect(s.run()).rejects.toThrow("cancelled");
  expect(s.result.equals(s.model)).toBe(true);
  expect(Buffer.from(s.context.pageMask).equals(before)).toBe(true);
});
it.each([
  ["left", 44.49, 40, 88, 256, true],
  ["left", 44.51, 40, 88, 256, false],
  ["right", 44, 40, 87.51, 256, true],
  ["right", 44, 40, 87.49, 256, false],
  ["top", 44, 40.49, 88, 256, true],
  ["top", 44, 40.51, 88, 256, false],
  ["bottom", 44, 40, 88, 255.51, true],
  ["bottom", 44, 40, 88, 255.49, false],
] as const)(
  "uses the original centre boundary for %s at [%d, %d, %d, %d)",
  async (_, x, y, right, bottom, expected) => {
    const s = column();
    s.block.bbox = {
      x: (x * 1000) / width,
      y: (y * 1000) / height,
      w: ((right - x) * 1000) / width,
      h: ((bottom - y) * 1000) / height,
    };
    const original = s.context.pageMask.slice();
    await s.run();
    expect(!s.model.equals(s.result)).toBe(expected);
    expect(!Buffer.from(s.context.pageMask).equals(original)).toBe(expected);
  },
);

function paired() {
  const a = column();
  const peerBox = { x: 91, y: word.y, w: 52, h: word.h };
  const other = {
    ...a.block,
    id: "other",
    bbox: pixelsToBbox(peerBox, width, height),
  };
  a.page.blocks.push(other);
  const c = a.context;
  c.inpaintWindows.push(peerBox);
  c.validationBlockIds.push(other.id);
  const empty = {
    bounds: peerBox,
    data: new Uint8Array(peerBox.w * peerBox.h),
  };
  c.validationWindowMasks.push(empty);
  c.inpaintCompositeMasks.push(empty);
  c.inpaintWindowMasks.push(empty);
  c.inpaintWindowConstraints.push(null);
  c.inpaintWindowGroupIds.push([]);
  c.inpaintSpeechBubbleWindows.push(false);
  c.inpaintCompositeFeatherPx.push(0);
  const hard = {
    bounds: { x: 28, y: 24, w: 74, h: 248 },
    data: new Uint8Array(74 * 248).fill(1),
  };
  c.inpaintWindowConstraints[0] = hard;
  a.segmentation.detections.pop();
  a.segmentation.detections.push(
    makeFilledDetection("text", 1, [111, 42, 140, 237]),
  );
  return { ...a, other, peerBox, hard };
}
it.each([false, true])(
  "keeps the page and column boundaries around a double title in reverse order %s",
  async (reverse) => {
    const a = paired();
    if (reverse) a.page.blocks.reverse();
    const { source, result, model, context, segmentation, hard } = a;
    for (const y of [60, 61, 62])
      for (const b of [model, source]) b.set([32, 153, 238], 4 * at(41, y));
    const protect = (x: number, y: number) => {
      hard.data[(y - 24) * 74 + x - 28] = 0;
    };
    const allowed = (x: number, y: number) =>
      x >= 40 &&
      x < 91 &&
      y >= 32 &&
      y < 264 &&
      hard.data[(y - 24) * 74 + x - 28];
    protect(43, 127);
    segmentation.detections.push(
      makeFilledDetection("text", 2, [40, 168, 44, 171]),
    );
    const before = structuredClone({ hard, owner: a.owner, core: a.core });
    const page = structuredClone(a.page);
    await a.run();
    let outside = 0,
      added = 0,
      maskError = 0,
      orange = 0,
      detected = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = at(x, y);
        if (!!difference(result, source, i) !== !!context.pageMask[i])
          maskError++;
        if (!difference(result, model, i)) continue;
        if (!allowed(x, y)) outside++;
        if (x < 44 && y >= 168 && y < 171) detected++;
        if (x < 44 && y >= 51 && y <= 71) orange++;
        if (x === 43 && y > 180 && y < 240) added++;
      }
    expect({ outside, orange, maskError, detected }).toEqual({
      outside: 0,
      orange: 0,
      maskError: 0,
      detected: 0,
    });
    expect(added).toBeGreaterThan(10);
    expect(a.page).toEqual(page);
    expect({ hard, owner: a.owner, core: a.core }).toEqual(before);
  },
);
it.each([
  "turned",
  "short",
  "far",
  "above",
  "misaligned",
  "detached",
  "reused",
  "capped",
  "panel",
] as const)(
  "keeps the narrower glow if the second column is %s",
  async (issue) => {
    const a = paired();
    const { peerBox, other, page } = a;
    switch (issue) {
      case "turned":
        other.rotationDeg = 8;
        break;
      case "short":
        peerBox.h = 120;
        break;
      case "far":
        peerBox.x = 121;
        peerBox.w = 34;
        break;
      case "above":
        peerBox.y = 2;
        break;
      case "misaligned":
        peerBox.h = 201;
        break;
      case "detached":
        other.sourceDirection = "horizontal";
        break;
      case "reused":
        a.request.preserveExistingInpainting = true;
        break;
      case "capped":
        a.context.pageMask[at(31, 50)] = 1;
        break;
      case "panel":
        a.mark.label = "panel";
        break;
    }
    other.bbox = pixelsToBbox(peerBox, page.width, page.height);
    await a.run();
    let added = 0;
    for (let y = 33; y < 260; y++)
      for (let x = 40; x < 44; x++)
        if (difference(a.model, a.result, at(x, y))) added++;
    expect(added).toBe(0);
  },
);

import { expect, it } from "vitest";
import { contourEnds } from "../src/main/inpainting/dialogueContourTrace";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { measureIdeogramSoundPaper } from "../src/main/inpainting/ideogramSoundPaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";

const frame = { x: 107, y: 42, w: 80, h: 72 };
const width = 260,
  height = 180;
function tone(u: number, v: number) {
  const v0 =
    174 +
    78 *
      (Math.cos(Math.PI * 0.5 * (u + v + 0.16)) +
        Math.cos(Math.PI * 0.5 * (u - v + 0.16)));
  return Math.max(0, Math.min(255, Math.round(v0)));
}
function markedScreen(u: number, v: number) {
  if (u < 68 && v >= 25 && v <= 63) return 255;
  if (Math.abs(v - 41 - 0.56 * (u - 68)) <= 1.44) return 6;
  return tone(u, v);
}
function interruptedRule(u: number, v: number) {
  return (v >= 0 && v < 6 && u < 60) || (u >= 55 && u < 60 && v >= 67);
}
// Three disconnected sound strokes sit on a white knockout at the top
// corner of a panel. A prior dialogue pass owns a different part of it.
function corner(screen = false) {
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const { x, y, w, h } = frame;
  const page = makePage();
  page.width = width;
  page.height = height;
  page.inpaintedImagePath = "edits.png";
  page.inpaintMaskPath = "mask.png";
  page.maskProvenance = "actual-mask";
  const b = page.blocks[0];
  b.textRole = "sound";
  b.bbox = pixelsToBbox(frame, width, height);
  b.bubbleLayout = {
    origin: "detected",
    direction: "horizontal",
    version: 1,
    confidence: 0.91,
    insetRatio: 0.05,
    regions: [
      {
        spans: [
          { blockStart: 0.6, blockEnd: 0.9, inlineStart: 0, inlineEnd: 0.2 },
        ],
      },
    ],
  };
  const panel = makeFilledDetection("panel", 3, [0, y + 2, x + 61, height]);
  const fx = makeFilledDetection("onomatopoeia", 1, [x, y, x + w, y + h]);
  const ink = new Float32Array(width * height).fill(-12);
  fx.mask = { width, height, logits: ink };
  const balloon = makeFilledDetection("bubble", 2, [0, y + 6, x + 54, height]);
  const interior = new Float32Array(width * height).fill(-12);
  balloon.mask = { width, height, logits: interior };
  const offset = (u: number, v: number) => (y + v) * width + x + u;
  function draw(u: number, v: number, g: number, mark = false) {
    const k = offset(u, v);
    bitmap.fill(g, k * 4, k * 4 + 3);
    if (mark) ink[k] = 12;
  }
  for (let v = -32; v < 120; v++)
    for (let u = -40; u < 135; u++) {
      if (interruptedRule(u, v)) draw(u, v, 4);
      if (v >= 13 + 1.19 * (u - 12) - 6) interior[offset(u, v)] = 12;
      if (u <= 12 && Math.abs(v - (13.43 - 0.25 * (u - 12))) <= 0.992)
        draw(u, v, 12);
      if (v >= 57 && Math.abs(u - (49.4 - 0.05 * (v - 57))) <= 0.991)
        draw(u, v, 12);
      if (screen && u >= 60) draw(u, v, markedScreen(u, v));
    }
  for (const [left, top, right, bottom] of [
    [24, 12, 30, 25],
    [40, 29, 61, 35],
    [51, 47, 63, 55],
  ])
    for (let v = top; v <= bottom; v++)
      for (let u = left; u <= right; u++) draw(u, v, 4, true);
  const owner = new Uint8Array(w * h);
  for (let j = 45; j <= 59; j++) owner.fill(1, j * w, j * w + 14);
  const o = {
    width,
    height,
    bitmap,
    page,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    mode: "flux-region" as const,
    blockIds: [b.id],
    bubbleLayoutConstraintBlockIds: [b.id],
    sourceEraseConstraintsByBlock: { [b.id]: { bounds: frame, data: owner } },
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [fx, panel, balloon],
    },
  };
  return { o, b, owner, fx, panel, balloon, offset, draw };
}

type Corner = ReturnType<typeof corner>;
function flip({ o, b, owner }: Corner, sx: boolean, sy: boolean) {
  const flipped = Buffer.alloc(o.bitmap.length);
  const pos = (x: number, y: number) =>
    (sy ? height - 1 - y : y) * width + (sx ? width - 1 - x : x);
  for (const d of o.typographySegmentation.detections) {
    const [x, y, x1, y1] = d.box;
    d.box = [
      sx ? width - x1 : x,
      sy ? height - y1 : y,
      sx ? width - x : x1,
      sy ? height - y : y1,
    ];
    if (!d.mask || d.label === "panel") continue;
    const copy = d.mask.logits.slice();
    for (let i = 0; i < copy.length; i++)
      d.mask.logits[pos(i % width, Math.floor(i / width))] = copy[i];
  }
  for (let i = 0; i < width * height; i++)
    flipped.writeUInt32LE(
      o.bitmap.readUInt32LE(i * 4),
      4 * pos(i % width, Math.floor(i / width)),
    );
  const { x, y, w, h } = frame;
  const bounds = {
    x: sx ? width - x - w : x,
    y: sy ? height - y - h : y,
    w,
    h,
  };
  const prev = owner.slice();
  for (let v = 0; v < h; v++)
    for (let u = 0; u < w; u++)
      owner[(sy ? h - 1 - v : v) * w + (sx ? w - 1 - u : u)] = prev[v * w + u];
  o.bitmap = flipped;
  b.bbox = pixelsToBbox(bounds, width, height);
  o.sourceEraseConstraintsByBlock[b.id].bounds = bounds;
  return (u: number, v: number) => pos(x + u, y + v);
}

function erase(o: Corner["o"]) {
  const ctx = buildPatternPageMask(o);
  expect(ctx.blocksErased).toBe(1);
  expect(ctx.inpaintWindows).toHaveLength(0);
  expect(ctx.measuredPaper).toHaveLength(1);
  const result = Buffer.from(o.bitmap);
  pasteMeasuredPaper(ctx, result, width);
  return result;
}
function fidelity(read: (x: number, y: number) => number) {
  let error = 0,
    n = 0;
  for (let u = 60; u < 68; u++)
    for (let v = 26; v <= 62; v++) {
      if (Math.abs(v - 41 - 0.56 * (u - 68)) < 4) continue;
      error += Math.abs(read(u, v) - tone(u, v));
      n++;
    }
  expect(error / n).toBeLessThan(6);
  for (let u = 60; u < 72; u++)
    expect(read(u, Math.round(41 + 0.56 * (u - 68)))).toBeLessThan(60);
}

it.each([
  [false, false, false],
  [true, false, false],
  [true, true, false],
  [true, false, true],
  [true, true, true],
])(
  "recovers the attached panel, balloon and local screen (tone %s, reflected %s/%s)",
  (screen, sx, sy) => {
    const c = corner(screen),
      { o, b } = c;
    const index = flip(c, sx, sy);
    const before = Buffer.from(o.bitmap);
    const result = erase(o);
    const read = (u: number, v: number) => result[4 * index(u, v)];
    expect(o.bitmap.equals(before)).toBe(true);
    const expected = Buffer.from(before);
    // The visible original, including the other side of the same panel,
    // is immutable outside this selection, even when sampled for the repair.
    for (let y = 0; y < frame.h; y++)
      for (let x = 0; x < frame.w; x++) {
        const i = 4 * index(x, y);
        result.copy(expected, i, i, i + 4);
      }
    expect(expected.equals(result)).toBe(true);
    for (const [u, v] of [
      [26, 22],
      [40, 31],
      [52, 51],
    ])
      expect(read(u, v)).toBe(255);
    for (let v = 2; v < frame.h; v++) expect(read(56, v)).toBeLessThan(10);
    for (const [u, v] of [
      [18, 13],
      [31, 16],
      [44, 30],
      [49, 45],
    ])
      expect(read(u, v)).toBeLessThan(140);
    if (screen) fidelity(read);
    else expect(read(61, 37)).toBe(255);
    expect(
      measureIdeogramSoundPaper({ ...o, bitmap: result }, b),
    ).toBeUndefined();
  },
);

it("keeps manual constraints, prior work, selected ownership and peer exclusions authoritative", () => {
  const { o, b, owner, fx } = corner();
  const measure = (
    edits: Partial<Parameters<typeof measureIdeogramSoundPaper>[0]>,
  ) => measureIdeogramSoundPaper({ ...o, ...edits }, b);
  expect(measure({ workflowDialogueRunId: "automatic" })).toBeUndefined();
  expect(
    measure({ sharedInpaintGroupIdsByBlock: { [b.id]: ["a"] } }),
  ).toBeUndefined();
  expect(measure({ excludedBlockIds: [b.id] })).toBeUndefined();
  expect(measure({ sourceEraseConstraintsByBlock: undefined })).toBeUndefined();
  expect(measure({ bubbleLayoutConstraintBlockIds: [] })).toBeUndefined();
  expect(
    measure({ page: { ...o.page, maskProvenance: undefined } }),
  ).toBeUndefined();
  expect(
    measure({ page: { ...o.page, inpaintedImagePath: o.page.imagePath } }),
  ).toBeUndefined();
  expect(
    measure({ page: { ...o.page, inpaintMaskPath: undefined } }),
  ).toBeUndefined();
  for (const override of [
    { inpaintExcluded: true },
    { rotationDeg: 23 },
    { sourceText: "" },
    { imageGenerationBlocked: "sexual" as const },
  ])
    expect(measureIdeogramSoundPaper(o, { ...b, ...override })).toBeUndefined();
  if (b.bubbleLayout)
    expect(
      measureIdeogramSoundPaper(o, {
        ...b,
        bubbleLayout: { ...b.bubbleLayout, origin: "manual" },
      }),
    ).toBeUndefined();
  owner[14 * frame.w + 24] = 1;
  expect(measure({})).toBeUndefined();
  owner[14 * frame.w + 24] = 0;
  fx.score = 0.46;
  expect(measure({})).toBeUndefined();
  fx.score = 0.99;
  o.page.blocks.push({
    ...b,
    id: "peer",
    bbox: pixelsToBbox(
      { x: frame.x + 24, y: frame.y + 12, w: 18, h: 16 },
      width,
      height,
    ),
  });
  expect(measure({})).toBeUndefined();
});
it("requires a continuous rule, a unique balloon and a clear opening to add ink", () => {
  for (const change of [
    ({ panel }: Corner) => {
      panel.score = 0.81;
    },
    ({ balloon }: Corner) => {
      balloon.score = 0.62;
    },
    ({ o, balloon }: Corner) => {
      o.typographySegmentation.detections.push(balloon);
    },
    ({ o, panel }: Corner) => {
      o.typographySegmentation.detections.push(panel);
    },
    ({ draw }: Corner) => {
      draw(39, 2, 255);
    },
    ({ draw }: Corner) => {
      draw(57, 1, 255);
    },
    ({ draw }: Corner) => {
      draw(36, 20, 12);
    },
    ({ draw }: Corner) => {
      for (let y = 5; y < 20; y++)
        for (let x = -25; x < 14; x++) draw(x, y, 255);
    },
  ]) {
    const c = corner();
    change(c);
    const patch = measureIdeogramSoundPaper(c.o, c.b);
    expect(patch?.pixels).toEqual(Uint8Array.of(255, 255, 255));
  }
});
it("declines ambiguous tone and pen extensions independently", () => {
  const { o, draw, offset } = corner(true);
  draw(90, 47, 5);
  o.bitmap[4 * offset(90, 47) + 2] = 27;
  const result = erase(o);
  expect(result[4 * offset(56, 36)]).toBe(4);
  expect(result[4 * offset(61, 37)]).toBe(255);
  expect(result[4 * offset(90, 47) + 2]).toBe(27);
  draw(90, 47, tone(90, 47));
  for (let x = 68; x < 100; x++)
    for (let y = 22; y < 65; y++) draw(x, y, tone(x, y));
  const noPen = erase(o);
  expect(noPen[4 * offset(61, 37)]).toBeGreaterThan(130);
  expect(noPen[4 * offset(62, 44)]).toBeLessThan(75);
});

function fresh() {
  const c = corner(true),
    { o, owner } = c;
  delete o.page.inpaintedImagePath;
  delete o.page.inpaintMaskPath;
  delete o.page.maskProvenance;
  owner.fill(0);
  for (let v = 0; v < frame.h; v++)
    owner.fill(1, v * frame.w, v * frame.w + 48);
  return c;
}
it("rejects an erasure reaching the page edge without a border sample", () => {
  const { o, b } = fresh();
  b.bbox = pixelsToBbox({ ...frame, x: 1 }, width, height);
  expect(measureIdeogramSoundPaper(o, b)).toBeUndefined();
});

function beside() {
  const c = fresh(),
    { o, b, draw, offset } = c;
  const box = { x: frame.x + 8, y: frame.y + 27, w: 23, h: 28 };
  const peer = {
    ...b,
    id: "neighbour",
    textRole: "ordinary" as const,
    sourceText: "word",
    confidence: 0.92,
    bbox: pixelsToBbox(box, width, height),
  };
  const signal = makeFilledDetection("text", 0, [
    box.x,
    box.y,
    box.x + box.w,
    box.y + box.h,
  ]);
  signal.score = peer.confidence;
  const logits = new Float32Array(width * height).fill(-12);
  for (let x = 11; x <= 15; x++)
    for (let y = 32; y < 48; y++) {
      draw(x, y, 8);
      logits[offset(x, y)] = 12;
    }
  signal.mask = { width, height, logits };
  peer.workflowOrigin = {
    geometryKey: "earlier-scan",
    initialFontSize: 15,
    initialFontStyle: {
      bold: false,
      italic: false,
      textColor: "#000000",
      outlineColor: "#ffffff",
    },
  };
  o.page.blocks.push(peer);
  o.typographySegmentation.detections.push(signal);
  return { ...c, peer, signal, logits };
}
function kink() {
  const c = fresh(),
    { draw } = c;
  for (let u = -29; u <= 14; u++) {
    const y = u <= 4 ? 12 - 0.35 * (u - 4) : 12 + 0.81 * (u - 4);
    for (let v = 7; v <= 26; v++) {
      const cover =
        u > 11 ? 0 : Math.max(0, Math.min(1, 1.55 - Math.abs(v - y)));
      draw(u, v, Math.round(255 - 243 * cover));
    }
  }
  return c;
}

it("rebuilds a newly selected sound spanning a frame with a visibly bent balloon tip", () => {
  const { o, offset } = kink();
  const result = erase(o);
  for (const [x, y] of [
    [13, 19],
    [22, 25],
    [32, 31],
    [42, 40],
    [46, 45],
    [49, 50],
  ])
    expect(result[4 * offset(x, y)]).toBeLessThan(84);
  expect(result[4 * offset(26, 24)]).toBe(255);
  expect(result[4 * offset(57, 41)]).toBeLessThan(18);
  fidelity((u, v) => result[4 * offset(u, v)]);
});
it("requires both exposed banks on a fresh page and never borrows a partly known earlier mask", () => {
  const { o, b, owner, panel, draw } = fresh();
  const check = () => measureIdeogramSoundPaper(o, b);
  expect(check()).toBeDefined();
  panel.score = 0.62;
  expect(check()).toBeUndefined();
  panel.score = 0.99;
  o.page.inpaintedImagePath = "old.png";
  expect(check()).toBeUndefined();
  delete o.page.inpaintedImagePath;
  owner.fill(0);
  expect(check()).toBeUndefined();
  owner.fill(1);
  expect(check()).toBeUndefined();
  owner.fill(0, 0, 24 * frame.w);
  draw(57, 1, 255);
  expect(check()).toBeUndefined();
});
it("recovers a small tip inside an adjacent dialogue box while leaving its measured text untouched", () => {
  const { o, b, signal, offset, peer, logits } = beside();
  const check = () => measureIdeogramSoundPaper(o, b);
  const out = erase(o);
  expect(out[4 * offset(26, 25)]).toBe(255);
  for (let y = 32; y < 48; y++) expect(out[4 * offset(14, y)]).toBe(8);
  signal.score = 0.72;
  expect(check()).toBeUndefined();
  signal.score = peer.confidence;
  const saved = logits.slice();
  logits.fill(-12);
  expect(check()).toBeUndefined();
  logits.set(saved);
  logits[offset(24, 28)] = 12;
  expect(check()).toBeUndefined();
  logits.set(saved);
  const previous = peer.bbox;
  peer.bbox = pixelsToBbox(
    { x: frame.x + 8, y: frame.y + 28, w: 23, h: 28 },
    width,
    height,
  );
  expect(check()).toBeUndefined();
  peer.bbox = previous;
  if (peer.bubbleLayout)
    peer.bubbleLayout = { ...peer.bubbleLayout, origin: "manual" };
  expect(check()).toBeUndefined();
});
it.each(["short", "noisy", "thick", "straight"] as const)(
  "does not infer a corner from a %s pen",
  (kind) => {
    const bitmap = Buffer.alloc(4 * width * height, 255);
    for (let i = 0; i < (kind === "short" ? 11 : 18); i++) {
      const x = frame.x + 14 - i;
      const y =
        frame.y +
        Math.round(
          (i < 7 ? 18 - i : 11 + 0.38 * (i - 7)) +
            (kind === "noisy" ? (i % 2) * 1.8 : 0),
        );
      const k = 4 * (y * width + x);
      bitmap.fill(0, k, k + 3);
      if (kind === "thick" && i >= 7)
        for (let j = 1; j < 4; j++)
          bitmap.fill(0, k + 4 * width * j, k + 4 * width * j + 3);
    }
    const tips = contourEnds(
      bitmap,
      { width, height },
      frame,
      25,
      kind !== "straight",
    );
    expect(tips.some((t) => t.turned)).toBe(false);
  },
);

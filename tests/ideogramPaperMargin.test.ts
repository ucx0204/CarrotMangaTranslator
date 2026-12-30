import { protectNeighboringCaptions } from "../src/main/inpainting/framedDialoguePaper";
import { ideogramRinging } from "../src/main/inpainting/ideogramPaperRinging";
import { inflateSync } from "node:zlib";
import { it, expect } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import {
  within,
  lone,
  marginCells,
  rimInk,
  whiteSurround,
  inset,
} from "../src/main/inpainting/ideogramPaperMargin";

// A synthetic 48 by 48 grayscale tile, antialiased bars with thickness 3,
// JPEG quality 30, then zlib for the decoded samples. No page data.
const tile = inflateSync(
  Buffer.from(
    "eNqFVktvE1cUPo7n4UdmiF8QHqa0garLLlpVldpNu6qqbugCse8f6Cr9BSDURdUipC4qWCAQCLWVaJpSpKqFOI5pSAiQlAqlhASlGMXEju15Pw7njj2OmWHis7jjb+a793733u+eY1xFxHXshR0Ip24gmjXV0A2XPpu4ZeFWG3cIt95irWMzvtNEbcVgHbuhB+IJ4sa6ixteF+qhoP0c8fHGfDfmAvHjnbXF8r+ON5NlsZZ+//bldxARCdYI4y1PvO71Uq59GBuL4mcAkgAf3dg0ianZbMV3j9J7vhuJQPAgHpQAXl+ukxLVRMXBXwsgi1HjD3WfC09JisoE6ZUUe7EPYBRATsSEMYhLPRyHNyENUJgxUUer1eMXL0xWnvz5V+XaxOUzbFAf37x4eoijNQT5cF1xSRzbhge5fuzO0XqBC/HL9rN6De0txDuEeR832wscJAUI8qVHWKctc03UKsk+rONyCoa5EB+mTeaiZ4itssQU9/Bd2iQxzC933NW0Gjd54JM+dqrXmXw5yOdLpuM+Npg7ZgnGfIzVUlagF6Hxp/B/0oJNfPof7N/Vw7pyH/bAayF+5h6S+6q4hc1lZjIfo7UABSiGx79i1bQ6u2y4BmI/npdHQQ7xR7+9XZqbLT28OvPLD+TIuI8nfj4Vy9KEofGFvCjGAUaKuSL5gfPx7iMHQID0SJCf5vpMKbyMpaGwf2LsQ0zms3keRoRtnMjzfIEP7yd5VqaBPRr5QejHkghSSD9JBzggsJZPwUD/5y/9/cfU/LlhSOxiWpID/T9Bbjz7AROe8tLCIP9Pm6tn6RruZbrE7fsQ5X+orR/LA5eAWP5zNsMg/8vjH3fSwbsnmYGlQf4/LMGeg8Dtf//8ShVEbmiQ/+nGkuq3YBG1h0AZKsr/CuLSsHcoBXLLF0bQ/4j/0De6bhrzNyV/tEsCSHLuMEDuq6WQ/y2Frls6l55WKXNim+6fPgmJDEhHP3vnRNsbMOD/pd10JvFpBUmcjpQWy5yYgEOnb/x0q/ZgIuj/369+k6XdghmVyDQl5af7cWbgXFGkc5eC/k/LRH4DMrfZetFmW1ah2VNZIg93y0PQ/1QE+EUmhi2htbn2drKTtseoQ9D/e4uZURrlvWWPryE2XPz60zwpiXXLScj/eRg7MkkrN1i1Y702vz/+SVS94OPUJT2+2iuvrPhWVxozEVGaqsxO3VK3y7HaIBfuUK51w8vavaAi6daqLTMiUH3eNG1d8emGarGSqu/0h+Al5BiG5dXuV0eVpDiu2ejr0G5qnUr/qtA6j5aPGx2mZkQEupurDe9gO/ECl1gk9A==",
    "base64",
  ),
);
const width = 224,
  height = 424;
const at = (x: number, y: number) => y * width + x;
function setup() {
  const page = { ...makePage(), width, height };
  const b = page.blocks[0];
  b.bbox = {
    x: 40e3 / width,
    y: 16e3 / height,
    w: 144e3 / width,
    h: 384e3 / height,
  };
  b.bubbleLayout = {
    version: 1,
    direction: "vertical",
    origin: "detected",
    regions: [],
    confidence: 1,
    insetRatio: 0,
  };
  b.textRole = "ordinary";
  b.workflowOrigin = {
    initialFontSize: 20,
    geometryKey: workflowRegionKey(page, b),
  };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const grey = (x: number, y: number, g: number) => {
    const i = 4 * at(x, y);
    bitmap.fill(g, i, i + 3);
  };
  for (let y = 16; y < 400; y++)
    for (let x = 40; x < 184; x++) {
      if (x < 88 && y >= 256) continue;
      grey(x, y, tile[((y - 16) % 48) * 48 + ((x - 40) % 48)]);
    }
  for (let y = 370; y < 415; y++)
    for (let x = y - 350; x < y - 347; x++) grey(x, y, 3);
  const word = { x: 40, y: 16, w: 144, h: 384 };
  const text = makeFilledDetection("text", 0, [40, 16, 184, 400]);
  const owner = {
    bounds: { x: 0, y: 0, w: width, h: height },
    data: new Uint8Array(width * height).fill(1),
  };
  const o = {
    bitmap,
    width,
    height,
    page,
    mode: "flux-region" as const,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    bubbleLayoutConstraintBlockIds: [b.id],
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [text],
    },
  };
  return { o, b, owner, text, grey, word };
}
it("reaches the paper inside a dark frame but leaves its ink and the unmasked page exact", () => {
  const { o } = setup();
  const before = buildPatternPageMask({ ...o, measureIdeogramOutline: false });
  const after = buildPatternPageMask(o);
  const image = Buffer.from(o.bitmap);
  pasteMeasuredPaper(after, image, width);
  let fresh = 0;
  for (let k = 0; k < image.length / 4; k++) {
    if (before.pageMask[k] && !after.pageMask[k])
      throw new Error("Lost original mask");
    if (
      !after.pageMask[k] &&
      image.readUInt32LE(4 * k) !== o.bitmap.readUInt32LE(4 * k)
    )
      throw new Error("Outside mask");
    if (!after.pageMask[k] || before.pageMask[k]) continue;
    if (o.bitmap[4 * k] < 232 || image[4 * k] < 254)
      throw new Error("Dark mark");
    fresh++;
  }
  expect(image[at(42, 392) * 4]).toBe(3);
  expect(fresh).toBe(1176);
});

type Field = Parameters<typeof within>[0];
function field() {
  const {
    word,
    o: { bitmap },
    owner: { bounds },
    grey,
  } = setup();
  const sample = {
    bounds,
    data: new Uint8Array(width * height),
    residual: new Uint8Array(width * height),
    ink: new Uint8Array(width * height),
    pixels: new Uint8Array(width * height * 3),
  };
  const s: Field = {
    word,
    width,
    bitmap,
    sample,
    box: [40, 16, 184, 400],
    detected: () => 1,
    near: () => true,
    owns: () => true,
  };
  return { s, grey };
}
function edge(dx: number, dy: number) {
  const { s, grey } = field();
  s.bitmap.fill(255);
  const position = (step: number) => (step < 0 ? 102 : 97);
  const x = position(dx),
    y = position(dy);
  s.box = [
    dx > 0 ? x + 0.5 : 40,
    dy > 0 ? y + 0.5 : 16,
    dx < 0 ? x + 0.5 : 184,
    dy < 0 ? y + 0.5 : 400,
  ];
  for (let j = 0; j < 8; j++) {
    const u = dx ? x : 96 + j,
      v = dy ? y : 96 + j;
    grey(u, v, 247);
    grey(u + 6 * dx, v + 6 * dy, 206);
    grey(u + 7 * dx, v + 7 * dy, 56);
    s.sample.ink[at(u + 7 * dx, v + 7 * dy)] = 1;
  }
  return { x, y, s, grey };
}
it.each([
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
])(
  "requires all eight aligned strokes and white outside the fractional edge %d,%d",
  (dx, dy) => {
    const { x, y, s, grey } = edge(dx, dy);
    expect(within(s, x, y)).toBe(true);
    expect(within(s, x, y, true)).toBe(false);
    expect(within(s, x - dx, y - dy)).toBe(false);
    expect(within(s, x + dx, y + dy)).toBe(true);
    const u = x + 7 * dx,
      v = y + 7 * dy;
    grey(u, v, 140);
    expect(within(s, x, y)).toBe(false);
    grey(u, v, 130);
    s.detected = () => 0;
    expect(within(s, x, y)).toBe(false);
    s.detected = () => 1;
    grey(x - dx, y - dy, 254);
    expect(within(s, x, y)).toBe(false);
    grey(x - dx, y - dy, 255);
    grey(x + dx, y + dy, 254);
    expect(within(s, x, y)).toBe(false);
    grey(x + dx, y + dy, 255);
    grey(x, y, 240);
    expect(within(s, x, y)).toBe(false);
    grey(x, y, 250);
    expect(within(s, x, y)).toBe(false);
  },
);
it("requires positive overlap on only one side and exact integer OCR containment", () => {
  const { s, x, y } = edge(1, 0);
  s.box[0] = x + 1;
  expect(within(s, x, y)).toBe(false);
  s.box[0] -= 1e-6;
  expect(within(s, x, y)).toBe(true);
  s.box[1] = y + 0.2;
  expect(within(s, x, y)).toBe(false);
  expect(within(s, 39, y)).toBe(false);
  expect(within(s, 184, y)).toBe(false);
  expect(within(s, x, 15)).toBe(false);
  expect(within(s, x, 400)).toBe(false);
  expect(inset(s.sample.bounds, s.word)).toBe(16);
  expect(whiteSurround(s)).toBe(true);
  s.bitmap[4 * at(38, 17) + 3] = 250;
  expect(whiteSurround(s, true)).toBe(false);
});
it.each([
  [246, 239, false],
  [246, 240, false],
  [236, 245, true],
])("protects a %d / %d pair even across the first mask", (g, c, masked) => {
  const { s, grey } = edge(1, 0);
  grey(54, 90, g);
  grey(55, 90, c);
  s.sample.data[at(55, 90)] = Number(masked);
  expect(lone(s, 54, 90)).toBe(false);
  grey(55, 90, 255);
  expect(lone(s, 54, 90)).toBe(true);
});
it("separates the rim from the ink bounds and rejects inner art, low ink and poor paper", () => {
  const { s, grey } = field();
  const test = () => rimInk(s, () => 0);
  s.bitmap.fill(255);
  expect(test()).toBeUndefined();
  for (let y = 36; y < 336; y++)
    for (let x = 58; x < 78; x++) {
      grey(x, y, 30);
      s.sample.ink[at(x, y)] = 1;
    }
  expect(test()).toBeUndefined();
  for (let x = 42; x < 62; x++) {
    grey(x, 18, 104);
    s.sample.residual[at(x, 18)] = 8;
  }
  expect(test()).toEqual({ x: 58, y: 36, w: 20, h: 300 });
  expect(rimInk(s, () => 1)).toBeUndefined();
  expect(rimInk(s, () => undefined)).toBeUndefined();
  grey(64, 80, 104);
  s.sample.residual[at(64, 80)] = 1;
  expect(test()).toBeUndefined();
  s.sample.residual.fill(1);
  expect(test()).toBeUndefined();
  s.word.w = 95;
  expect(test()).toBeUndefined();
  s.word.w = 100;
  s.word.h = 292;
  expect(test()).toBeUndefined();
});
it("requires enough clean reference cells and a verified dark stroke in each accepted cell", () => {
  const { s, grey } = field();
  s.bitmap.fill(255);
  const codec = {
    select: () => false,
    edge: () => false,
    test: () => undefined,
  };
  const balanced = (_: Field, x: number) => (x < 80 ? "bank" : "print");
  expect(marginCells(s, codec, () => "bank")).toBeUndefined();
  expect(marginCells(s, codec, () => "print")).toBeUndefined();
  expect(marginCells(s, codec, balanced)).toBeUndefined();
  codec.select = () => true;
  expect(marginCells(s, codec, balanced)?.marks.length).toBe(0);
  grey(98, 100, 111);
  s.sample.ink[at(98, 100)] = 1;
  expect(marginCells(s, codec, balanced)?.marks).toEqual(
    Uint32Array.of(at(96, 96)),
  );
  s.detected = () => 0;
  expect(marginCells(s, codec, balanced)?.marks.length).toBe(0);
  s.detected = () => 1;
  grey(81, 94, 24);
  s.sample.residual[at(81, 94)] = 6;
  expect(marginCells(s, codec, balanced)?.marks.length).toBe(0);
});
it.each(["score", "crop", "owner", "manual", "selected", "sound"])(
  "does not extend the paper on %s conflicts",
  (key) => {
    const { o, b, text, owner } = setup();
    if (key === "score") text.score = 0.89;
    if (key === "crop") text.box[0] = 49;
    if (key === "manual" && b.bubbleLayout) b.bubbleLayout.origin = "manual";
    if (key === "sound") b.textRole = "sound";
    if (key === "owner") owner.data.fill(0);
    const opts = key === "selected" ? { ...o, blockId: b.id } : o;
    const before = buildPatternPageMask({
      ...opts,
      measureIdeogramOutline: false,
    });
    const after = buildPatternPageMask(opts);
    expect(Buffer.from(after.pageMask).equals(before.pageMask)).toBe(true);
  },
);
it("rejects narrow retries, reused samples and inconsistent source dimensions", () => {
  const { o, b, word, owner } = setup();
  const frame = owner.bounds;
  expect(
    ideogramRinging({ ...o, height: height + 1 }, b, word, frame),
  ).toBeUndefined();
  expect(ideogramRinging(o, b, word, word)).toBeUndefined();
  expect(
    ideogramRinging(
      { ...o, sourceEraseConstraintsByBlock: undefined },
      b,
      word,
      frame,
    ),
  ).toBeUndefined();
  const callback = ideogramRinging(o, b, word, frame);
  const { s } = field();
  expect(callback).toBeDefined();
  callback?.(s.sample);
  expect(s.sample.residual.some(Boolean)).toBe(false);
});

function borderedCaption() {
  const { o, b, owner, grey } = setup();
  // Leave the print in its original JPEG cells; replace the oblique line
  // with a complete narrow rectangular caption surrounding the print.
  for (let y = 0; y < height; y++)
    if (y < 64 || y >= 352)
      o.bitmap.fill(255, 4 * y * width, 4 * (y + 1) * width);
  for (let y = 224; y < 256; y++) for (let x = 40; x < 88; x++) grey(x, y, 255);
  // The OCR box is wider than its native text and includes the right rule.
  const word = { x: 40, y: 64, w: 150, h: 288 };
  b.bbox = {
    x: 40e3 / width,
    y: 64e3 / height,
    w: 150e3 / width,
    h: 288e3 / height,
  };
  if (!b.workflowOrigin) throw Error("missing origin");
  b.workflowOrigin.geometryKey = workflowRegionKey(o.page, b);
  o.typographySegmentation.detections = [
    makeFilledDetection("text", 0, [40, 64, 184, 352]),
  ];
  owner.bounds = { x: 35, y: 24, w: 154, h: 360 };
  owner.data = new Uint8Array(154 * 360).fill(1);
  for (let x = 34; x <= 189; x++) for (const y of [23, 384]) grey(x, y, 5);
  for (let y = 23; y <= 384; y++) for (const x of [34, 189]) grey(x, y, 5);
  return { o, b, word, grey, owner };
}

it.each([
  ["crossing", 189, 111, 1],
  ["one-pixel gutter", 190, 111, 1],
  ["outside", 191, 111, 0],
  ["above", 60, 12, 0],
  ["below", 90, 386, 0],
  ["left", 19, 47, 0],
] as const)(
  "retains the complete caption and shared mask contract for %s print",
  (_kind, x, y, atRule) => {
    const { o } = borderedCaption();
    const frame = {
      bounds: { x: 0, y: 0, w: width, h: height },
      data: new Uint8Array(width * height).fill(1),
    };
    const modelMask = {
      bounds: { x, y, w: 10, h: 10 },
      data: new Uint8Array(100).fill(1),
    };
    const plan = { modelMask, compositeMask: frame, constraint: frame };
    protectNeighboringCaptions(o, plan);
    expect(plan.constraint).toBe(plan.compositeMask);
    expect(plan.constraint.data[at(189, 111)]).toBe(atRule);
    expect(plan.constraint.data[at(34, 384)]).toBe(atRule);
    expect(plan.constraint.data[at(190, 111)]).toBe(atRule);
    expect(plan.constraint.data[at(191, 111)]).toBe(1);
    expect(frame.data[at(34, 384)]).toBe(1);
    expect(modelMask.data.every(Boolean)).toBe(true);
  },
);
it("checks the original four rules and limits JPEG repairs to the inner caption", () => {
  const { o } = borderedCaption();
  const src = Buffer.from(o.bitmap);
  const prior = buildPatternPageMask({ ...o, measureIdeogramOutline: false });
  const after = buildPatternPageMask(o);
  const output = Buffer.from(src);
  pasteMeasuredPaper(after, output, width);
  let repaired = 0;
  for (let i = 0; i < after.pageMask.length; i++) {
    if (!after.pageMask[i] && prior.pageMask[i])
      throw Error("Dropped existing print");
    if (!after.pageMask[i] || prior.pageMask[i]) continue;
    const x = i % width,
      y = Math.floor(i / width);
    if (x < 43 || x >= 181 || y < 64 || y >= 352)
      throw Error("Exceeded interior");
    if (o.bitmap[4 * i] < 232 || output[4 * i] < 254)
      throw Error("Changed dark or tinted paper");
    repaired++;
  }
  expect(o.bitmap.equals(src)).toBe(true);
  expect(repaired).toBeGreaterThan(150);
  for (const i of [at(34, 112), at(189, 272), at(128, 23), at(70, 384)])
    expect(output[4 * i]).toBe(5);
});

it.each([
  "open",
  "clipped",
  "peer",
  "joint",
  "prior",
  "hole",
  "shade",
] as const)("does not extend a caption repair with %s evidence", (kind) => {
  const { o, b, grey, owner, word } = borderedCaption();
  const options: Parameters<typeof buildPatternPageMask>[0] = o;
  if (kind === "open") for (let y = 70; y < 220; y++) grey(34, y, 255);
  if (kind === "clipped")
    options.sourceEraseConstraintsByBlock = {
      [b.id]: { ...owner, clippedReading: word },
    };
  if (kind === "peer")
    o.typographySegmentation.detections.push(
      makeFilledDetection("onomatopoeia", 1, [120, 106, 150, 127]),
    );
  if (kind === "joint")
    options.sharedInpaintGroupIdsByBlock = { [b.id]: ["joined"] };
  if (kind === "prior") o.page.inpaintedImagePath = "previous.png";
  if (kind === "hole") owner.data[100 * 154 + 61] = 0;
  if (kind === "shade") grey(68, 298, 251);
  const prior = buildPatternPageMask({
    ...options,
    measureIdeogramOutline: false,
  });
  const after = buildPatternPageMask(options);
  expect(Buffer.from(after.pageMask).equals(prior.pageMask)).toBe(true);
});

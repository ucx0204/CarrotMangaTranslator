import { assert, expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import {
  protectUnselectedFluxPlan,
  verifiedSoundPeer,
} from "../src/main/inpainting/patternBlockEligibility";
import { slantedPrint } from "../src/main/inpainting/ideogramSlantedPrint";
import { bboxToPixelRect } from "../src/main/inpainting/maskGeometry";
import { qwenCompositeOwnership } from "../src/main/inpainting/fluxCompositeConstraint";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import type { InpaintingWindowMask as Mask } from "../src/main/inpainting/inpaintingEngine";

const width = 240,
  height = 720;
const at = (x: number, y: number) => y * width + x;
function pageFrame() {
  const page = makePage(),
    b = page.blocks[0];
  page.width = width;
  page.height = height;
  page.blocks = [b];
  b.textRole = "sound";
  b.sourceDirection = "horizontal";
  b.sourceText = "こうして少年は城から旅立っていった";
  b.translatedText = "그렇게 소년은 성을 떠났다";
  b.bbox = { x: 0, y: 0, w: 1000, h: 1000 };
  b.bboxSpace = "normalized_1000";
  b.renderBbox = { ...b.bbox };
  b.renderBboxSpace = "normalized_1000";
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "title",
        bbox: b.bbox,
        createdAt: page.createdAt,
        detectorConfidence: 1,
      },
    ],
    resolvedRegions: [
      { blockId: b.id, regionId: "title", resolvedAt: page.createdAt },
    ],
  };
  return { page, b };
}

const bounds = { x: 0, y: 0, w: width, h: height };
const cell = (n = 0): Mask => ({
  bounds,
  data: new Uint8Array(width * height).fill(n),
});
type Raster = {
  body?: boolean;
  pair?: "wide" | "near" | "single" | "many" | "wrong";
  red?: boolean;
  accent?: number;
};
function scene({ body = true, pair, red = false, accent = 125 }: Raster = {}) {
  const { page, b } = pageFrame();
  const bitmap = Buffer.alloc(width * height * 4, 99);
  const spot = red ? [43, 30, 237] : [25, 231, 210],
    white = [255, 250, 251];
  const base = cell();
  function stamp(
    x0: number,
    y0: number,
    w: number,
    h: number,
    color: number[],
    shape: "corner" | "square" | "left" | "seed" = "square",
  ) {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (shape === "corner" && x >= 15 && y >= 15) continue;
        if (shape === "left" && x < 28 && y < 28) continue;
        const i = at(x + x0, y + y0);
        bitmap.set(color, i * 4);
        if (shape === "seed") base.data[i] = 1;
      }
  }
  function column(x: number, col: number) {
    for (const y of [48, 105, 168, 329, 383, 435, 491, 578]) {
      if (body || col)
        stamp(x - Math.round(0.08 * y) - 15, y - 17, 31, 35, white);
    }
  }
  column(196, 1);
  column(125, 0);
  stamp(154, 230, 44, 44, spot, "corner");
  if (pair !== "single")
    stamp(
      130,
      pair === "near" ? 305 : 530,
      pair === "wide" ? 54 : 44,
      44,
      spot,
      pair === "wrong" ? "left" : "corner",
    );
  if (pair === "many") stamp(160, 75, 44, 44, spot, "corner");
  const left = accent - 75;
  stamp(left, 625, 49, 41, spot, "seed");
  const bottom = makeFilledDetection("onomatopoeia", 1, [
    left,
    625,
    left + 49,
    666,
  ]);
  const neighbour = makeFilledDetection("text", 0, [4, 7, 102, 307]);
  const panel = makeFilledDetection("panel", 3, [0, 0, width, height]);
  const logits = new Float32Array(width * height).fill(-10);
  for (let y = 7; y < 307; y++)
    for (let x = 7; x < 47; x++) logits[at(x, y)] = 10;
  neighbour.mask = { width, height, logits };
  stamp(7, 7, 40, 300, [233, 52, 30]);
  const peer = {
    ...b,
    id: "other",
    textRole: "ordinary" as const,
    bbox: { x: 16, y: 10, w: 408, h: 417 },
    sourceText: "旅館",
    rotationDeg: 5,
  };
  page.blocks.push(peer);
  const seg = {
    imageWidth: width,
    imageHeight: height,
    detections: [neighbour, bottom, panel],
  };
  const o = {
    page,
    width,
    height,
    bitmap,
    blockIds: [b.id],
    typographySegmentation: seg,
    mode: "flux-region",
    conditionOnTypography: true,
  };
  const plan = {
    modelMask: base,
    compositeMask: cell(),
    constraint: cell(),
    featherPx: 8,
    speechBubble: false,
    usesTypographySegmentation: true,
  };
  return { o, b, plan, peer, seg, neighbour, bottom };
}
type Input = Parameters<typeof slantedPrint>[0];
type Example = ReturnType<typeof scene>;
function inspect({ o, b, plan }: Example, patch?: Partial<Input>) {
  return slantedPrint({ ...o, ...patch }, b, plan, bboxToPixelRect);
}
function declines(z: Example, patch?: Partial<Input>) {
  const masks = { ...z.plan };
  expect(inspect(z, patch)).toBeUndefined();
  expect(z.plan.modelMask).toBe(masks.modelMask);
  expect(z.plan.compositeMask).toBe(masks.compositeMask);
  expect(z.plan.constraint).toBe(masks.constraint);
  expect(z.plan.featherPx).toBe(masks.featherPx);
}
it.each([true, false])(
  "uses the actual accent and the illustrated title slant with red pigment = %s",
  (red) => {
    const { o, b, plan, peer } = scene({ red });
    const raw = Buffer.from(o.bitmap),
      old = plan.modelMask.data.slice();
    const soundPeer = verifiedSoundPeer(o, b, plan, {});
    expect(typeof soundPeer).toBe("function");
    if (typeof soundPeer !== "function") throw Error("missing title evidence");
    expect(soundPeer("unverified", bounds)).toBeUndefined();
    const guard = soundPeer(peer.id, bounds);
    assert.isDefined(guard);
    expect(readWindowMaskPixel(guard, 30, 160)).toBe(1);
    expect(readWindowMaskPixel(guard, 94, 151)).toBe(0);
    protectUnselectedFluxPlan(plan, { ...o, soundPeer });
    expect(o.bitmap.equals(raw)).toBe(true);
    expect(Buffer.from(plan.modelMask.data).equals(old)).toBe(true);
    expect(readWindowMaskPixel(plan.compositeMask, 96, 168)).toBe(1);
    expect(readWindowMaskPixel(plan.compositeMask, 135, 551)).toBe(1);
    expect(readWindowMaskPixel(plan.constraint, 49, 83)).toBe(0);
    expect(plan.constraint.slantedHalo).toBe(true);
    expect(plan.featherPx).toBeGreaterThan(12);
  },
);
it("keeps the recovered halo available to the decider but honours the neighbouring cutout", () => {
  const z = scene(),
    { plan } = z;
  expect(inspect(z)).toBeDefined();
  const args = {
    cropStrategy: "worker-resize",
    index: 0,
    runOptions: { compositeConstraints: [plan.constraint] },
    compositeMasks: [plan.compositeMask],
  } as Parameters<typeof qwenCompositeOwnership>[0];
  const crop = {
    localMask: plan.modelMask.data,
    paddedBounds: bounds,
    processSize: { width, height },
  };
  const owned = qwenCompositeOwnership(args, crop);
  assert.isDefined(owned);
  expect(owned[at(54, 106)]).toBe(0);
  const plain = { ...plan.constraint, slantedHalo: undefined };
  const core = qwenCompositeOwnership(
    { ...args, runOptions: { compositeConstraints: [plain] } },
    crop,
  );
  assert.isDefined(core);
  expect(core.some((v, i) => v && !owned[i])).toBe(false);
  expect(owned.some((v, i) => v && !core[i])).toBe(true);
});

it("does not reassign a stored edit, a protected selection or a neighbouring dialogue", () => {
  const a = scene(),
    { o, b, peer, plan } = a;
  for (const extra of [
    { blockIds: [b.id, peer.id] },
    { hasProtectedMask: true },
    { protectedMask: new Uint8Array(width * height) },
    { mode: "brush" },
    { workflowDialogueRunId: "pending" },
    { bitmap: Buffer.alloc(1) },
    { sourceEraseConstraintsByBlock: { [peer.id]: cell() } },
    { page: { ...o.page, maskProvenance: "actual-mask" as const } },
    { page: { ...o.page, inpaintedImagePath: "previous.png" } },
  ])
    declines(a, extra);
  b.rotationDeg = 9;
  declines(a);
  b.rotationDeg = 0;
  b.renderBbox = { ...b.bbox, w: 900 };
  declines(a);
  delete b.renderBbox;
  peer.inpaintExcluded = true;
  declines(a);
  peer.inpaintExcluded = false;
  peer.bbox.x = 285;
  declines(a);
  peer.bbox.x = 16;
  plan.speechBubble = true;
  declines(a);
  plan.speechBubble = false;
  plan.usesTypographySegmentation = false;
  declines(a);
});
it("refuses missing, overlapping or ambiguous detector evidence", () => {
  const a = scene(),
    { seg, neighbour, bottom } = a;
  seg.detections = [neighbour];
  declines(a);
  seg.detections = [neighbour, bottom, { ...bottom }];
  declines(a);
  seg.detections = [
    neighbour,
    bottom,
    makeFilledDetection("bubble", 2, [3, 200, 40, 300]),
  ];
  declines(a);
  seg.detections = [neighbour, { ...bottom, box: [20, 21, 120, 121] }];
  declines(a);
  seg.detections = [{ ...neighbour, mask: undefined }, bottom];
  declines(a);
  seg.detections = [neighbour, bottom];
  assert.isDefined(neighbour.mask);
  neighbour.mask.logits.fill(-10);
  declines(a);
});
it("keeps a complete mask or unmatched stencil as originally measured", () => {
  const z = scene();
  z.plan.compositeMask = cell(1);
  declines(z);
  z.plan.compositeMask = cell();
  z.plan.modelMask.ideogramPrint = "glow";
  declines(z);
  z.plan.modelMask = cell(0);
  declines(z);
  z.plan.modelMask = cell(1);
  declines(z);
  z.plan.modelMask = z.plan.compositeMask;
  z.o.bitmap.fill(255);
  declines(z);
  const dark = scene();
  dark.o.bitmap.fill(35);
  declines(dark);
});
it.each<Raster>([
  { body: false },
  { pair: "wide" },
  { pair: "near" },
  { pair: "single" },
  { pair: "many" },
  { pair: "wrong" },
  { accent: 188 },
  { accent: 78 },
])(
  "requires two complete light rows, an isolated accent and a single matching pair (%j)",
  (settings) => {
    declines(scene(settings));
  },
);

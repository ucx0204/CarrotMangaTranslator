import { PNG } from "pngjs";
import { assert, expect, it, vi } from "vitest";
import { speechEdge } from "../src/main/pipeline/ideogramLetteringSpeechEdge";
import { planSoundComposition } from "../src/main/pipeline/ideogramLetteringSoundPlan";
import type { LetteringWork } from "../src/main/pipeline/ideogramLetteringTemplate";
import { usesReviewedSoundFrame } from "../src/main/pipeline/ideogramLetteringFrame";
import { placeLetteringAroundNeighbors } from "../src/main/pipeline/ideogramLetteringNeighbors";
import { prepareIdeogramLetteringPreview } from "../src/main/pipeline/ideogramLettering";
import { createIdeogramLetteringPreviewService } from "../src/main/application/ideogramLetteringPreview";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import { getActiveGeneratedLettering } from "../src/shared/generatedLettering";
import {
  applyApprovedIdeogramLettering,
  type IdeogramLetteringRequest,
} from "../src/shared/ideogramLettering";
import {
  createPageJobTargetSnapshot,
  createPageRevision,
} from "../src/shared/pageRevision";
import type { TranslationBlock } from "../src/shared/textTypes";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

vi.mock("electron", () => ({
  app: { isPackaged: false },
  nativeImage: {
    createFromBuffer: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 288, height: 288 }),
    }),
  },
}));

function paper(blank = false) {
  const png = new PNG({ width: 288, height: 288 });
  if (!blank) png.data.fill(255);
  return png;
}
type Box = [number, number, number, number];
function rectangle(
  png: PNG,
  [x, y, w, h]: Box,
  color = 0x111111,
  opacity = 255,
) {
  const rgba = [color >> 16, color >> 8, color, opacity];
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++) png.data.set(rgba, 4 * (i + png.width * j));
}
function occupied(png: PNG, [x, y, w, h]: Box) {
  let n = 0;
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++)
      if (png.data[4 * (i + png.width * j) + 3]) n++;
  return n;
}
function colors(png: PNG) {
  const pixels: number[] = [];
  for (let k = 0; k < png.data.length; k += 4)
    if (png.data[k + 3]) pixels.push(png.data.readUInt32LE(k));
  return pixels.sort((a, b) => a - b);
}
function sound(overrides: Partial<TranslationBlock> = {}): TranslationBlock {
  return {
    ...makeBlock(),
    id: "title",
    textRole: "sound",
    bboxSpace: "pixels",
    bbox: { x: 0, y: 0, w: 288, h: 288 },
    translatedText: "붕",
    ...overrides,
  };
}
function peer(
  [x, y, w, h]: Box,
  overrides: Partial<TranslationBlock> = {},
): TranslationBlock {
  return {
    ...makeBlock(),
    id: "neighbor",
    textRole: "ordinary",
    textDisplayMode: "translation-only",
    translatedText: "",
    bboxSpace: "pixels",
    bbox: { x, y, w, h },
    ...overrides,
  };
}
function setup(block: TranslationBlock, ...peers: TranslationBlock[]) {
  const page = {
    ...makePage(),
    width: 576,
    height: 576,
    blocks: [block, ...peers],
  };
  return {
    page,
    position: (drawing: PNG, source = paper(), effect = true) =>
      placeLetteringAroundNeighbors(effect, page, block, drawing, source),
  };
}
const center: Box = [126, 120, 32, 48];
function single() {
  const layer = paper(true);
  rectangle(layer, [56, 122, 176, 36]);
  rectangle(layer, [71, 161, 23, 20], 0x881200, 15);
  return layer;
}

it.each([true, false])(
  "reserves the OCR-only speech without cutting detached punctuation, room available %s",
  (fits) => {
    const block = sound({ translatedText: "찰칵!\n\n찰칵!\n찰칵!" });
    const second: Box = [205, 221, 36, 40];
    const { position, page } = setup(
      block,
      peer(center),
      peer(second, { id: "speech", translatedText: "네?" }),
    );
    const before = structuredClone(page);
    const image = paper(true);
    for (let i = 0; i < 3; i++) {
      const y = 22 + 95 * i;
      const edge = fits ? 164 : 234;
      rectangle(image, [68, y, edge - 72, 47], 0x327791 + i);
      rectangle(image, [edge, y, 7, 37]);
      rectangle(image, [edge, y + 40, 7, 7], 0x9811bb, 31);
    }
    const expected = colors(image);
    const model = paper(true);
    model.data.set(image.data);
    if (!fits) {
      expect(() => position(image)).toThrow("이웃 대사");
      expect(model.data.equals(image.data)).toBe(true);
      return;
    }
    const place = position(image);
    expect(place?.(model)).toBe(true);
    for (const layer of [image, model]) {
      expect(colors(layer)).toEqual(expected);
      expect(occupied(layer, center)).toBe(0);
      expect(occupied(layer, second)).toBe(0);
    }
    expect(model.data.equals(image.data)).toBe(true);
    expect(page).toEqual(before);
  },
);

it("rechecks the model separately and does not move a clear guide or copy its ink", () => {
  const { position } = setup(
    sound({ renderDirection: "vertical" }),
    peer(center),
  );
  const guide = paper(true);
  rectangle(guide, [10, 20, 25, 255]);
  const previous = Buffer.from(guide.data);
  const place = position(guide);
  const model = single(),
    expected = colors(model);
  expect(place?.(model)).toBe(true);
  expect(colors(model)).toEqual(expected);
  expect(occupied(model, center)).toBe(0);
  expect(guide.data.equals(previous)).toBe(true);
  expect(place?.(model)).toBe(true);
});

it("maps normalized pages to a smaller transparent layer and respects transformed and approved neighbors", () => {
  const block = sound({
    bboxSpace: "normalized_1000",
    bbox: { x: 0, y: 0, w: 1000, h: 1000 },
  });
  const art = peer([500, 4, 30, 20], {
    renderBboxSpace: "normalized_1000",
    renderBbox: { x: 437.5, y: 437.5, w: 125, h: 125 },
    rotationDeg: 30,
    generatedLettering: {
      version: 1,
      sourceText: "source",
      translatedText: "",
      dataUrl:
        "data:image/png;base64," + PNG.sync.write(single()).toString("base64"),
    },
  });
  const { position } = setup(block, art);
  const layer = single();
  expect(position(layer)).toBeDefined();
  expect(occupied(layer, center)).toBe(0);
});

it("keeps an unpainted or protected original when a separate text frame is hidden", () => {
  const hidden = peer(center, {
    textOpacity: 0,
    inpaintExcluded: true,
    renderBboxSpace: "pixels",
    renderBbox: { x: 300, y: 300, w: 40, h: 35 },
  });
  const layer = single();
  const { position } = setup(sound(), hidden);
  position(layer);
  expect(occupied(layer, center)).toBe(0);
});

it("ignores a disabled picture, empty or hidden text, a duplicate source and a mere edge overlap", () => {
  const picture = {
    version: 1 as const,
    enabled: false,
    dataUrl: "",
    sourceText: "",
    translatedText: "",
  };
  const { position } = setup(
    sound(),
    peer(center, { sourceText: "", generatedLettering: picture }),
    peer(center, { id: "hidden", textOpacity: 0 }),
    peer([0, 0, 283, 280], { id: "duplicate" }),
    peer([270, 90, 60, 120], { id: "outside" }),
  );
  const layer = single(),
    before = Buffer.from(layer.data);
  expect(position(layer)).toBeUndefined();
  expect(layer.data.equals(before)).toBe(true);
});

it("preserves ordinary lettering, a hand-placed frame and the editor's own transforms", () => {
  const layer = single(),
    before = Buffer.from(layer.data);
  for (const block of [
    sound({ renderBbox: { x: 1, y: 10, w: 360, h: 330 } }),
    sound({ rotationDeg: 15 }),
  ])
    expect(setup(block, peer(center)).position(layer)).toBeUndefined();
  expect(
    setup(sound(), peer(center)).position(layer, paper(), false),
  ).toBeUndefined();
  expect(layer.data.equals(before)).toBe(true);
});

it("does not move part of a word when no intact translation fits", () => {
  const { position } = setup(sound(), peer(center));
  const unsafe = paper(true);
  rectangle(unsafe, [3, 3, 282, 282]);
  const before = Buffer.from(unsafe.data);
  expect(() => position(unsafe)).toThrow("이웃 대사");
  const place = position(paper(true));
  expect(place?.(unsafe)).toBe(false);
  expect(unsafe.data.equals(before)).toBe(true);
});

it("keeps one sloping run intact around multiple obstacles without cutting through its alpha", () => {
  const obstacles = Array.from({ length: 9 }, (_, i) =>
    peer([40 + 23 * i, 118, 14, 34], { id: String(i) }),
  );
  const { position } = setup(
    sound({ translatedText: "두근두근두근두근!!" }),
    ...obstacles,
  );
  const layer = paper(true);
  for (let i = 0; i < 180; i++)
    rectangle(layer, [53 + i, 98 + Math.floor(0.3 * i), 1, 30], 0x228844 + i);
  const before = colors(layer);
  position(layer);
  expect(colors(layer)).toEqual(before);
  for (const other of obstacles)
    expect(occupied(layer, [other.bbox.x, 118, 14, 34])).toBe(0);
});

it("aligns ink with the original colored title without moving the reference or the rest of the page", () => {
  const src = new PNG({ width: 384, height: 152 });
  src.data.fill(Buffer.from([255, 248, 244, 255]));
  for (let i = 0; i < 6; i++) {
    const x = 6 + i * 64;
    rectangle(src, [x, 20, 49, 110], i % 2 ? 0x195497 : 0xb50f49);
    rectangle(src, [x + 8, 28, 33, 94], 0xfff8f4);
  }
  const layer = new PNG({ width: 384, height: 152 });
  rectangle(layer, [122, 54, 133, 35]);
  const ref = Buffer.from(src.data),
    pixels = colors(layer);
  const region: Box = [224, 34, 32, 78];
  const block = sound({ bbox: { x: 0, y: 0, w: 384, h: 152 } });
  const { position } = setup(block, peer(region));
  position(layer, src);
  expect(occupied(layer, region)).toBe(0);
  expect(src.data.equals(ref)).toBe(true);
  expect(colors(layer)).toEqual(pixels);
});

function bars(mode: "template" | "hollow" | "solid") {
  const png = paper(mode === "template");
  for (let i = 0; i < 5; i++) {
    const y = 24 + 48 * i;
    rectangle(png, [30, y, 228, 33], 0x060606);
    if (mode === "hollow") rectangle(png, [36, y + 6, 216, 21], 0xffffff);
  }
  return png;
}
function decode(url: string | undefined) {
  if (!url) throw new Error("Expected a transparent candidate");
  return PNG.sync.read(Buffer.from(url.split(",")[1], "base64"));
}

function preview(obstacle: Box) {
  const block = sound();
  const { page } = setup(block, peer(obstacle));
  const target = createPageJobTargetSnapshot("chapter", page);
  const request: IdeogramLetteringRequest = {
    requestId: "trial",
    blockIds: [block.id],
    target,
    variant: "ideogram-4.6-q4",
    seed: 42,
  };
  const raw = Buffer.from(PNG.sync.write(bars("solid")));
  const template = PNG.sync.read(PNG.sync.write(bars("template")));
  const edit = vi.fn(async (job: IdeogramEdit) =>
    job.seed === 42 ? PNG.sync.write(bars("hollow")) : raw,
  );
  const service = createIdeogramLetteringPreviewService({
    openPage: async () => structuredClone(page),
    createPageRevision,
    prepare: (p, q, s) =>
      prepareIdeogramLetteringPreview(p, q, s, {
        dataRoot: "",
        readCrops: async () => [raw],
        openRenderer: async () => ({
          render: async () => ({ text: "붕", template }),
          close: () => {},
        }),
        acquire: async () => ({ engine: { edit }, release: async () => {} }),
      }),
  });
  return { page, service, edit, request };
}

it("adjusts both choices after inference without changing its references or retry seed, then approves and reloads exactly once", async () => {
  const box: Box = [33, 34, 14, 14];
  const { service, request, page, edit } = preview(box);
  const original = structuredClone(page);
  const {
    items: [item],
  } = await service.previewIdeogramLettering(request);
  expect(item.issue).toBeUndefined();
  expect(item.retrySeed).toBe(43);
  expect(edit.mock.calls.map(([j]) => j.seed)).toEqual([42, 43]);
  const reference = preview([370, 420, 20, 30]);
  const {
    items: [baseline],
  } = await reference.service.previewIdeogramLettering(reference.request);
  expect(edit.mock.calls[0][0].refs).toEqual(
    reference.edit.mock.calls[0][0].refs,
  );
  for (const kind of ["guide", "generated"] as const) {
    const previous = decode(baseline[kind]),
      now = decode(item[kind]);
    expect(occupied(previous, box)).toBeGreaterThan(0);
    expect(occupied(now, box)).toBe(0);
    expect(colors(now)).toEqual(colors(previous));
  }
  const action = {
    requestId: request.requestId,
    target: request.target,
    selections: [{ blockId: "title", choice: "generated" as const }],
  };
  const approved = await service.approveIdeogramLettering(action);
  await expect(service.approveIdeogramLettering(action)).rejects.toThrow();
  const next = applyApprovedIdeogramLettering(
    "chapter",
    page,
    approved,
    createPageRevision,
  );
  const loaded = JSON.parse(JSON.stringify(next)) as typeof page;
  expect(getActiveGeneratedLettering(loaded.blocks[0])?.dataUrl).toBe(
    item.generated,
  );
  expect(loaded.blocks[1]).toEqual(original.blocks[1]);
  expect(page).toEqual(original);
  await service.dispose();
  await reference.service.dispose();
});

it.each([42, 43])(
  "keeps the safely placed alternative if seed %i cannot fit",
  async (seed) => {
    const box: Box = [33, 34, 14, 14];
    const { service, request, edit } = preview(box);
    edit.mockImplementation(async (job) => {
      const reply = bars(job.seed === 42 ? "hollow" : "solid");
      if (job.seed === seed) {
        rectangle(reply, [2, 2, 2, 2]);
        rectangle(reply, [284, 284, 2, 2]);
      }
      return Buffer.from(PNG.sync.write(reply));
    });
    const {
      items: [item],
    } = await service.previewIdeogramLettering(request);
    expect(item.issue).toBeUndefined();
    expect(item.retrySeed).toBe(seed === 42 ? 43 : undefined);
    expect(item.hollow).toBe(seed === 43 ? true : undefined);
    expect(occupied(decode(item.generated), box)).toBe(0);
    await service.dispose();
  },
);

function reviewed(overrides: Partial<TranslationBlock> = {}) {
  const bbox = { x: 0, y: 0, w: 500, h: 500 };
  const block = sound({
    bbox,
    renderBbox: { ...bbox },
    bboxSpace: "normalized_1000",
    renderBboxSpace: "normalized_1000",
    autoFitText: true,
    ...overrides,
  });
  const { page, position } = setup(block, peer(center));
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [{ id: "r", bbox: { ...bbox }, detectorConfidence: 1 }],
    regionOverrides: [],
    manualRegions: [],
    resolvedRegions: [{ regionId: "r", blockId: block.id, resolvedAt: "now" }],
  };
  return { page, block, position, review: page.soundEffectReview };
}

it.each(["detector", "override", "manual"])(
  "places a duplicated automatic frame from a resolved %s region like the same unframed sound",
  (kind) => {
    const { block, position, page, review } = reviewed({
      fontFamily: "Nanum Myeongjo",
      bold: true,
    });
    const [region] = review.regions;
    if (kind === "detector") {
      // A fractional detector box covers the same 288 x 288 pixel crop.
      region.bbox = { x: 0.4, y: 0.1, w: 499.6, h: 499.9 };
    }
    if (kind === "manual") {
      review.regions = [];
      review.manualRegions.push({
        ...region,
        detectorConfidence: 1,
        createdAt: "now",
      });
    }
    if (kind === "override") {
      review.regionOverrides.push({
        regionId: "r",
        bbox: { ...region.bbox },
        updatedAt: "now",
      });
      region.bbox.w = 400;
    }
    const before = structuredClone(page);
    const plain = reviewed({
      renderBbox: undefined,
      renderBboxSpace: undefined,
    });
    expect(usesReviewedSoundFrame(plain.page, plain.block)).toBe(false);
    const guide = single(),
      model = single(),
      expected = single();
    plain.position(expected);
    const place = position(guide);
    expect(place?.(model)).toBe(true);
    for (const result of [guide, model]) {
      expect(occupied(result, center)).toBe(0);
      expect(result.data.equals(expected.data)).toBe(true);
      expect(colors(result)).toEqual(colors(single()));
    }
    expect(page).toEqual(before);
    expect(page.blocks[0]).toBe(block);
  },
);

it("respects subpixel edits to either rectangle even if the other one was also moved", () => {
  const base = { x: 0, y: 0, w: 500, h: 500 };
  for (const key of ["x", "y", "w", "h"] as const) {
    const changed = { ...base, [key]: base[key] + (0.001 * 1000) / 576 };
    for (const overrides of [
      { renderBbox: changed },
      { bbox: changed },
      { bbox: changed, renderBbox: { ...changed } },
    ]) {
      const { position } = reviewed(overrides);
      const layer = single();
      expect(position(layer)).toBeUndefined();
      expect(layer.data.equals(single().data)).toBe(true);
    }
  }
});

it("keeps other coordinate spaces, explicit sizing, direction, and all editor transforms fixed", () => {
  const start = { x: 0, y: 0 },
    control = { x: 1, y: 0 },
    end = { x: 1, y: 1 };
  const cases: Partial<TranslationBlock>[] = [
    { textRole: "ordinary" },
    { autoFitText: false },
    { autoFitText: undefined },
    { fontSizeIntent: "manual" },
    { bboxSpace: undefined },
    { renderBboxSpace: undefined },
    { bboxSpace: "pixels" },
    { renderBboxSpace: "pixels" },
    { bboxSpace: "pixels", renderBboxSpace: "pixels" },
    { layoutIntent: "horizontal" },
    { layoutIntentSuppressed: true },
    { bubbleLayoutPaddingRatio: 0.1 },
    {
      bubbleLayout: {
        version: 1,
        direction: "horizontal",
        origin: "manual",
        regions: [],
        confidence: 1,
        insetRatio: 0,
      },
    },
    { rotationDeg: 0.01 },
    {
      perspectiveTransform: {
        version: 1,
        corners: [start, control, end, { x: 0, y: 1 }],
      },
    },
    {
      warpTransform: {
        version: 1,
        gridSize: 3,
        points: Array.from({ length: 16 }, (_, i) => ({
          x: (i % 4) / 3,
          y: Math.floor(i / 4) / 3,
        })),
      },
    },
    {
      curveLayout: {
        version: 1,
        path: { type: "quadratic", start, control, end },
        alignment: "center",
        offsetEm: 0,
        orientation: "tangent",
      },
    },
  ];
  for (const overrides of cases) {
    const { position, page } = reviewed(overrides);
    const layer = single(),
      before = structuredClone(page);
    expect(position(layer)).toBeUndefined();
    expect(layer.data.equals(single().data)).toBe(true);
    expect(page).toEqual(before);
  }
});

it("requires one unambiguous review for the same effective region and block", () => {
  for (const edit of [
    ({ page }) => {
      delete page.soundEffectReview;
    },
    ({ review }) => {
      review.resolvedRegions = [];
    },
    ({ review }) => {
      review.dismissedRegionIds = ["r"];
    },
    ({ review }) => {
      review.regions[0].id = "stale";
    },
    ({ review }) => {
      review.regions[0].bbox.w = 450;
    },
    ({ review }) => {
      review.regions.push(review.regions[0]);
    },
    ({ review }) => {
      review.resolvedRegions.push(review.resolvedRegions[0]);
    },
    ({ review }) => {
      review.resolvedRegions.push({
        ...review.resolvedRegions[0],
        blockId: "other",
      });
    },
  ] satisfies ((data: ReturnType<typeof reviewed>) => void)[]) {
    const scenario = reviewed();
    edit(scenario);
    const layer = single();
    expect(scenario.position(layer)).toBeUndefined();
    expect(layer.data.equals(single().data)).toBe(true);
  }
});

function crossingSpeech(vertical = false) {
  const orient = ([x, y, w, h]: Box): Box =>
    vertical ? [y, x, h, w] : [x, y, w, h];
  const [x, y, w, h] = orient([0, 0, 288, 180]);
  const block = sound({
    bbox: { x, y, w, h },
    textColor: "#111111",
    outlineColor: "#ffffff",
    renderBbox: undefined,
    translatedText: "하하하",
    sourceText: "ハハハ",
  });
  const other = peer(orient([175, 128, 86, 140]), { sourceText: "なんだ" });
  const { page } = setup(block, other);
  const src = paper(),
    clean = paper();
  for (const p of [src, clean]) {
    rectangle(p, orient([156, 145, 120, 4]));
    rectangle(p, orient([156, 145, 4, 82]));
    rectangle(p, orient([17, 76, 253, 3]));
  }
  for (const x of [37, 110, 187]) {
    for (let j = 0; j < 50; j++) {
      rectangle(src, orient([x + Math.floor(j * 0.34), 83 + j, 10, 1]));
      rectangle(src, orient([x + 45 - Math.floor(j * 0.16), 88 + j, 8, 1]));
    }
  }
  rectangle(src, orient([186, 182, 21, 33]));
  const work: LetteringWork = {
    page,
    block,
    item: {
      blockId: block.id,
      sourceText: block.sourceText,
      translatedText: block.translatedText,
    },
    dimensions: { width: 288, height: 288, target: { width: w, height: h } },
    reviewed: true,
  };
  return { work, other, orient, src, clean };
}

it.each([
  [true, true],
  [false, true],
  [true, false],
  [false, false],
] as const)(
  "fits whole syllables beside a separate speech balloon, vertical=%s, already erased=%s",
  (vertical, erased) => {
    const { work, orient, src, clean } = crossingSpeech(vertical);
    if (!erased) rectangle(clean, orient([186, 182, 21, 33]));
    const original = Buffer.from(src.data),
      before = Buffer.from(clean.data);
    const text = work.block.translatedText;
    const guard = speechEdge(work, src, clean, text);
    assert(guard);
    const [dx, dy] = orient([189, 194, 1, 1]);
    expect(guard.background.data[4 * (dx + 288 * dy)]).toBe(17);
    const style = planSoundComposition(work, src, text, false, src, clean);
    assert(style?.hand);
    expect(style.cells).toHaveLength(3);
    const tail = style.cells[2];
    expect(vertical ? tail.x + tail.w : tail.y + tail.h).toBeLessThan(145);
    expect(src.data.equals(original)).toBe(true);
    expect(clean.data.equals(before)).toBe(true);
    const cells = [
      [30, 44, 59, 108],
      [108, 41, 64, 93],
      [192, 76, 88, 108],
    ].map((values) => {
      const [x, y, w, h] = orient(values as Box);
      return { x, y, w, h };
    });
    const alternate = cells.map((c) => ({ ...c }));
    guard.place({ ...style, cells, alternate });
    expect(cells).toEqual(alternate);
    const last = cells[2];
    expect(vertical ? last.x + last.w : last.y + last.h).toBeLessThan(146);
    expect(vertical ? last.w : last.h).toBeGreaterThan(77);
    const tight = cells.map((c) => ({ ...c, w: 270, h: 270 }));
    const saved = structuredClone(tight);
    guard.place({ ...style, cells: tight, alternate: undefined });
    expect(tight).toEqual(saved);
  },
);

it("ignores an unverified, shared or duplicate speech area", () => {
  const { work, src, clean, other } = crossingSpeech();
  const detect = () => speechEdge(work, src, clean, "톡");
  expect(speechEdge(work, src, undefined, "톡")).toBeUndefined();
  expect(speechEdge(work, src, clean, "톡!")).toBeUndefined();
  expect(
    speechEdge(work, src, new PNG({ width: 288, height: 50 }), "톡"),
  ).toBeUndefined();
  expect(
    speechEdge(work, src, new PNG({ width: 51, height: 288 }), "톡"),
  ).toBeUndefined();
  expect(speechEdge(work, src, src, "톡")).toBeUndefined();
  expect(speechEdge(work, src, paper(), "톡")).toBeUndefined();
  other.bbox = { x: 50, y: 10, w: 60, h: 60 };
  expect(detect()).toBeUndefined();
  other.bbox = { ...work.block.bbox };
  expect(detect()).toBeUndefined();
  other.bbox = { x: 120, y: 320, w: 60, h: 60 };
  expect(detect()).toBeUndefined();
  other.sourceText = "";
  expect(detect()).toBeUndefined();
  other.textRole = "sound";
  expect(detect()).toBeUndefined();
});

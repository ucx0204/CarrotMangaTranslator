import { expect, it } from "vitest";
import { measureWindowMaskedRegionChange } from "../src/main/inpainting/fluxChangeStats";
import { completeIdeogramBrush } from "../src/main/inpainting/ideogramBrushMarks";
import {
  finishIdeogramPen,
  proposeIdeogramPen,
} from "../src/main/inpainting/ideogramPenGaps";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import { selectedInkPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import { expandRect, pointInRect } from "../src/main/inpainting/maskGeometry";

const geometry = { expandRect, pointInRect };

// Two thin pens pass under four outlined brush strokes. Leave three pixels
// of white next to the drawing beyond the usual measured brush ownership.
function fixture(transposed = false) {
  const width = 320,
    height = 320;
  const page = makePage();
  Object.assign(page, { width, height });
  const block = page.blocks[0];
  const rect = transposed
    ? { x: 31, y: 36, w: 248, h: 228 }
    : { x: 36, y: 31, w: 228, h: 248 };
  const { x, y, w, h } = rect;
  const unit = 1000 / width;
  block.textRole = "sound";
  block.sourceText = "ドン";
  block.bbox = { x: x * unit, y: y * unit, w: w * unit, h: h * unit };
  const sound = makeFilledDetection("onomatopoeia", 1, [x, y, x + w, y + h]);
  const logits = new Float32Array(width * height).fill(-10);
  sound.mask = { width, height, logits };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const o = {
    width,
    height,
    bitmap,
    page,
    blockId: block.id,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    mode: "flux-region" as const,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [sound],
    },
  };
  const at = (u: number, v: number) =>
    transposed ? u * width + v : v * width + u;
  const mask = () => ({
    bounds: { x: 0, y: 0, w: width, h: height },
    data: new Uint8Array(width * height),
  });
  const native = mask(),
    core = mask(),
    owner = mask();
  const plan = selectedInkPlan(
    { ...core, measuredBrush: true, measuredSoundOutline: true },
    owner,
  );
  function draw(
    left: number,
    top: number,
    a: number,
    b: number,
    tone: number,
    target: Buffer = bitmap,
  ) {
    for (let u = left; u < left + a; u++)
      for (let v = top; v < top + b; v++) {
        const p = 4 * at(u, v);
        target.fill(tone, p, p + 3);
      }
  }
  const rows = [68, 118, 168, 218];
  function lines(target: Buffer) {
    draw(108, 35, 2, 235, 36, target);
    draw(148, 35, 1, 235, 68, target);
  }
  lines(bitmap);
  for (const row of rows) {
    draw(48, row - 7, 204, 28, 255);
    draw(56, row, 180, 14, 6);
    for (let u = 56; u < 236; u++)
      for (let v = row - 4; v < row + 18; v++) {
        const i = at(u, v);
        owner.data[i] = 1;
        if (v < row || v >= row + 14) continue;
        logits[i] = 10;
        core.data[i] = native.data[i] = 1;
      }
  }
  const apply = () => completeIdeogramBrush(o, block, rect, plan, geometry);
  const find = () => proposeIdeogramPen(o, rect, plan, native, geometry);
  const result = Buffer.alloc(bitmap.length, 255);
  lines(result);
  return {
    o,
    bitmap,
    block,
    rect,
    at,
    draw,
    apply,
    plan,
    find,
    native,
    core,
    owner,
    result,
  };
}

it.each([false, true])(
  "keeps the Ideogram stencil, crop and input intact when extending a measured brush (transpose %s)",
  (transpose) => {
    const { o, bitmap, at } = fixture(transpose);
    const source = Buffer.from(bitmap);
    const before = buildPatternPageMask({
      ...o,
      measureIdeogramOutline: false,
    });
    const after = buildPatternPageMask({
      ...o,
      collectSourceGlyphEvidence: true,
    });
    expect(after.penGaps).toHaveLength(8);
    expect(after.inpaintWindows).toEqual(before.inpaintWindows);
    expect(after.inpaintWindowGroupIds).toEqual(before.inpaintWindowGroupIds);
    expect(Buffer.from(after.pageMask).equals(before.pageMask)).toBe(true);
    expect(after.inpaintWindowMasks[0].bounds).toEqual(
      before.inpaintWindowMasks[0].bounds,
    );
    expect(
      Buffer.from(after.inpaintWindowMasks[0].data).equals(
        before.inpaintWindowMasks[0].data,
      ),
    ).toBe(true);
    const i = at(108, 61),
      x = i % o.width,
      y = Math.floor(i / o.width);
    expect(readWindowMaskPixel(before.inpaintCompositeMasks[0], x, y)).toBe(0);
    for (const mask of [
      after.inpaintCompositeMasks[0],
      after.inpaintWindowConstraints[0],
    ]) {
      expect(mask && readWindowMaskPixel(mask, x, y)).toBe(1);
    }
    const prior = before.validationWindowMasks[0],
      checked = after.validationWindowMasks[0];
    expect(checked.bounds).toEqual(prior.bounds);
    expect(Buffer.from(checked.data).equals(prior.data)).toBe(true);
    expect(
      after.validationBindingsByBlockId.get(o.blockId)?.firstPassCore,
    ).toBe(checked);
    // The page uses changedPixels > 0 as its completion criterion. Alter
    // every added pixel while deliberately leaving all lettering in place.
    const edges = Buffer.from(source);
    for (const gap of after.penGaps ?? [])
      for (const p of gap.extra) edges.fill(0, 4 * p, 4 * p + 3);
    const changed = (mask: typeof checked) =>
      measureWindowMaskedRegionChange(source, edges, o.width, mask)
        .changedPixels;
    expect(changed(after.inpaintCompositeMasks[0])).toBeGreaterThan(0);
    expect(changed(checked)).toBe(0);
    expect(bitmap.equals(source)).toBe(true);
  },
);
it("commits a confirmed narrow pen but retracts only the new pixels for an interrupted prediction", async () => {
  const { o, at, result, draw } = fixture();
  const context = buildPatternPageMask(o);
  const bitmap = Buffer.from(o.bitmap);
  draw(145, 71, 7, 2, 255, result);
  await runPatternInpaintingEngine({
    ...o,
    bitmap,
    maskContext: context,
    inputImagePath: o.page.imagePath,
    toneReference: { source: o.bitmap, page: o.page },
    engine: {
      model: "ideogram-4.6-q8",
      backend: "cpu",
      runtimePath: "",
      runRootDir: "",
      async dispose() {},
      async inpaint(pixels, width, height, mask, _windows, options) {
        const composite = options?.compositeMasks?.[0];
        if (!composite) throw new Error("No measured composite");
        for (let i = 0; i < width * height; i++) {
          if (!readWindowMaskPixel(composite, i % width, Math.floor(i / width)))
            continue;
          pixels.writeUInt32LE(result.readUInt32LE(i * 4), i * 4);
          if (pixels.readUInt32LE(i * 4) !== o.bitmap.readUInt32LE(i * 4))
            mask[i] = 1;
        }
      },
    },
  });
  const good = at(108, 61),
    bad = at(148, 61);
  expect(bitmap[good * 4]).toBe(36);
  expect(context.pageMask[good]).toBe(1);
  expect(bitmap[bad * 4]).toBe(255);
  expect(context.pageMask[bad]).toBe(0);
  expect(bitmap[4 * at(148, 69)]).toBe(68);
  expect(context.pageMask[at(148, 69)]).toBe(1);
});

type Scene = ReturnType<typeof fixture>;
// The edge of a wide keyline runs along a pen for a short distance. The
// detector covers the adjacent brush, leaving both ends of the pen exposed.
function grazing(transpose = false, y = 62) {
  const s = fixture(transpose);
  const { draw, at, owner, core } = s;
  draw(166, y, 16, 1, 41);
  draw(202, y, 16, 1, 41);
  draw(166, y, 52, 1, 41, s.result);
  for (let x = 184; x < 200; x++)
    for (let v = y - 1; v <= y + 1; v++)
      owner.data[at(x, v)] = core.data[at(x, v)] = 1;
  return s;
}

it.each([false, true])(
  "uses the model's continuous pen at both ends of a grazing brush (transpose %s)",
  (transpose) => {
    const s = grazing(transpose);
    const { at, bitmap, result, core, owner } = s;
    const before = core.data.slice();
    const proposed = s.apply();
    expect(proposed?.gaps).toHaveLength(9);
    if (!proposed) return;
    const mask = owner.data.slice();
    for (const g of proposed.gaps) for (const i of g.extra) mask[i] = 1;
    finishIdeogramPen(proposed.gaps, bitmap, result, mask);
    expect(Buffer.from(before).equals(core.data)).toBe(true);
    for (const x of [182, 183, 200, 201]) {
      expect(mask[at(x, 62)]).toBe(1);
      expect(result[at(x, 62) * 4]).toBe(41);
      expect(mask[at(x, 61)]).toBe(0);
      expect(owner.data[at(x, 62)]).toBe(0);
    }
  },
);

it("withdraws both margins together if the model interrupts the parallel pen", () => {
  const { find, bitmap, result, draw, at, owner } = grazing();
  const gaps = find()?.gaps;
  expect(gaps).toHaveLength(9);
  if (!gaps) return;
  draw(193, 62, 1, 1, 255, result);
  const mask = owner.data.slice();
  for (const g of gaps) for (const i of g.extra) mask[i] = 1;
  finishIdeogramPen(gaps, bitmap, result, mask);
  for (const x of [182, 201]) {
    expect(mask[at(x, 62)]).toBe(0);
    expect(result[at(x, 62) * 4]).toBe(255);
  }
  expect(mask[at(108, 61)]).toBe(1);
});

const nearMisses: [string, (s: Scene) => void][] = [
  ["no matching end", (s) => s.draw(202, 62, 16, 1, 255)],
  ["different weights", (s) => s.draw(202, 62, 16, 1, 124)],
  ["only seven visible pixels", (s) => s.draw(209, 62, 9, 1, 255)],
  [
    "an already owned margin",
    (s) => {
      for (const x of [182, 183, 200, 201])
        s.core.data[s.at(x, 62)] = s.owner.data[s.at(x, 62)] = 1;
    },
  ],
  ["an isolated break in the brush", (s) => (s.native.data[s.at(191, 68)] = 0)],
  ["a different source line", (s) => s.draw(189, 64, 1, 1, 0)],
  ["an uncertain core", (s) => (s.core.data[s.at(193, 62)] = 0)],
  [
    "a competing end",
    (s) => {
      s.draw(202, 59, 16, 1, 41);
      s.owner.data[s.at(198, 59)] = 1;
    },
  ],
  [
    "a detected pixel in the addition",
    (s) => (s.native.data[s.at(182, 61)] = 1),
  ],
  ["an open interval", (s) => (s.owner.data[s.at(190, 62)] = 0)],
  ["incomplete brightness", (s) => s.draw(200, 62, 1, 1, 143)],
  ["a coloured context", (s) => (s.bitmap[4 * s.at(28, 25)] = 0)],
];
it.each(nearMisses)("does not extend a grazing pen with %s", (_, change) => {
  const s = grazing();
  change(s);
  expect(s.find()?.gaps).toHaveLength(8);
});
it("preserves the original crossings when a balloon reaches only the grazing pen", () => {
  const s = grazing();
  s.o.typographySegmentation.detections.push(
    makeFilledDetection("bubble", 2, [180, 60, 212, 74]),
  );
  expect(s.apply()?.gaps).toHaveLength(8);
  expect(readWindowMaskPixel(s.plan.compositeMask, 182, 62)).toBe(0);
});
it("accepts a pair with the brush on the opposite side", () => {
  const s = grazing(false, 87);
  expect(s.apply()?.gaps).toHaveLength(9);
});
it("keeps a read-only border outside the selection", () => {
  const s = grazing();
  s.rect.y = 62;
  s.rect.h -= 31;
  expect(s.find()?.gaps).toHaveLength(6);
});
it("stops at the edge of a page without a neighbouring brush", () => {
  const s = grazing(false, 4);
  s.rect.y = 12;
  expect(s.find()?.gaps).toHaveLength(8);
});

const guards: Array<[string, (s: Scene) => void]> = [
  ["an edited source", (s) => (s.o.page.inpaintedImagePath = "edited.png")],
  ["a lone prolonged sound mark", (s) => (s.block.sourceText = "ー")],
  ["repeated parallel kana", (s) => (s.block.sourceText = "ニニ")],
  ["a different source role", (s) => (s.block.textRole = "ordinary")],
  [
    "a nearby balloon",
    (s) =>
      s.o.typographySegmentation.detections.push(
        makeFilledDetection("bubble", 2, [99, 77, 150, 128]),
      ),
  ],
  [
    "a panel gutter",
    (s) =>
      s.o.typographySegmentation.detections.push(
        makeFilledDetection("panel", 3, [0, 0, 320, 127]),
      ),
  ],
  ["a transparent selection", (s) => (s.bitmap[4 * s.at(108, 60) + 3] = 0)],
  ["a coloured source", (s) => (s.bitmap[4 * s.at(148, 60)] = 157)],
  ["a dark screen", (s) => s.draw(37, 32, 226, 243, 83)],
  [
    "pens too thick to distinguish from lettering",
    (s) => s.draw(103, 36, 50, 227, 43),
  ],
  [
    "a different detector owns the mark",
    (s) =>
      s.o.typographySegmentation.detections.push(
        makeFilledDetection("text", 0, [126, 112, 160, 145]),
      ),
  ],
];
it.each(guards)("preserves brush ownership for %s", (_, edit) => {
  const s = fixture();
  edit(s);
  expect(s.apply()).toBeUndefined();
  expect(s.plan.compositeMask).toBe(s.owner);
  expect(s.plan.constraint).toBe(s.owner);
});
it("does not infer an outline from a stencil alone", () => {
  const { o, rect, core, native } = fixture();
  expect(
    proposeIdeogramPen(
      o,
      rect,
      { modelMask: core, compositeMask: core },
      native,
      geometry,
    ),
  ).toBeUndefined();
  expect(
    proposeIdeogramPen(
      o,
      { ...rect, w: 3000 },
      { modelMask: core, compositeMask: core },
      native,
      geometry,
    ),
  ).toBeUndefined();
});
it("accepts a containing panel and rejects the same crossing where a real gutter begins", () => {
  const s = fixture();
  const panel = makeFilledDetection("panel", 3, [0, 0, 320, 320]);
  s.o.typographySegmentation.detections.push(panel);
  expect(s.find()?.gaps).toHaveLength(8);
  panel.box[3] = 81;
  expect(s.find()).toBeUndefined();
  panel.box = [0, 0, 320, 20];
  expect(s.find()?.gaps).toHaveLength(8);
});
it("leaves an intentionally open white interval, an absent pen end, and unowned ink alone", () => {
  const { at, draw, find, core, native } = fixture();
  draw(108, 68, 2, 14, 255);
  draw(106, 89, 7, 22, 255);
  core.data[at(148, 124)] = 0;
  native.data[at(148, 171)] = 0;
  const found = find()?.gaps;
  expect(found).toHaveLength(4);
  expect(found?.flatMap((g) => g.extra)).not.toContain(at(108, 61));
});
it("rejects dense parallel screen lines and never includes detected lettering in additions", () => {
  const { at, draw, find } = fixture();
  for (const x of [134, 141])
    for (const y of [45, 89, 139, 189, 239]) {
      draw(x, y, 1, y === 45 ? 16 : 22, 68);
    }
  expect(find()).toBeUndefined();
  const clean = fixture();
  clean.native.data[at(109, 61)] = 1;
  expect(clean.find()).toBeUndefined();
});
it("does not pair a fork or a wobbling hatch with a single straight pen", () => {
  const { draw, find, at } = fixture();
  draw(148, 35, 1, 26, 255);
  draw(144, 35, 1, 26, 68);
  draw(152, 35, 1, 26, 68);
  draw(108, 35, 2, 26, 255);
  for (let y = 35; y <= 60; y++) draw(108 + (y % 2), y, 1, 1, 38);
  const result = find()?.gaps;
  expect(result).toHaveLength(6);
  expect(result?.flatMap((g) => g.extra)).not.toContain(at(148, 61));
});
it("skips incomplete evidence and existing ownership at opposite margins", () => {
  const { draw, find, at, owner, native } = fixture();
  draw(148, 35, 1, 22, 255);
  draw(148, 111, 1, 1, 171);
  owner.data[at(148, 164)] = 0;
  for (let y = 211; y <= 238; y++) owner.data[at(148, y)] = 1;
  for (let y = 68; y < 82; y++) native.data[at(109, y)] = 0;
  const result = find()?.gaps;
  expect(result).toHaveLength(3);
  expect(result?.flatMap((g) => g.extra)).not.toContain(at(148, 111));
});
it("does not extrapolate a dense field of hatching", () => {
  const { draw, find } = fixture();
  for (let x = 56; x < 234; x += 4)
    for (const y of [35, 89, 139, 189, 239]) {
      draw(x, y, 1, y === 35 ? 26 : 22, 64);
    }
  expect(find()).toBeUndefined();
});
it("refuses perpendicular proposals crossing on the same source pixel", () => {
  const { draw, at, find, core, owner, native } = fixture();
  for (let y = 64; y < 86; y++)
    for (let x = 119; x < 177; x++) {
      const i = at(x, y);
      if (x >= 141 && x < 155) continue;
      core.data[i] = native.data[i] = 0;
      owner.data[i] = Number(x >= 137 && x < 159);
      draw(x, y, 1, 1, 255);
    }
  draw(121, 74, 13, 1, 68);
  draw(162, 74, 13, 1, 68);
  expect(find()).toBeUndefined();
});
const rejected: Array<[string, (s: Scene) => void]> = [
  ["a gap", (s) => s.draw(145, 72, 7, 1, 255, s.result)],
  ["a broad dark bar", (s) => s.draw(145, 72, 7, 3, 0, s.result)],
  ["a locally coloured pen", (s) => (s.result[4 * s.at(148, 72)] = 8)],
  ["transparent pixels", (s) => (s.result[4 * s.at(148, 72) + 3] = 200)],
  ["a very faint ghost", (s) => s.draw(148, 61, 1, 28, 192, s.result)],
  ["multiple lines", (s) => s.draw(147, 61, 3, 28, 5, s.result)],
];
it.each(rejected)(
  "withdraws the added margin if the model predicts %s",
  (_, edit) => {
    const s = fixture(),
      { at, bitmap, result } = s;
    const gaps = s.find()?.gaps;
    if (!gaps) throw new Error("Expected paired pens");
    const pageMask = s.owner.data.slice();
    for (const g of gaps) for (const p of g.extra) pageMask[p] = 1;
    edit(s);
    const inside = result.readUInt32LE(4 * at(148, 72));
    finishIdeogramPen(gaps, bitmap, result, pageMask);
    expect(result.readUInt32LE(4 * at(148, 72))).toBe(inside);
    expect(result.readUInt32LE(4 * at(148, 61))).toBe(
      bitmap.readUInt32LE(4 * at(148, 61)),
    );
    expect(pageMask[at(148, 61)]).toBe(0);
    expect(pageMask[at(108, 61)]).toBe(1);
  },
);

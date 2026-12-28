import { expect, it } from "vitest";
import { makePage } from "./koharuTypographyMask.fixture";
import { fixture as titleScan } from "./ideogramTitleRow.fixture";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import { prepareDiamondCaptions } from "../src/main/inpainting/ideogramDiamondCaptions";
import { pixelsToBbox } from "../src/shared/geometry";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";

function keepDiamondCaptions(
  source: Buffer,
  result: Buffer,
  o: Omit<Parameters<typeof prepareDiamondCaptions>[0], "bitmap">,
) {
  const bitmap = Buffer.from(source);
  const prepared = prepareDiamondCaptions({ ...o, bitmap });
  bitmap.set(result);
  prepared?.finish();
  result.set(bitmap);
}
const gold = [10, 202, 241, 255],
  red = [52, 17, 119, 255],
  green = [64, 165, 49, 255],
  blue = [237, 180, 86, 255],
  paper = [253, 253, 253, 255],
  black = [20, 20, 20, 255];
const width = 400,
  height = 500,
  n = width * height;
const at = (x: number, y: number) => y * width + x;
function fixture(extra = 0, span = 230) {
  const page = makePage();
  page.width = width;
  page.height = height;
  page.analysisStatus = "completed";
  const b = page.blocks[0];
  const box = { x: 80, y: 80, w: span, h: 305 + extra };
  const bounds = pixelsToBbox(box, width, height);
  b.sourceText = "逆転";
  b.textRole = "sound";
  b.rotationDeg = 0;
  b.bbox = bounds;
  b.renderBbox = { ...bounds };
  b.renderBboxSpace = "normalized_1000";
  const review: NonNullable<typeof page.soundEffectReview> = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "region",
        bbox: { ...bounds },
        detectorConfidence: 1,
        createdAt: page.createdAt,
      },
    ],
    resolvedRegions: [
      { regionId: "region", blockId: b.id, resolvedAt: page.updatedAt },
    ],
  };
  page.soundEffectReview = review;
  const source = Buffer.alloc(n * 4, Buffer.from(paper));
  const put = (x: number, y: number, rgb: number[]) =>
    source.set(rgb, 4 * at(x, y));
  const stamp = (cx: number, cy: number, r: number, mark = true) => {
    for (let y = -r; y <= r; y++)
      for (let x = -r; x <= r; x++) {
        if (Math.abs(x) + Math.abs(y) > r) continue;
        const ink =
          mark && Math.abs(x) <= 3 && Math.abs(y) <= Math.floor(0.64 * r);
        if (y + cy >= 0) put(x + cx, y + cy, ink ? red : gold);
      }
  };
  for (let y = 115; y < 353; y++) {
    for (let x = 115; x < 182; x++) put(x, y, green);
    for (let x = 197; x < 205; x++) put(x, y, blue);
  }
  for (let x = 25; x < 204; x++)
    for (let y = 391; y < 394; y++) put(x, y, black);
  stamp(230, 70, 24);
  stamp(230, 390, 24);
  // A mixed edge pixel on a printed stroke is neither pure red nor gold.
  put(230, 81, [24, 124, 184, 255]);
  const result = Buffer.from(source);
  const ctx = createEmptyPatternMaskContext(width, height);
  const owner = { bounds: box, data: new Uint8Array(box.w * box.h).fill(1) };
  ctx.inpaintWindows = [box];
  ctx.inpaintWindowMasks = [owner];
  ctx.validationBlockIds = [b.id];
  ctx.validationWindowMasks = [owner];
  ctx.inpaintCompositeMasks = [owner];
  ctx.inpaintWindowConstraints = [owner];
  ctx.inpaintWindowGroupIds = [[]];
  ctx.inpaintCompositeFeatherPx = [0];
  ctx.inpaintSpeechBubbleWindows = [false];
  for (let y = box.y; y < box.y + box.h; y++)
    for (let x = box.x; x < box.x + box.w; x++) {
      const i = at(x, y);
      ctx.pageMask[i] = 1;
      result.set([194, 194, 194, 255], 4 * i);
    }
  const options = {
    width,
    height,
    inputImagePath: page.imagePath,
    blockId: b.id,
    toneReference: { source, page },
    maskContext: ctx,
  };
  const apply = () => keepDiamondCaptions(source, result, options);
  return {
    source,
    result,
    box,
    page,
    b,
    ctx,
    review,
    options,
    owner,
    put,
    stamp,
    apply,
  };
}
type Example = ReturnType<typeof fixture>;
const pixel = (s: Buffer, x: number, y: number) => s.readUInt32LE(4 * at(x, y));
it.each(["ideogram-4.6-q4", "ideogram-4.6-q8"] as const)(
  "keeps both clipped caption diamonds after a %s edit without changing its request",
  async (model) => {
    const expanded = model.endsWith("q8");
    const a = fixture(expanded ? 10 : 0),
      { source, result, ctx, box, page, options, b } = a;
    if (expanded) b.sourceText += "\nと\nは";
    const original = Buffer.from(source),
      copy = structuredClone(page);
    const bitmap = Buffer.from(source),
      modelMask = ctx.pageMask.slice();
    const engine: InpaintingEngine = {
      model,
      backend: "cpu",
      runRootDir: "",
      runtimePath: "",
      async dispose() {},
      async inpaint(out, _w, _h, m, _windows, request) {
        expect(request?.recordCompositeChanges).toBe(true);
        expect(m.every((v, i) => v === modelMask[i])).toBe(true);
        expect(out.equals(source)).toBe(true);
        out.set(result);
      },
    };
    await runPatternInpaintingEngine({ ...options, bitmap, engine });
    const same = (x: number, y: number) =>
      pixel(bitmap, x, y) === pixel(source, x, y);
    expect(same(230, 81)).toBe(true);
    expect(same(235, 83)).toBe(true);
    expect(same(230, 382)).toBe(true);
    expect(same(224, 380)).toBe(true);
    expect(same(142, 391)).toBe(true);
    expect(same(145, 168)).toBe(false);
    expect(same(199, 242)).toBe(false);
    expect(same(230, 67)).toBe(true);
    expect(source.equals(original)).toBe(true);
    expect(page).toEqual(copy);
    expect(ctx.inpaintWindowMasks[0]).toBe(a.owner);
    expect(ctx.validationWindowMasks[0]).toBe(a.owner);
    expect(a.owner.data.every(Boolean)).toBe(true);
    let mismatch = 0,
      escaped = 0,
      added = 0;
    for (let i = 0; i < n; i++) {
      const x = i % width,
        y = Math.floor(i / width),
        changed = !same(x, y);
      mismatch += Number(changed !== !!ctx.pageMask[i]);
      escaped += Number(
        changed &&
          (x < box.x || y < box.y || x >= box.x + box.w || y >= box.y + box.h),
      );
      added += Number(!modelMask[i] && !!ctx.pageMask[i]);
    }
    expect({ mismatch, escaped, added }).toEqual({
      mismatch: 0,
      escaped: 0,
      added: 0,
    });
  },
);
function wipe(s: Example, top = true) {
  const from = top ? 40 : 355;
  s.source.fill(Buffer.from(paper), 4 * width * from, 4 * width * (from + 69));
}
const blocked: Array<[string, (s: Example) => void]> = [
  ["a custom input", (s) => (s.options.inputImagePath = "other.png")],
  [
    "a second validation target",
    (s) => s.ctx.validationBlockIds.push("second"),
  ],
  ["an ordinary reading", (s) => (s.b.textRole = "ordinary")],
  ["a protected block", (s) => (s.b.inpaintExcluded = true)],
  ["a completed edit", (s) => (s.page.inpaintMaskPath = "mask.png")],
  ["a moved region", (s) => (s.review.manualRegions[0].bbox.x += 4)],
  ["a deleted region", (s) => (s.review.manualRegions = [])],
  ["a rotated label", (s) => (s.b.rotationDeg = 20)],
  [
    "unreviewed neighbors",
    (s) => {
      delete s.page.soundEffectReview;
      s.page.blocks.push({ ...s.b, id: "other" });
    },
  ],
  [
    "a different validation mask",
    (s) => (s.ctx.validationWindowMasks = [structuredClone(s.owner)]),
  ],
  ["a hard cutout", (s) => (s.owner.data[42] = 0)],
  ["a grouped window", (s) => (s.ctx.inpaintWindowGroupIds = [["cover"]])],
  ["a feather", (s) => (s.ctx.inpaintCompositeFeatherPx = [1])],
  [
    "a narrow rectangle",
    (s) => {
      s.box.w = 118;
      s.owner.data = new Uint8Array(118 * s.box.h).fill(1);
    },
  ],
  [
    "a sparse caption",
    (s) => s.source.fill(Buffer.from(paper), 4 * width * 118, 4 * width * 350),
  ],
  ["a single ornament", (s) => wipe(s, false)],
  ["a detached upper caption", (s) => wipe(s)],
  [
    "two different sizes",
    (s) => {
      wipe(s, false);
      s.stamp(230, 390, 18);
    },
  ],
  [
    "a misplaced lower caption",
    (s) => {
      wipe(s, false);
      s.stamp(246, 390, 24);
    },
  ],
  [
    "a tiny upper caption",
    (s) => {
      wipe(s);
      s.stamp(230, 78, 10);
    },
  ],
  ["a translucent caption", (s) => (s.source[at(230, 69) * 4 + 3] = 0)],
  ["a translucent crop", (s) => (s.result[at(133, 163) * 4 + 3] = 0)],
  ["a blank plaque", (s) => s.stamp(230, 70, 24, false)],
  [
    "a broken diagonal",
    (s) => {
      for (let y = 50; y < 66; y++)
        for (let x = 232; x < 253; x++) s.put(x, y, paper);
    },
  ],
  ["a fully unchanged generation", (s) => s.result.set(s.source)],
  ["no write authority", (s) => s.ctx.pageMask.fill(0)],
];
it.each(blocked)("does not restore a caption with %s", (_, change) => {
  const s = fixture();
  change(s);
  const before = Buffer.from(s.result),
    mask = s.ctx.pageMask.slice();
  s.apply();
  expect(s.result.equals(before)).toBe(true);
  expect(s.ctx.pageMask.every((v, i) => v === mask[i])).toBe(true);
});
it("leaves prior mask holes and the original source outside the edit alone", () => {
  const s = fixture(10);
  const i = at(142, 391),
    j = at(230, 81);
  s.ctx.pageMask[i] = s.ctx.pageMask[j] = 0;
  s.put(214, 81, [219, 224, 202, 255]);
  const before = Buffer.from(s.result);
  s.apply();
  expect(pixel(s.result, 230, 83)).toBe(pixel(s.source, 230, 83));
  expect(s.result.readUInt32LE(i * 4)).toBe(before.readUInt32LE(i * 4));
  expect(s.result.readUInt32LE(j * 4)).toBe(before.readUInt32LE(j * 4));
});
it("rejects a diamond truncated at the original page edge", () => {
  const s = fixture();
  s.box.y = 0;
  s.stamp(230, 0, 24);
  const r = pixelsToBbox(s.box, width, height);
  s.b.bbox = r;
  s.b.renderBbox = { ...r };
  s.review.manualRegions[0].bbox = { ...r };
  const before = Buffer.from(s.result);
  s.apply();
  expect(s.result.equals(before)).toBe(true);
});
it("keeps the two letters without claiming an independent line", () => {
  const s = fixture(10);
  wipe(s);
  wipe(s, false);
  s.stamp(157, 70, 24);
  s.stamp(157, 390, 24);
  s.apply();
  expect(pixel(s.result, 157, 82)).toBe(pixel(s.source, 157, 82));
  expect(pixel(s.result, 86, 393)).not.toBe(pixel(s.source, 86, 393));
});
it("observes cancellation before touching the first caption", () => {
  const s = fixture(),
    before = Buffer.from(s.result);
  const signal = AbortSignal.abort(new Error("cancel restoration"));
  expect(() =>
    keepDiamondCaptions(s.source, s.result, { ...s.options, signal }),
  ).toThrow("cancel restoration");
  expect(s.result.equals(before)).toBe(true);
});
it("accepts a rounded tip with two equal widest rows", () => {
  const s = fixture();
  s.put(206, 69, gold);
  s.put(254, 69, gold);
  s.apply();
  expect(pixel(s.result, 230, 82)).toBe(pixel(s.source, 230, 82));
});
it.each(["qwen-image-2.1", "flux-klein", "codex"] as const)(
  "preserves %s handling",
  async (model) => {
    const s = fixture();
    const bitmap = Buffer.from(s.source);
    const engine: InpaintingEngine = {
      model,
      backend: "cpu",
      runtimePath: "",
      runRootDir: "",
      async dispose() {},
      async inpaint(out) {
        out.set(s.result);
      },
    };
    const before = s.ctx.pageMask.slice();
    await runPatternInpaintingEngine({ ...s.options, engine, bitmap });
    expect(bitmap.equals(s.result)).toBe(true);
    expect(s.ctx.pageMask.every((v, i) => v === before[i])).toBe(true);
  },
);
it("matches an approved untranslated neighboring reading without a separate render box", () => {
  const s = fixture();
  s.b.sourceText += "\nと\nは";
  delete s.b.renderBbox;
  delete s.b.renderBboxSpace;
  s.b.fontSizeIntent = "manual";
  s.apply();
  expect(pixel(s.result, 230, 81)).toBe(pixel(s.source, 230, 81));
});
it("respects fractional source movement without a render box", () => {
  const s = fixture();
  delete s.b.renderBbox;
  delete s.b.renderBboxSpace;
  s.b.bbox.x += 0.001;
  const old = Buffer.from(s.result);
  s.apply();
  expect(s.result.equals(old)).toBe(true);
});

it.each([true, false])(
  "uses the original selection with moved lettering, review %s",
  (reviewed) => {
    const s = fixture(10);
    if (!reviewed) delete s.page.soundEffectReview;
    s.b.renderBbox = { ...s.b.bbox, x: 20, h: 100 };
    const page = structuredClone(s.page);
    if (reviewed) s.apply();
    else
      keepDiamondCaptions(s.source, s.result, {
        ...s.options,
        blockId: undefined,
      });
    expect(pixel(s.result, 230, 81)).toBe(pixel(s.source, 230, 81));
    expect(pixel(s.result, 230, 382)).toBe(pixel(s.source, 230, 382));
    expect(s.page).toEqual(page);
  },
);

function overprint(extra = 10) {
  const a = fixture(extra);
  for (let x = 80; x < 200; x++) {
    for (let y = 391; y < 394; y++) {
      const v = y === 392 ? 0 : 110;
      a.put(x, y, [v, v, v, 255]);
    }
    if (x >= 145) for (let y = 389; y < 394; y++) a.put(x, y, blue);
  }
  return a;
}
it("processes only the area before a proven overprinted three-row rule", async () => {
  const { source, result, options, box, ctx } = overprint();
  const bitmap = Buffer.from(source),
    before = structuredClone(ctx);
  const engine: InpaintingEngine = {
    model: "ideogram-4.6-q8",
    backend: "cpu",
    runRootDir: "",
    runtimePath: "",
    async dispose() {},
    async inpaint(out, w, _h, m, windows, request) {
      expect(m[at(173, 390)]).toBe(1);
      expect(m[at(173, 391)]).toBe(1);
      expect(m).toBe(ctx.pageMask);
      expect(windows).toHaveLength(1);
      const core = request?.windowMasks?.[0];
      expect(core?.bounds).toEqual({ ...box, h: 391 - box.y });
      expect(core?.data.length).toBe(box.w * (391 - box.y));
      expect(core).toBe(request?.compositeMasks?.[0]);
      expect(core).toBe(request?.compositeConstraints?.[0]);
      out.set(result.subarray(0, w * 4 * 391));
    },
  };
  await runPatternInpaintingEngine({ ...options, bitmap, engine });
  expect(pixel(bitmap, 173, 391)).toBe(
    Buffer.from([118, 118, 118, 255]).readUInt32LE(),
  );
  expect(pixel(bitmap, 173, 392)).toBe(
    Buffer.from([8, 8, 8, 255]).readUInt32LE(),
  );
  expect(pixel(bitmap, 173, 393)).toBe(
    Buffer.from([118, 118, 118, 255]).readUInt32LE(),
  );
  expect(pixel(bitmap, 230, 381)).toBe(pixel(source, 230, 381));
  expect(pixel(bitmap, 90, 391)).toBe(pixel(source, 90, 391));
  expect(ctx.pageMask[at(173, 392)]).toBe(1);
  expect(ctx.pageMask[at(90, 392)]).toBe(0);
  expect(ctx.validationWindowMasks[0].bounds).toEqual(box);
  expect(ctx.inpaintWindowMasks[0].bounds).toEqual(box);
  expect(ctx.inpaintWindows).toEqual(before.inpaintWindows);
});
const unproven: Array<[string, (s: Example) => void]> = [
  ["colour in the reference", (a) => a.put(95, 391, blue)],
  [
    "a weak centre",
    (a) => {
      for (let x = 80; x < 141; x++) a.put(x, 392, [95, 95, 95, 255]);
    },
  ],
  [
    "a dark lower bank",
    (a) => {
      for (let x = 80; x < 141; x++) a.put(x, 394, black);
    },
  ],
  [
    "no shared cyan shadow",
    (a) => {
      for (let x = 145; x < 200; x++) a.put(x, 389, paper);
    },
  ],
  [
    "a dropped shoulder",
    (a) => {
      for (let x = 80; x < 141; x++) a.put(x, 391, black);
    },
  ],
  [
    "a gap",
    (a) => {
      for (let x = 80; x < 141; x++) a.put(x, 392, paper);
    },
  ],
];
it.each(unproven)("leaves the model request unchanged with %s", (_, change) => {
  const a = overprint();
  change(a);
  const prepared = prepareDiamondCaptions({
    ...a.options,
    bitmap: Buffer.from(a.source),
  });
  expect(prepared?.context).toBe(a.ctx);
  a.apply();
  expect(pixel(a.result, 173, 391)).toBe(pixel(a.source, 173, 391));
});
it("does not move the input when approval ends partway through the line", () => {
  const a = overprint(8);
  expect(
    prepareDiamondCaptions({ ...a.options, bitmap: Buffer.from(a.source) })
      ?.context,
  ).toBe(a.ctx);
});
it("does not infer an untouched source from an edited or aliased buffer", () => {
  const a = overprint();
  expect(
    prepareDiamondCaptions({ ...a.options, bitmap: a.source }),
  ).toBeUndefined();
  expect(
    prepareDiamondCaptions({ ...a.options, bitmap: a.result }),
  ).toBeUndefined();
});

it("rejects a reviewed but unselected sound", () => {
  const s = fixture();
  expect(
    prepareDiamondCaptions({
      ...s.options,
      blockId: undefined,
      bitmap: Buffer.from(s.source),
    }),
  ).toBeUndefined();
});
it.each([
  ["black lettering", black],
  ["blue lettering", [215, 59, 30, 255]],
  ["pure red lettering", [0, 0, 255, 255]],
  ["white lettering", paper],
  ["violet lettering", [185, 33, 151, 255]],
  ["grey lettering", [109, 109, 109, 255]],
] as const)(
  "does not mistake %s for the measured wine-coloured print",
  (_, colour) => {
    const a = overprint();
    for (let y = 50; y < 90; y++)
      for (let x = 222; x < 239; x++)
        if (pixel(a.source, x, y) === Buffer.from(red).readUInt32LE())
          a.put(x, y, [...colour]);
    const model = Buffer.from(a.result);
    a.apply();
    expect(a.result.equals(model)).toBe(true);
  },
);
it.each([
  ["pure yellow", [0, 255, 255, 255]],
  ["pure green", [0, 255, 0, 255]],
  ["grey", [204, 204, 204, 255]],
  ["red", [0, 0, 255, 255]],
] as const)(
  "ignores a %s diamond even when the lettering colour matches",
  (_, colour) => {
    const a = overprint();
    for (let y = 355; y < 422; y++)
      for (let x = 195; x < 267; x++)
        if (pixel(a.source, x, y) === Buffer.from(gold).readUInt32LE())
          a.put(x, y, [...colour]);
    expect(
      prepareDiamondCaptions({ ...a.options, bitmap: Buffer.from(a.source) }),
    ).toBeUndefined();
  },
);
it.each([-1, 1])("rejects a clipped lower corner on side %i", (side) => {
  const a = overprint();
  for (let y = 365; y <= 415; y++)
    for (let j = 8; j <= 26; j++) a.put(230 + side * j, y, paper);
  expect(
    prepareDiamondCaptions({ ...a.options, bitmap: Buffer.from(a.source) }),
  ).toBeUndefined();
});
it("keeps a monochrome version on its existing model path", () => {
  const a = overprint();
  for (let i = 0; i < n; i++)
    a.source[i * 4] = a.source[i * 4 + 2] = a.source[i * 4 + 1];
  expect(
    prepareDiamondCaptions({ ...a.options, bitmap: Buffer.from(a.source) }),
  ).toBeUndefined();
});

it.each([0, 6, 9, 10])(
  "preserves caption ink on a directly drawn idle page with %i extra rows",
  (extra) => {
    const a = fixture(extra);
    delete a.page.soundEffectReview;
    a.page.analysisStatus = "idle";
    a.b.renderBbox = { ...a.b.bbox, x: 22.01, h: 590 };
    const before = structuredClone(a.page);
    keepDiamondCaptions(a.source, a.result, {
      ...a.options,
      blockId: undefined,
    });
    expect(pixel(a.result, 230, 81)).toBe(pixel(a.source, 230, 81));
    expect(pixel(a.result, 230, 382)).toBe(pixel(a.source, 230, 382));
    expect(pixel(a.result, 140, 170)).not.toBe(pixel(a.source, 140, 170));
    expect(a.page).toEqual(before);
  },
);
const stale: Array<[string, (s: Example) => void]> = [
  ["an existing review", (a) => (a.page.soundEffectReview = a.review)],
  [
    "a workflow receipt",
    (a) =>
      (a.page.pageWorkflow = {
        runId: "id",
        planKey: "plan",
        steps: {},
        findings: [],
      }),
  ],
  ["an earlier error", (a) => (a.page.lastError = "failure")],
  ["a running analysis", (a) => (a.page.analysisStatus = "running")],
  ["an interrupted analysis", (a) => (a.page.analysisStatus = "failed")],
  ["an altered mask", (a) => (a.page.maskProvenance = "retouch-updated")],
  ["a cleaned image", (a) => (a.page.inpaintedImagePath = "older.png")],
  ["a second target", (a) => a.page.blocks.push({ ...a.b, id: "other" })],
  ["a rotation", (a) => (a.b.rotationDeg = 0.001)],
  ["an excluded block", (a) => (a.b.inpaintExcluded = true)],
  ["an owner hole", (a) => (a.owner.data[0] = 0)],
];
it.each(stale)("leaves direct captions unchanged with %s", (_, change) => {
  const a = fixture();
  delete a.page.soundEffectReview;
  a.page.analysisStatus = "idle";
  change(a);
  expect(
    prepareDiamondCaptions({ ...a.options, bitmap: Buffer.from(a.source) }),
  ).toBeUndefined();
});
it("accepts an exact reviewed drag when the width ceiling would take another pixel", () => {
  const a = fixture(6, 224);
  delete a.b.renderBbox;
  delete a.b.renderBboxSpace;
  const accepts = () =>
    !!prepareDiamondCaptions({ ...a.options, bitmap: Buffer.from(a.source) });
  expect(accepts()).toBe(true);
  const initial = { ...a.b.bbox };
  a.b.renderBbox = { ...initial };
  expect(accepts()).toBe(false);
  delete a.b.renderBbox;
  for (const side of ["x", "y", "w", "h"] as const) {
    const step = side === "x" || side === "w" ? 1 / width : 1 / height;
    for (const delta of [-step, step]) {
      a.b.bbox = { ...initial, [side]: initial[side] + delta };
      expect(accepts()).toBe(false);
      a.review.manualRegions[0].bbox = { ...a.b.bbox };
      // A new, slightly narrower approval already rounds up to 224 pixels.
      // All other edits still round to 225 and must fail the corner check.
      expect(accepts()).toBe(side === "w" && delta < 0);
      a.review.manualRegions[0].bbox = { ...initial };
    }
  }
  a.b.bbox = { ...initial };
  delete a.page.soundEffectReview;
  expect(accepts()).toBe(false);
});

function scannedCaption() {
  const sample = fixture(),
    scan = titleScan();
  const { page, b } = sample;
  page.analysisStatus = "idle";
  delete b.renderBbox;
  delete b.renderBboxSpace;
  Object.assign(scan.page, { width, height });
  scan.parent.bbox = pixelsToBbox({ x: 2, y: 12, w: 60, h: 26 }, width, height);
  scan.side.bbox = pixelsToBbox({ x: 8, y: 116, w: 42, h: 50 }, width, height);
  scan.seal();
  page.blocks.push(scan.parent, scan.side);
  page.pageWorkflow = scan.page.pageWorkflow;
  const options = {
    ...sample.options,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [],
    },
    bitmap: Buffer.from(sample.source),
  };
  return { ...sample, options };
}
it("protects only the two independent caption ornaments after a reviewed OCR scan", () => {
  const a = scannedCaption(),
    before = structuredClone(a.page);
  const plan = prepareDiamondCaptions(a.options);
  expect(plan?.context).toBe(a.ctx);
  a.options.bitmap.set(a.result);
  plan?.finish();
  const out = a.options.bitmap;
  expect(pixel(out, 230, 81)).toBe(pixel(a.source, 230, 81));
  expect(pixel(out, 230, 382)).toBe(pixel(a.source, 230, 382));
  expect(a.ctx.pageMask[at(230, 81)]).toBe(0);
  expect(a.ctx.pageMask[at(230, 382)]).toBe(0);
  expect(pixel(out, 145, 168)).toBe(pixel(a.result, 145, 168));
  expect(pixel(out, 199, 242)).toBe(pixel(a.result, 199, 242));
  expect(pixel(out, 230, 67)).toBe(pixel(a.source, 230, 67));
  expect(a.page).toEqual(before);
});
const invalidScan: Array<
  [string, (s: ReturnType<typeof scannedCaption>) => void]
> = [
  ["a missing composite", (s) => (s.ctx.inpaintCompositeMasks = [])],
  ["a previous image", (s) => (s.page.inpaintedImagePath = "old.png")],
  ["a previous mask", (s) => (s.page.inpaintMaskPath = "old-mask.png")],
  ["a retouched layer", (s) => (s.page.maskProvenance = "retouch-updated")],
  ["a missing receipt", (s) => delete s.page.pageWorkflow],
  ["an altered OCR result", (s) => (s.page.blocks[1].sourceText += "文")],
  ["an overlapping caption", (s) => (s.page.blocks[1].bbox = { ...s.b.bbox })],
  ["a shifted approval", (s) => (s.review.manualRegions[0].bbox.y += 0.01)],
  ["a removed cap", (s) => wipe(s, false)],
];
it.each(invalidScan)("keeps the previous reviewed path for %s", (_, mutate) => {
  const a = scannedCaption();
  mutate(a);
  a.source.copy(a.options.bitmap);
  expect(prepareDiamondCaptions(a.options)).toBeUndefined();
});

import { mkdtemp, readFile, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { nativeImage } from "electron";
import { protectFluxAdjacentInk } from "../src/main/inpainting/fluxAdjacentInk";
import { prepareFluxComposite } from "../src/main/inpainting/fluxCompositeConstraint";
import { runFluxInpaint } from "../src/main/inpainting/fluxEngineRunner";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { resolvePatternFluxCompositePlan } from "../src/main/inpainting/patternFluxCompositePlan";
import { makePage } from "./koharuTypographyMask.fixture";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

const width = 1000,
  height = 1000;
const selection = { x: 180, y: 280, w: 246, h: 106 };
const crop = { x: 115, y: 230, w: 396, h: 221 };
const dark = Buffer.from([26, 26, 26, 255]);
const white = Buffer.alloc(4, 255);
const yellow = Buffer.from([3, 192, 246, 255]);
const green = Buffer.from([12, 198, 40, 255]);
const pageIndex = (x: number, y: number) => 4 * (y * width + x);
const cropIndex = (x: number, y: number) =>
  4 * ((y - crop.y) * crop.w + x - crop.x);

function draw(
  bitmap: Buffer,
  x: number,
  y: number,
  w: number,
  h: number,
  ink: Buffer,
) {
  for (let j = y; j < y + h; j++)
    bitmap.fill(ink, pageIndex(x, j), pageIndex(x + w, j));
}

function scene(paper = false) {
  const bg = paper ? white : dark;
  const bitmap = Buffer.alloc(4 * width * height, bg);
  const generated = Buffer.alloc(4 * crop.w * crop.h, bg);
  // The neighbouring strokes extend 14px into the OCR selection. Leave
  // only two pixels between their ends and the first line of the title.
  for (let x = 195; x < 410; x += 6)
    draw(bitmap, x, 260, 2, 34, paper ? yellow : white);
  draw(bitmap, 199, 296, 200, 68, paper ? green : yellow);
  const edit = {
    bitmap,
    generated,
    width,
    height,
    selection,
    crop,
    write: crop,
    feather: 24,
  };
  const page = makePage();
  page.width = width;
  page.height = height;
  const block = page.blocks[0];
  block.textRole = "sound";
  block.bbox = { ...selection };
  block.renderBbox = { x: 0, y: 0, w: 400, h: 400 };
  block.fontSizePx = 96;
  const context = buildPatternPageMask({
    page,
    bitmap,
    width,
    height,
    mode: "flux-region",
  });
  const options = {
    width,
    height,
    index: 0,
    effectiveMask: context.pageMask,
    coreWindowMasks: context.inpaintWindowMasks,
    compositeMasks: context.inpaintCompositeMasks,
    featherPx: context.inpaintCompositeFeatherPx[0],
    useGeneratedAlpha: true,
  };
  const localMask = new Uint8Array(crop.w * crop.h).fill(255);
  const prepared = {
    localMask,
    validationMask: localMask,
    paddedBounds: crop,
    writeBounds: crop,
    processSize: { width: crop.w, height: crop.h },
  };
  return { page, block, context, options, prepared, edit };
}

describe("FLUX artwork edges", () => {
  it("preserves the next overlapping context crop and both model stencils in the runner", async () => {
    const { context, edit } = scene();
    const second = {
      bounds: { x: 580, y: 300, w: 20, h: 20 },
      data: new Uint8Array(400).fill(1),
    };
    draw(edit.bitmap, 580, 300, 20, 20, green);
    const root = await mkdtemp(join(tmpdir(), "flux-adjacent-"));
    async function run(artwork: boolean) {
      const bitmap = Buffer.from(edit.bitmap),
        mask = Uint8Array.from(context.pageMask);
      const captures: Buffer[] = [];
      for (let y = 300; y < 320; y++)
        mask.fill(1, y * width + 580, y * width + 600);
      await runFluxInpaint({
        bitmap,
        width,
        height,
        mask,
        runRootDir: root,
        windows: [context.inpaintWindows[0], second.bounds],
        cropStrategy: "resize",
        isolateWindowMasks: true,
        runOptions: {
          windowMasks: [
            (artwork
              ? context.inpaintWindowMasks
              : context.inpaintCompositeMasks)[0],
            second,
          ],
          compositeMasks: [context.inpaintCompositeMasks[0], second],
          compositeFeatherPx: [24, 16],
          speechBubbleWindows: [false, false],
          recordCompositeChanges: true,
          contextPx: 256,
          maskPaddingPx: 0,
        },
        getWorker: () => ({
          inpaint: async (request) => {
            const input = await readFile(request.input);
            captures.push(input, await readFile(request.mask));
            const size = nativeImage.createFromBuffer(input).getSize();
            const output = nativeImage.createFromBitmap(
              Buffer.alloc(size.width * size.height * 4, dark),
              size,
            );
            await writeFile(request.output, output.toPNG());
          },
        }),
      });
      return { bitmap, captures, mask };
    }
    try {
      const a = await run(false),
        b = await run(true);
      expect(a.captures).toHaveLength(4);
      expect(b.captures).toHaveLength(4);
      expect(a.captures.every((buf, i) => buf.equals(b.captures[i]))).toBe(
        true,
      );
      expect(a.bitmap.readUInt32LE(pageIndex(207, 293))).toBe(
        dark.readUInt32LE(),
      );
      expect(b.bitmap.readUInt32LE(pageIndex(207, 293))).toBe(
        white.readUInt32LE(),
      );
      expect(b.bitmap.readUInt32LE(pageIndex(593, 318))).toBe(
        dark.readUInt32LE(),
      );
      expect(b.mask[318 * width + 593]).toBe(1);
    } finally {
      await rmdir(root);
    }
  });

  it("keeps a short cyan label along a vertical edge, separate from a neutral title", () => {
    const { edit } = scene();
    edit.bitmap.fill(dark);
    const cyan = Buffer.from([255, 209, 21, 255]);
    for (let y = 290; y < 344; y += 4) draw(edit.bitmap, 421, y, 28, 2, cyan);
    draw(edit.bitmap, 360, 302, 49, 51, Buffer.from([180, 180, 180, 255]));
    protectFluxAdjacentInk(edit);
    expect(edit.generated.readUInt32LE(cropIndex(422, 302))).toBe(
      cyan.readUInt32LE(),
    );
    expect(edit.generated.readUInt32LE(cropIndex(397, 302))).toBe(
      dark.readUInt32LE(),
    );
  });

  it("keeps the exact selection without copying or changing the model or validation mask", () => {
    const { block, context, options } = scene();
    const [mask] = options.coreWindowMasks;
    expect(mask.selectedArtwork).toEqual(selection);
    expect(mask.selectedArtwork).not.toEqual(block.renderBbox);
    expect(mask.data).toBe(options.compositeMasks[0].data);
    expect(context.validationWindowMasks[0].selectedArtwork).toBeUndefined();
    expect(mask.bounds).toEqual({ x: 138, y: 238, w: 330, h: 190 });
    for (let y = 266; y < 400; y++) {
      const i = (y - mask.bounds.y) * mask.bounds.w + 166 - mask.bounds.x;
      expect(mask.data.subarray(i, i + 274).every(Boolean)).toBe(true);
    }
    expect(options.featherPx).toBe(24);
    const cloned = structuredClone(options);
    expect(cloned.coreWindowMasks[0].data).toBe(cloned.compositeMasks[0].data);
    expect(cloned.coreWindowMasks[0].selectedArtwork).toEqual(selection);
  });

  it("leaves sampler context unchanged and keeps the complete nearby stroke on the final pass", () => {
    const { options, prepared, edit } = scene();
    const compose = prepareFluxComposite(options);
    const context = Buffer.from(edit.bitmap),
      source = Buffer.from(edit.bitmap);
    const prediction = Buffer.from(edit.generated);
    compose(context, edit.generated, prepared);
    expect(edit.generated.equals(prediction)).toBe(true);
    const baseline = Buffer.from(source);
    prepareFluxComposite({ ...options, coreWindowMasks: undefined })(
      baseline,
      prediction,
      prepared,
      true,
    );
    expect(context.equals(baseline)).toBe(true);
    expect(context[pageIndex(207, 270)]).toBe(26);
    compose(edit.bitmap, edit.generated, prepared, true);
    for (const y of [270, 280, 293]) {
      expect(edit.bitmap.readUInt32LE(pageIndex(207, y))).toBe(
        white.readUInt32LE(),
      );
    }
    for (const y of [296, 297, 331, 363]) {
      expect(edit.bitmap.readUInt32LE(pageIndex(207, y))).toBe(
        dark.readUInt32LE(),
      );
    }
    const replay = Buffer.from(source);
    compose(replay, Buffer.from(prediction), prepared, true);
    expect(edit.bitmap.equals(replay)).toBe(true);
    compose(edit.bitmap, edit.generated, prepared, true);
    expect(edit.bitmap.equals(replay)).toBe(true);
  });

  it("does not reintroduce an adjacent coloured outline over generated white paper", () => {
    const { edit } = scene(true);
    protectFluxAdjacentInk(edit);
    expect(edit.generated.readUInt32LE(cropIndex(207, 279))).toBe(
      yellow.readUInt32LE(),
    );
    for (const y of [296, 297, 298, 310])
      expect(edit.generated.readUInt32LE(cropIndex(207, y))).toBe(
        white.readUInt32LE(),
      );
  });

  it("keeps the original blend for touching owners, tile context, brush masks and worker crops", () => {
    const { options, prepared, edit } = scene();
    const [owner] = options.coreWindowMasks;
    const before = Buffer.from(edit.generated);
    for (const change of [
      { coreWindowMasks: [owner, owner] },
      {
        coreWindowMasks: [
          owner,
          { ...owner, bounds: { ...owner.bounds, x: 440 } },
        ],
      },
      { useGeneratedAlpha: false },
      { coreWindowMasks: options.compositeMasks },
    ]) {
      prepareFluxComposite({ ...options, ...change })(
        Buffer.from(edit.bitmap),
        edit.generated,
        prepared,
        true,
      );
      expect(edit.generated.equals(before)).toBe(true);
    }
    const compose = prepareFluxComposite(options);
    compose(Buffer.from(edit.bitmap), edit.generated, prepared, false);
    expect(edit.generated.equals(before)).toBe(true);
    const distant = { ...owner, bounds: { ...owner.bounds, x: 635 } };
    prepareFluxComposite({ ...options, coreWindowMasks: [owner, distant] })(
      edit.bitmap,
      edit.generated,
      prepared,
      true,
    );
    expect(edit.generated.equals(before)).toBe(false);
  });

  it("uses current page pixels and respects hard ownership and cropped write bounds", () => {
    const { edit } = scene();
    const constraint = new Uint8Array(width * height).fill(255);
    draw(edit.bitmap, 201, 255, 20, 1, white);
    constraint[pageIndex(207, 255) / 4] = 0;
    draw(edit.bitmap, 213, 255, 1, 1, green);
    protectFluxAdjacentInk({
      ...edit,
      constraint,
      write: { ...crop, x: 205, w: 250 },
    });
    expect(edit.generated.readUInt32LE(cropIndex(201, 255))).toBe(
      dark.readUInt32LE(),
    );
    expect(edit.generated.readUInt32LE(cropIndex(207, 255))).toBe(
      dark.readUInt32LE(),
    );
    expect(edit.generated.readUInt32LE(cropIndex(213, 255))).toBe(
      green.readUInt32LE(),
    );
    expect(edit.generated.readUInt32LE(cropIndex(219, 255))).toBe(
      white.readUInt32LE(),
    );
    const prediction = Buffer.alloc(edit.generated.length, dark);
    protectFluxAdjacentInk({
      ...edit,
      generated: prediction,
      constraint: constraint.fill(0),
    });
    expect(prediction.equals(Buffer.alloc(prediction.length, dark))).toBe(true);
  });

  it("skips ambiguous continuous strokes, simple tone shifts and translucent input or prediction", () => {
    const { edit } = scene();
    const prediction = Buffer.from(edit.generated);
    const check = () => {
      protectFluxAdjacentInk(edit);
      expect(edit.generated.equals(prediction)).toBe(true);
    };
    edit.bitmap[pageIndex(207, 270) + 3] = 254;
    check();
    edit.bitmap[pageIndex(207, 270) + 3] = 255;
    edit.generated[cropIndex(195, 270) + 3] = 0;
    const clear = Buffer.from(edit.generated);
    protectFluxAdjacentInk(edit);
    expect(edit.generated.equals(clear)).toBe(true);
    prediction.copy(edit.generated);
    draw(edit.bitmap, 207, 270, 2, 65, white);
    check();
    edit.bitmap.fill(white);
    check();
  });

  it("keeps narrow, huge, partially cropped and fractional selections on the existing path", () => {
    const { edit } = scene();
    const prediction = Buffer.from(edit.generated);
    for (const change of [
      { feather: 15 },
      { feather: 49 },
      { feather: 20.5 },
      { selection: { ...selection, h: 47 } },
      { selection: { ...selection, w: 118 } },
      { selection: { ...selection, w: 1600 } },
      { selection: { ...selection, w: 960, h: 910 } },
      { selection: { ...selection, y: 200 } },
      { selection: { ...selection, y: 280.5 } },
      { write: { ...crop, w: 0 } },
      { crop: { ...crop, x: -1 } },
    ])
      protectFluxAdjacentInk({ ...edit, ...change });
    expect(edit.generated.equals(prediction)).toBe(true);
    protectFluxAdjacentInk({ ...edit, crop: selection, write: selection });
    expect(edit.generated.equals(prediction)).toBe(true);
  });

  it("keeps manual balloons, dialogue, outlined readings and typography plans out of artwork blending", () => {
    const { page, block, options } = scene();
    const [regionMask] = options.compositeMasks;
    const defaults = {
      page,
      block,
      width,
      height,
      regionMask,
      sourceRect: selection,
      fallbackConstraint: null,
    };
    const layout = {
      version: 1 as const,
      direction: "horizontal" as const,
      origin: "manual" as const,
      confidence: 1,
      insetRatio: 0.1,
      regions: [],
    };
    for (const change of [
      { conditionOnTypography: true },
      { regionOnly: true },
      { block: { ...block, textRole: "ordinary" as const } },
      { block: { ...block, bboxSpace: "pixels" as const } },
      { width: width / 2 },
      { height: height / 2 },
      { block: { ...block, bubbleLayout: layout } },
      { fallbackConstraint: regionMask },
      { outlinedReading: regionMask },
      { selectedBalloonConstraint: regionMask },
    ]) {
      const plan = resolvePatternFluxCompositePlan({ ...defaults, ...change });
      expect(plan.modelMask.selectedArtwork).toBeUndefined();
    }
  });
});

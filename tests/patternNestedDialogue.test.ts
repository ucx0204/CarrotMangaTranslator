import { describe, expect, it } from "vitest";
import type { ComicPageDetection } from "../src/main/bubbleLayout/contracts";
import { prepareFluxComposite } from "../src/main/inpainting/fluxCompositeConstraint";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { coalesceSharedConstrainedWindows } from "../src/main/inpainting/patternSharedWindows";
import { makeBlock, makePage } from "./helpers/workspacePointerFixtures";

const width = 240,
  height = 180;
const at = (x: number, y: number) => y * width + x;

function detected(
  label: ComicPageDetection["label"],
  box: ComicPageDetection["box"],
  on: (x: number, y: number) => boolean,
) {
  const logits = Float32Array.from({ length: width * height }, (_, i) =>
    on(i % width, Math.floor(i / width)) ? 9 : -9,
  );
  return {
    label,
    labelId: label === "text" ? 0 : label === "bubble" ? 2 : 1,
    box,
    score: 0.94,
    mask: { logits, width, height },
  } satisfies ComicPageDetection;
}

function artwork(conditionOnTypography = true) {
  const page = makePage({
    withBubbleLayout: true,
    blockPatch: {
      id: "sound",
      textRole: "sound",
      sourceText: "ザア",
      bbox: { x: 50, y: 50, w: 900, h: 900 },
      bboxSpace: "normalized_1000",
    },
  });
  Object.assign(page, { width, height });
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const bubble = detected(
    "bubble",
    [146, 41, 210, 105],
    (x, y) => Math.abs(x - 178) + Math.abs(y - 73) < 32,
  );
  const words = detected(
    "text",
    [166, 64, 190, 82],
    (x, y) => x >= 166 && x < 190 && y >= 64 && y < 82 && x % 7 < 4,
  );
  const sound = detected(
    "onomatopoeia",
    [16, 12, 224, 168],
    (x, y) =>
      (x >= 28 && x < 60 && y >= 22 && y < 160) ||
      (x >= 130 && x <= 145 && y >= 35 && y < 136),
  );
  const data = new Uint8Array(64 * 64);
  for (let i = 0; i < width * height; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const paper = bubble.mask.logits[i] > 0;
    if (paper) data[(y - 41) * 64 + x - 146] = 1;
    const ink = sound.mask.logits[i] > 0 || words.mask.logits[i] > 0;
    bitmap.fill(ink ? 12 : paper ? 255 : 128, 4 * i, 4 * i + 3);
  }
  const owner = { bounds: { x: 146, y: 41, w: 64, h: 64 }, data };
  return {
    page,
    width,
    height,
    bitmap,
    mode: "flux-region" as const,
    conditionOnTypography,
    measureIdeogramOutline: conditionOnTypography,
    bubbleLayoutConstraintBlockIds: ["sound"],
    sourceEraseConstraintsByBlock: { sound: owner },
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [sound, bubble, words],
    },
  };
}

describe("independent dialogue inside a sound selection", () => {
  it.each([true, false])(
    "reserves the original paper through the final blend, typography %s",
    (typography) => {
      const request = artwork(typography);
      const owner = request.sourceEraseConstraintsByBlock.sound;
      const before = owner.data.slice();
      const originals = request.typographySegmentation.detections.map((d) =>
        d.mask.logits.slice(),
      );
      const result = buildPatternPageMask({
        ...request,
        collectSourceGlyphEvidence: true,
      });
      expect(result.inpaintSpeechBubbleWindows).toEqual([false]);
      const validation = result.validationWindowMasks[0];
      expect(
        result.validationBindingsByBlockId.get("sound")?.firstPassCore,
      ).toBe(validation);
      for (const mask of [
        validation,
        result.inpaintCompositeMasks[0],
        result.inpaintWindowConstraints[0],
      ]) {
        if (!mask) throw new Error("Missing protected composite boundary");
        expect(readWindowMaskPixel(mask, 176, 70)).toBe(0);
        expect(readWindowMaskPixel(mask, 145, 73)).toBe(1);
      }
      expect(readWindowMaskPixel(result.inpaintWindowMasks[0], 176, 70)).toBe(
        typography ? 0 : 1,
      );
      const bitmap = Buffer.from(request.bitmap);
      const full = { x: 0, y: 0, w: width, h: height };
      prepareFluxComposite({
        compositeConstraints: result.inpaintWindowConstraints,
        compositeMasks: result.inpaintCompositeMasks,
        effectiveMask: result.pageMask,
        featherPx: result.inpaintCompositeFeatherPx[0],
        width,
        height,
        index: 0,
      })(bitmap, Buffer.alloc(bitmap.length, 255), {
        paddedBounds: full,
        writeBounds: full,
        localMask: result.pageMask,
        validationMask: result.pageMask,
        processSize: { width, height },
      });
      expect(bitmap[4 * at(145, 73)]).toBe(255);
      const leaked = owner.data.some((v, i) => {
        if (!v) return false;
        const p = at(146 + (i % 64), 41 + Math.floor(i / 64));
        return (
          result.pageMask[p] !== 0 ||
          bitmap.readUInt32LE(4 * p) !== request.bitmap.readUInt32LE(4 * p)
        );
      });
      expect(leaked).toBe(false);
      expect(owner.data).toEqual(before);
      request.typographySegmentation.detections.forEach((d, i) => {
        expect(d.mask.logits.every((v, j) => v === originals[i][j])).toBe(true);
      });
      const repeated = buildPatternPageMask({ ...request, bitmap });
      expect(repeated.pageMask[at(176, 70)]).toBe(0);
    },
  );

  it("keeps explicit dialogue and manual balloon erasures available", () => {
    for (const role of ["ordinary", "sound"] as const) {
      const o = artwork(),
        block = o.page.blocks[0];
      block.textRole = role;
      if (role === "sound" && block.bubbleLayout)
        block.bubbleLayout = { ...block.bubbleLayout, origin: "manual" };
      const result = buildPatternPageMask(o);
      expect(result.inpaintSpeechBubbleWindows).toEqual([true]);
      expect(
        readWindowMaskPixel(result.inpaintCompositeMasks[0], 176, 70),
      ).toBe(1);
    }
  });

  it("leaves a partially selected balloon on the original ownership path", () => {
    const request = artwork();
    request.page.blocks[0].bbox.w = 800;
    const result = buildPatternPageMask(request);
    expect(result.inpaintSpeechBubbleWindows).toEqual([false]);
    expect(readWindowMaskPixel(result.inpaintCompositeMasks[0], 176, 70)).toBe(
      1,
    );
  });

  it("rejects missing composite metadata before grouping windows can reassign owners", () => {
    const result = buildPatternPageMask(artwork());
    const model = result.inpaintWindowMasks[0];
    const composite = result.inpaintCompositeMasks[0];
    result.inpaintCompositeFeatherPx.length = 0;
    expect(() => coalesceSharedConstrainedWindows(result)).toThrow(
      "Inpainting window metadata is incomplete.",
    );
    expect(result.inpaintWindowMasks[0]).toBe(model);
    expect(result.inpaintCompositeMasks[0]).toBe(composite);
    expect(readWindowMaskPixel(composite, 176, 70)).toBe(0);
  });

  it("keeps an explicitly selected second block and leaves a shared erase raster unchanged", () => {
    const o = artwork();
    const raster = o.sourceEraseConstraintsByBlock.sound;
    o.page.blocks.push(
      makeBlock(true, {
        id: "other",
        textRole: "ordinary",
        bbox: { x: 690, y: 340, w: 104, h: 120 },
      }),
    );
    const result = buildPatternPageMask({
      ...o,
      bubbleLayoutConstraintBlockIds: ["sound", "other"],
      sourceEraseConstraintsByBlock: { sound: raster, other: raster },
      blockIds: ["sound", "other"],
    });
    expect(readWindowMaskPixel(result.validationWindowMasks[1], 176, 70)).toBe(
      1,
    );
    expect(readWindowMaskPixel(raster, 176, 70)).toBe(1);
    const deselected = buildPatternPageMask({
      ...o,
      blockIds: ["sound"],
    });
    expect(
      readWindowMaskPixel(deselected.inpaintCompositeMasks[0], 176, 70),
    ).toBe(0);
    const shared = buildPatternPageMask({
      ...artwork(),
      blockId: "sound",
      sharedInpaintGroupIdsByBlock: { sound: ["shared"] },
    });
    expect(readWindowMaskPixel(shared.inpaintCompositeMasks[0], 176, 70)).toBe(
      1,
    );
  });

  it.each([
    "low text",
    "low sound",
    "no bubble",
    "duplicate sound",
    "touching",
    "no paper",
    "cutout",
    "translucent",
    "lost sound",
  ])("leaves an ambiguous selection unchanged for %s", (reason) => {
    const o = artwork();
    const hits = o.typographySegmentation.detections;
    const [sound, bubble, word] = hits;
    if (reason === "low text") word.score = 0.31;
    if (reason === "low sound") sound.score = 0.43;
    if (reason === "no bubble") bubble.score = 0.32;
    if (reason === "duplicate sound") hits.push(sound);
    if (reason === "touching") sound.mask.logits[at(176, 70)] = 9;
    if (reason === "no paper")
      for (let x = 166; x < 191; x++)
        for (let y = 56; y < 64; y++)
          o.bitmap.fill(35, 4 * at(x, y), 4 * at(x, y) + 3);
    if (reason === "cutout")
      o.sourceEraseConstraintsByBlock.sound.data[(70 - 41) * 64 + 176 - 146] =
        0;
    if (reason === "translucent") o.bitmap[4 * at(178, 70) + 3] = 168;
    if (reason === "lost sound") sound.mask.logits.fill(-9);
    const result = buildPatternPageMask(o);
    expect(readWindowMaskPixel(result.inpaintCompositeMasks[0], 176, 70)).toBe(
      1,
    );
  });

  it("aborts before changing the prepass", () => {
    const o = artwork();
    const before = o.sourceEraseConstraintsByBlock.sound.data.slice();
    expect(() =>
      buildPatternPageMask({ ...o, signal: AbortSignal.abort() }),
    ).toThrow(expect.objectContaining({ name: "AbortError" }));
    expect(o.sourceEraseConstraintsByBlock.sound.data).toEqual(before);
  });
});

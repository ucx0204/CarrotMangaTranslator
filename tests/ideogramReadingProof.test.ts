import { finishPatternChanges } from "../src/main/inpainting/patternPageChanges";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { it, expect, vi } from "vitest";
import {
  preserveTexture,
  readingEvidence,
  texturedDialogue,
  printedRetry,
  retrySceneReading,
} from "../src/main/inpainting/ideogramReadingProof";
import { printedCrop } from "./fixtures/printedCrop";
import { splitReading } from "./fixtures/splitReading";
import {
  completeSharedPauses,
  sharedAsidePaper,
} from "../src/main/inpainting/sharedAsidePaper";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { DialoguePrintMargins } from "../src/main/inpainting/dialoguePrintMargins";
import { plane } from "./fixtures/dialoguePaper";
it("catches surviving ink on a white outline but accepts the restored drawing", () => {
  const { check, crop, req } = printedCrop();
  expect([8, 3, 1, 0].map((n) => check(n))).toEqual([
    "copy",
    "cluster",
    "fragment",
    undefined,
  ]);
  const black = Buffer.alloc(crop.original.length, 88);
  expect(
    readingEvidence({ ...req, illustratedTitle: "lettering" }, crop, black),
  ).toBe("lost-paper");
  expect(readingEvidence(req, crop, black)).toBeUndefined();
  expect(printedRetry("lost-paper", false)).toBe("preserve");
  expect(printedRetry("cluster", true)).toBe("guide");
  expect(printedRetry("copy", false)).toBeUndefined();
  expect(printedRetry(undefined, true)).toBeUndefined();
});
it("detects a copied reversed caption, even without isolated black strokes", () => {
  const { req, crop } = printedCrop();
  const { original, width, height } = crop;
  for (let i = 0; i < width * height; i++) {
    const x = i % width;
    original.fill(x % 17 < 5 ? 255 : 18, 4 * i, 4 * i + 3);
  }
  expect(readingEvidence(req, crop, original)).toBe("copy");
  const clean = Buffer.alloc(original.length, 18);
  expect(readingEvidence(req, crop, clean)).toBeUndefined();
  expect(
    readingEvidence({ ...req, illustratedTitle: "lettering" }, crop, original),
  ).toBeUndefined();
  expect(
    readingEvidence({ ...req, verifyDialogue: undefined }, crop, original),
  ).toBeUndefined();
});

it("checks a sparse pair of small strokes crossing a verified balloon edge", () => {
  const { req, crop } = printedCrop();
  const edge = {
    ...req,
    illustratedTitle: "balloon-edge-reading" as const,
    compositeOwnership: undefined,
  };
  const { original, width } = crop;
  original.fill(255);
  for (const y of [16, 43])
    for (let row = y; row < y + 10; row++)
      for (let x = 24; x < 28; x++) {
        const i = 4 * (row * width + x);
        original.fill(32, i, i + 3);
      }
  expect(readingEvidence(edge, crop, original)).toBe("copy");
  expect(
    readingEvidence({ ...edge, verifyDialogue: undefined }, crop, original),
  ).toBeUndefined();
  expect(
    readingEvidence(edge, crop, Buffer.alloc(original.length, 255)),
  ).toBeUndefined();
  original.fill(255, 0, 4 * width * 36);
  expect(readingEvidence(edge, crop, original)).toBeUndefined();
});

it("requires tone on both sides of the edit boundary before skipping a paper fill", () => {
  const { req, crop } = printedCrop();
  const owner = crop.stencil.slice().fill(0);
  const speech = {
    ...req,
    illustratedTitle: undefined,
    speechBubble: true,
    compositeOwnership: owner,
  };
  crop.stencil.fill(0);
  for (let i = 0; i < owner.length; i++) {
    const x = i % crop.width,
      y = Math.floor(i / crop.width);
    owner[i] = Number(x >= 36 && x < 120 && y >= 18 && y < 105);
    crop.stencil[i] = Number(x >= 48 && x < 108 && y >= 30 && y < 90);
  }
  const tone = (inside: number, outside: number) => {
    for (let i = 0; i < owner.length; i++)
      if (!crop.stencil[i])
        crop.original.fill(owner[i] ? inside : outside, 4 * i, 4 * i + 3);
    return texturedDialogue(speech, crop);
  };
  expect(tone(255, 170)).toBe(false);
  expect(tone(170, 255)).toBe(false);
  expect(tone(170, 170)).toBe(true);
  const lettering = {
    ...speech,
    speechBubble: false,
    illustratedTitle: "lettering" as const,
  };
  const face = (level: number) => {
    for (let i = 0; i < owner.length; i++)
      if (crop.stencil[i]) crop.original.fill(level, 4 * i, 4 * i + 3);
    return [preserveTexture(speech, crop), preserveTexture(lettering, crop)];
  };
  // A white knockout on a picture must disappear. Black type on a
  // screened speech balloon needs to retain the surrounding tone.
  expect(face(250)).toEqual([false, true]);
  expect(face(10)).toEqual([true, false]);
  const gap = crop.stencil.indexOf(1);
  owner[gap] = 0;
  expect(preserveTexture(speech, crop)).toBe(false);
  owner[gap] = 1;
  expect(texturedDialogue({ ...speech, verifyDialogue: undefined }, crop)).toBe(
    false,
  );
  expect(texturedDialogue({ ...speech, ideogramPrint: "balloon" }, crop)).toBe(
    false,
  );
  crop.original[4 * owner.indexOf(1)] = 180;
  expect(texturedDialogue(speech, crop)).toBe(false);
});

it("leaves manual, disjoint, colour and sound editing to the existing verifier", () => {
  const { check, crop } = printedCrop();
  expect(check(8, { verifyDialogue: undefined })).toBeUndefined();
  expect(check(8, { illustratedTitle: "sound:ink" })).toBeUndefined();
  expect(check(8, { ideogramPrint: "keyline" })).toBeUndefined();
  expect(check(8, { compositeOwnership: Uint8Array.of(1) })).toBeUndefined();
  const partial = crop.stencil.slice();
  partial[30] = 0;
  expect(check(8, { compositeOwnership: partial })).toBeUndefined();
  crop.original[12] = 41;
  expect(check(8)).toBeUndefined();
});
it("completes a shared vertical run and its neighbour's clipped pause while protecting the balloon contour", () => {
  const { selection, other, lower, context, white, at, page, bitmap } =
    splitReading();
  const old = Buffer.from(bitmap);
  const data = sharedAsidePaper(selection, other, lower);
  expect(data).toBeDefined();
  if (!data) return;
  expect(readWindowMaskPixel(data, 144, 264)).toBe(1);
  expect(readWindowMaskPixel(data, 154, 213)).toBe(1);
  expect(readWindowMaskPixel(data, 156, 213)).toBe(0);
  expect(readWindowMaskPixel(data, 177, 204)).toBe(0);
  expect(white.data[at(177, 204)]).toBe(0);
  context.measuredPaper?.push({ blockId: other.id, patch: data });
  new DialoguePrintMargins(page.blocks, true).apply(selection, context);
  expect([186, 195, 204].map((y) => white.data[at(177, y)])).toEqual([1, 1, 1]);
  expect(bitmap.equals(old)).toBe(true);
});
it("does not use punctuation alone, stale workflow evidence, or manual text as an automatic aside", () => {
  const { selection, other, lower, second, paint, aside, width } =
    splitReading();
  const measure = () => sharedAsidePaper(selection, other, lower);
  expect(measure()).toBeDefined();
  expect(
    sharedAsidePaper(
      { ...selection, workflowDialogueRunId: "stale" },
      other,
      lower,
    ),
  ).toBeUndefined();
  expect(
    sharedAsidePaper(
      { ...selection, measureIdeogramOutline: false },
      other,
      lower,
    ),
  ).toBeUndefined();
  expect(
    sharedAsidePaper({ ...selection, workflowPrintBlockIds: [] }, other, lower),
  ).toBeUndefined();
  expect(
    sharedAsidePaper({ ...selection, blockId: other.id }, other, lower),
  ).toBeUndefined();
  expect(
    sharedAsidePaper(selection, { ...other, sourceText: "…" }, lower),
  ).toBeUndefined();
  second.data.fill(1);
  expect(measure()).toBeUndefined();
  second.data.fill(0);
  expect(measure()).toBeUndefined();
  paint(144, 196, 10, 90, 0);
  aside.fill(10, 196 * width + 144, 196 * width + 154);
  expect(measure()).toBeUndefined();
});
it.each(["blank", "peer", "pitch", "halo", "paper", "partial"] as const)(
  "preserves detached dots with %s conflicts",
  (mode) => {
    const { selection, other, lower, context, white, paint, aside, width, at } =
      splitReading();
    const second = { ...plane(lower, 0), pixels: Uint8Array.of(255, 255, 255) };
    if (mode === "blank") white.data.fill(0);
    if (mode === "peer") aside[width * 204 + 177] = 10;
    if (mode === "pitch") {
      paint(177, 204, 4, 4, 255);
      paint(177, 200, 4, 4, 8);
    }
    if (mode === "halo") paint(175, 204, 1, 1, 0);
    if (mode === "paper") second.pixels.fill(201);
    if (mode !== "partial")
      context.measuredPaper?.push({ blockId: other.id, patch: second });
    completeSharedPauses(selection, context);
    expect(white.data[at(177, 204)]).toBe(0);
  },
);

it("a neighbour cannot make an untouched automatic reading look erased", ({
  onTestFinished,
}) => {
  vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", ".tmp/ideogram-reading-proof.log");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const {
    bitmap,
    paint,
    b,
    other,
    first,
    selection,
    page,
    context,
    width,
    height,
  } = splitReading();
  const source = Buffer.from(bitmap);
  context.validationBlockIds = [b.id, other.id];
  context.validationWindowMasks = [plane(first.bounds), plane(first.bounds)];
  context.blocksErased = 2;
  const input = {
    page,
    width,
    height,
    bitmap,
    source,
    maskContext: context,
    assetPath: page.imagePath,
    options: {
      ...selection,
      inpaintingEngine: {
        model: "ideogram-4.6-q4" as const,
        runtimePath: "",
        runRootDir: "",
        backend: "test",
        dispose: async () => {},
        inpaint: async () => {},
      },
    },
  };
  expect(() =>
    finishPatternChanges({
      ...input,
      maskContext: { ...context, validationBlockIds: [b.id] },
    }),
  ).toThrow("Pattern validation block binding is incomplete");
  paint(171, 85, 14, 13, 255);
  const missed = { erasedBlockIds: [b.id], incompleteBlockIds: [other.id] };
  const both = { erasedBlockIds: [b.id, other.id], incompleteBlockIds: [] };
  expect(finishPatternChanges(input)).toEqual(missed);
  expect(finishPatternChanges({ ...input, assetPath: "previous.png" })).toEqual(
    both,
  );
  expect(
    finishPatternChanges({
      ...input,
      options: { ...input.options, workflowPrintBlockIds: [b.id] },
    }),
  ).toEqual(both);
  expect(
    finishPatternChanges({
      ...input,
      options: { ...input.options, typographySegmentation: undefined },
    }),
  ).toEqual(both);
  // A shared validation area may change substantially from the adjacent
  // edit alone. Its neighbour still needs a change in its own letters.
  paint(110, 40, 105, 110, 215);
  expect(finishPatternChanges(input)).toEqual(missed);
  expect(
    finishPatternChanges({
      ...input,
      options: { ...input.options, sharedInpaintGroupIdsByBlock: undefined },
    }),
  ).toEqual(both);
  paint(144, 213, 10, 10, 255);
  expect(finishPatternChanges(input)).toEqual(both);
});

it("keeps a single owned mask bound together when marking it for verification", () => {
  const { selection, page, other, second } = splitReading();
  const margins = new DialoguePrintMargins(page.blocks, true);
  const plan: FluxPlan = {
    modelMask: second,
    compositeMask: second,
    constraint: second,
    speechBubble: false,
    featherPx: 0,
    usesTypographySegmentation: true,
  };
  margins.remember(selection, other, plan);
  expect(plan.modelMask.verifyDialogue).toBeUndefined();
  plan.isolatedTitleStock = true;
  margins.remember(
    { ...selection, workflowDialogueRunId: "stale" },
    other,
    plan,
  );
  expect(plan.modelMask.verifyDialogue).toBeUndefined();
  margins.remember(selection, other, plan);
  expect(plan.modelMask.verifyDialogue).toBe(true);
  expect(plan.compositeMask).toBe(plan.modelMask);
  expect(plan.constraint).toBe(plan.modelMask);
  expect(plan.modelMask.data).toBe(second.data);
  expect(plan.modelMask).not.toBe(second);
});

it("retries an isolated registered scene only with the correct mask and guide budget", () => {
  const { crop, req, check } = printedCrop();
  const request = {
    ...req,
    illustratedTitle: "isolated-title-stock" as const,
    compositeOwnership: undefined,
  };
  expect(check(8, request)).toBe("copy");
  expect(retrySceneReading(request, crop, true)).toBe("guide");
  expect(retrySceneReading(request, crop, false)).toBeUndefined();
  expect(
    retrySceneReading(
      { ...request, compositeOwnership: req.compositeOwnership },
      crop,
      true,
    ),
  ).toBeUndefined();
  expect(
    retrySceneReading({ ...request, speechBubble: true }, crop, true),
  ).toBeUndefined();
  expect(
    retrySceneReading({ ...request, verifyDialogue: undefined }, crop, true),
  ).toBeUndefined();
  expect(retrySceneReading(req, crop, true)).toBeUndefined();
});

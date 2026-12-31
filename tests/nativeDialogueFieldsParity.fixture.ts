import { expect, it, vi } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { finishCopiedDialogueStrokes } from "../src/main/inpainting/copiedDialogueStrokes";
import { finishBalloonScreen } from "../src/main/inpainting/dialogueScreenRepair";
import * as fading from "../src/main/inpainting/fadingDialogueScreen";
import * as ordinary from "../src/main/inpainting/transparentBalloonScreen";
import {
  appendPatternValidationBinding,
  createEmptyPatternMaskContext,
} from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import type { SoundEdit } from "../src/main/inpainting/ideogramSoundScope";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { compare } from "./nativeRasterCompare.fixture";

function dialogue(word: Parameters<typeof paperScene>[0]) {
  const scene = paperScene(word);
  const { b, page, width, height, bitmap, segmentation } = scene;
  const edit: SoundEdit = {
    page,
    runner: { illustratedTitleOptions },
    working: { width, height, assetPath: page.imagePath, bitmap },
    options: {
      inpaintingEngine: { model: "ideogram-4.6-q4" },
      blockIds: [b.id],
      workflowDialogueRunId: received(page),
      typographySegmentation: segmentation,
    },
  };
  return { ...scene, edit };
}

// A horizontal pen crosses a copied two-stroke character. Its middle
// fragment sits outside the detector and confirms the line continues.
function copied(reason: "kept" | "protected" | "one neighbor") {
  const word = { x: 108, y: 87, w: 42, h: 100 };
  const { edit, b, width, height, paint, detect, bitmap } = dialogue(word);
  const logits = detect("text", word);
  const pageMask = new Uint8Array(width * height).fill(1);
  const at = (x: number, y: number) => y * width + x;
  paint(81, 127, 38, 1, 10);
  paint(140, 127, 40, 1, 10);
  paint(126, 127, 6, 1, 10);
  logits.fill(-10, at(126, 127), at(132, 127));
  paint(123, 130, 4, 10, 10);
  paint(132, 130, 4, 10, 10);
  const result = Buffer.from(bitmap);
  paint(125, 110, 8, 10, 10);
  if (reason !== "one neighbor") paint(125, 150, 8, 10, 10);
  if (reason === "protected") pageMask[at(123, 130)] = 0;
  finishCopiedDialogueStrokes(
    {
      edit,
      result,
      block: b,
      validationBlockIds: [b.id],
      validationWindowMasks: [plane(word)],
    },
    pageMask,
  );
  return {
    result,
    stroke: result[4 * at(124, 136)],
    bridge: result[4 * at(123, 127)],
  };
}

function sample(fade: boolean, defect: "none" | "hard" | "colour") {
  const word = fade
    ? { x: 148, y: 75, w: 120, h: 204 }
    : { x: 180, y: 104, w: 48, h: 116 };
  const { edit, b, width, height, bitmap, layout, detect, paint } =
    dialogue(word);
  const bounds = { x: 115, y: 37, w: 185, h: 281 };
  const owner = plane(bounds),
    hard = plane(bounds),
    core = plane(bounds, 0),
    composite = plane(bounds, 0);
  const groups = fade ? ["lobe"] : [];
  b.bubbleLayout = {
    ...layout,
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
    sourceImageRevision: "original",
    modelId: "balloons",
  };
  b.renderBbox = pixelsToBbox(bounds, width, height);
  b.renderBboxSpace = "normalized_1000";
  edit.options.sourceEraseConstraintsByBlock = { [b.id]: owner };
  edit.options.sharedInpaintGroupIdsByBlock = { [b.id]: groups };
  edit.options.bubbleLayoutConstraintBlockIds = [b.id];
  detect("bubble", bounds);
  const logits = detect("text", word, false),
    x = word.x + 6,
    y = word.y + 10;
  const k = (u: number, v: number) => (v - bounds.y) * bounds.w + u - bounds.x;
  paint(x, y, 20, 20, 15);
  const result = Buffer.from(bitmap);
  for (let j = y - 2; j < y + 22; j++) {
    composite.data.fill(1, k(x - 2, j), k(x + 22, j));
    if (j < y || j >= y + 20) continue;
    core.data.fill(1, k(x, j), k(x + 20, j));
    logits.fill(10, j * width + x, j * width + x + 20);
    result.fill(255, 4 * (j * width + x), 4 * (j * width + x + 20));
  }
  // The first pixel outside the composite changed. It cannot be a donor.
  paint(x - 3, y, 1, 1, 70);
  if (defect === "hard") hard.data[k(x, y)] = 0;
  if (defect === "colour") result[4 * (width * y + x)] = 254;
  const c = createEmptyPatternMaskContext(width, height);
  appendPatternValidationBinding(
    c,
    b.id,
    { bounds, data: composite.data.slice() },
    undefined,
  );
  c.inpaintWindowConstraints.push(hard);
  c.inpaintWindowMasks.push(core);
  c.inpaintCompositeMasks.push(composite);
  c.inpaintWindows.push(bounds);
  c.inpaintSpeechBubbleWindows.push(true);
  c.inpaintCompositeFeatherPx.push(0);
  c.inpaintWindowGroupIds.push(groups);
  // Observe both fit inputs, including the untouched donor bank.
  const faded = vi
    .spyOn(fading, "recoverFadingDots")
    .mockReturnValue(undefined);
  const plain = vi
    .spyOn(ordinary, "recoverBalloonDots")
    .mockReturnValue(undefined);
  try {
    finishBalloonScreen(edit, result, c);
    return {
      faded: faded.mock.calls[0]?.[0],
      plain: plain.mock.calls[0]?.[0],
      changed: { x: x - 3, y },
    };
  } finally {
    faded.mockRestore();
    plain.mockRestore();
  }
}

export function verifyDialogueFields() {
  it("repairs only a copied glyph with two erased neighbors under an unprotected pen", () => {
    for (const reason of ["kept", "protected", "one neighbor"] as const) {
      const { stroke, bridge } = compare(["copiedStrokes"], () =>
        copied(reason),
      );
      expect(stroke).toBe(reason === "kept" ? 255 : 10);
      if (reason === "kept") expect(bridge).toBeLessThan(100);
      else expect(bridge).toBe(255);
    }
  });
  it.each([true, false])(
    "matches every field before the screen fit, fading=%s",
    (fade) => {
      for (const defect of ["none", "hard", "colour"] as const) {
        const { faded, plain, changed } = compare(["screenPlate"], () =>
          sample(fade, defect),
        );
        expect(!!faded).toBe(fade && defect === "none");
        expect(!!plain).toBe(!fade && defect === "none");
        const layer = faded ?? plain;
        if (layer) expect(layer.core.reduce((a, v) => a + v, 0)).toBe(400);
        if (faded) {
          const { frame: r, bank } = faded;
          const i = (changed.y - r.y) * r.w + changed.x - r.x;
          expect(bank[i]).toBe(0);
          expect(bank[i - 1]).toBe(1);
        }
      }
    },
  );
}

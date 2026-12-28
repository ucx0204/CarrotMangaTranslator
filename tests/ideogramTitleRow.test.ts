import { expect, it } from "vitest";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import { nativeInkSampler } from "../src/main/inpainting/ideogramSoundTip";
import {
  fixture,
  action,
  frames,
  at,
  width,
  n,
  box,
  dark,
  type Fixture,
} from "./ideogramTitleRow.fixture";
it.each([0, 1])(
  "keeps separate erase requests independent, beginning with row %i",
  async (start) => {
    const s = fixture(),
      original = Buffer.from(s.bitmap);
    const before = structuredClone(s.page.blocks);
    let prior: Uint8Array | undefined;
    for (const i of [start, 1 - start]) {
      const id = [s.a, s.b][i].id;
      const { c, result, paste } = action(s, id, prior);
      expect(c.titleRow?.bounds).toEqual(frames[i]);
      const own = nativeInkSampler(c.inpaintCompositeMasks[0]);
      const { x, y, w } = frames[i];
      expect(c.validationBlockIds).toEqual([id]);
      expect(c.inpaintWindowMasks[0].ideogramPrint).toBe("glow");
      expect(own(x + 117, y + 14)).toBe(1);
      expect(own(x + w - 1, y + 80)).toBe(0);
      expect(own(200, 281)).toBe(0);
      expect(own(200, frames[1 - i].y + 70)).toBe(0);
      c.pageMask.fill(1);
      result.fill(224);
      await paste();
      expect(c.pageMask[at(x + 117, y + 14)]).toBe(1);
      expect(result[4 * at(x + 60, y + 70)]).toBe(224);
      expect(result[4 * at(x + 60, y + 70) + 3]).toBe(255);
      expect(c.pageMask[at(x + w - 1, y + 80)]).toBe(0);
      expect(result[4 * at(x + w - 1, y + 80)]).toBe(72);
      expect(result[4 * at(200, 281)]).toBe(original[4 * at(200, 281)]);
      expect(result[4 * at(200, frames[1 - i].y + 70)]).toBe(
        s.bitmap[4 * at(200, frames[1 - i].y + 70)],
      );
      expect(s.page.blocks).toEqual(before);
      prior = c.pageMask;
      result.copy(s.bitmap);
      Object.assign(s.page, {
        inpaintMaskPath: "first.png",
        inpaintedImagePath: "proof.png",
        maskProvenance: "actual-mask",
      });
    }
  },
);
it("does not mistake a changed ruby, a single character or a brightened logo for removal", async () => {
  const s = fixture();
  const { c, result, paste } = action(s, s.a.id);
  for (const mode of ["background", "ruby", "partial", "drift"]) {
    c.pageMask.fill(1);
    for (let k = 0; k < n; k++) {
      if (mode === "drift") result[k * 4] ^= 15;
      else if (
        (s.bits[k] < 0 && mode !== "partial") ||
        (mode === "partial" && k % width < 323)
      )
        result[k * 4] ^= 195;
    }
    await paste();
    expect(result.equals(s.bitmap)).toBe(true);
    expect(c.pageMask.some(Boolean)).toBe(false);
  }
});
it("preserves the actual earlier work when the prior mask or asset does not match", async () => {
  const s = fixture();
  Object.assign(s.page, {
    inpaintMaskPath: "m",
    inpaintedImagePath: "p",
    maskProvenance: "actual-mask",
  });
  const mask = new Uint8Array(n);
  const { c, paste, result, edit } = action(s, s.a.id, mask);
  mask[at(233, 140)] = 1;
  for (let j = 0; j < 3; j++) {
    if (j === 1) edit.working.assetPath = "wrong";
    if (j === 2) {
      edit.working.assetPath = "p";
      edit.loadMaskArtifact = async () => new Uint8Array(0);
    }
    result.fill(224);
    c.pageMask.fill(1);
    await paste();
    expect(result.equals(s.bitmap)).toBe(true);
    expect(c.pageMask.some(Boolean)).toBe(false);
  }
});
const cases: [string, (s: Fixture) => unknown][] = [
  ["automatic", (s) => s.review.regions.push({ ...s.review.manualRegions[0] })],
  ["translated", (s) => (s.parent.translatedText = "수정")],
  [
    "duplicate parent text",
    (s) => {
      s.parent.sourceText += "山川";
      s.seal();
    },
  ],
  ["different source", (s) => (s.a.sourceText = "山水")],
  [
    "swapped rows",
    (s) => {
      s.parent.sourceText = "旅日記と山川";
      s.seal();
    },
  ],
  ["a duplicate manual string", (s) => (s.b.sourceText = s.a.sourceText)],
  [
    "unbound region",
    (s) =>
      s.review.manualRegions.push({ ...s.review.manualRegions[1], id: "new" }),
  ],
  [
    "overlapping rows",
    (s) => {
      s.b.bbox.y = 340;
      s.review.manualRegions[1].bbox.y = 340;
    },
  ],
  [
    "nearby balloon",
    (s) =>
      s.seg.detections.push(
        makeFilledDetection("bubble", 1, [80, 96, 138, 190]),
      ),
  ],
  ["matching score reused", (s) => (s.side.confidence = s.parent.confidence)],
  ["another detector", (s) => (s.title.score = 0.92)],
  [
    "text beside the row",
    (s) => {
      s.side.bbox = box(100, 112, 55, 58);
      s.seal();
    },
  ],
  ["another source", (s) => (s.title.label = "onomatopoeia")],
  [
    "partial OCR",
    (s) => {
      s.parent.bbox = box(80, 21, 376, 391);
      s.seal();
    },
  ],
  ["missing native mask", (s) => (s.title.mask = undefined)],
  [
    "explicit cutout",
    (s) =>
      (s.options.sourceEraseConstraintsByBlock = {
        a: { bounds: frames[0], data: new Uint8Array(76800) },
      }),
  ],
  ["manual retouch", (s) => (s.page.maskProvenance = "retouch-updated")],
  ["one tone", (s) => s.fill(353, 96, 158, 124, dark)],
  [
    "a similar background without a second ink",
    (s) => s.fill(353, 96, 158, 124, [94, 29, 208, 255]),
  ],
  ["transparent pixel", (s) => (s.bitmap[4 * at(269, 161) + 3] = 254)],
  ["incomplete scan", (s) => s.bits.fill(-1)],
  ["caption only", (s) => s.bits.fill(-1, at(0, 91), at(0, 229))],
  ["all selected", (s) => (s.options.blockId = undefined)],
  ["mixed selection", (s) => (s.options.blockIds = [s.a.id, s.b.id])],
  ["untranslated", (s) => (s.a.translatedText = "")],
  ["changed direction", (s) => (s.a.sourceDirection = "vertical")],
];
it.each(cases)("keeps the original protection for %s", (_, change) => {
  const s = fixture();
  change(s);
  const { context, reserve, plan, mask } = s.proof();
  expect(context.titleRow).toBeUndefined();
  expect(reserve).toBeUndefined();
  expect(plan.modelMask).toBe(mask);
  expect(plan.compositeMask).toBe(mask);
});

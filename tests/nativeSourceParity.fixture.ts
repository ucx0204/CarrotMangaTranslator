import { printedBalloon } from "./printedBalloon.fixture";
import { hasPrintedText } from "../src/main/inpainting/qwenPrintedColumns";
import { trySeparatePaper } from "../src/main/runtimeSupport/nativeSourcePaper";
import { restoreFlatQwenText } from "../src/main/inpainting/qwenFlatText";
import { restoreEnclosedQwenPaper } from "../src/main/inpainting/qwenBalloonPaper";
import { closedField, burstField } from "./closedPaper.fixture";
import { it, expect } from "vitest";
import { compare } from "./nativeRasterCompare.fixture";
import { plate } from "./sourceContinuation.fixture";
import {
  agreesAcrossMasks,
  verifiesQwenSubstrate,
  restorePredictableQwenBackground,
  unsupportedQwenPrediction,
  sampleMaskedBoundary,
} from "../src/main/inpainting/qwenSourceContinuation";
export function verifySourceStages() {
  it("recovers only the covered pixels using repeated print or a supported gradient", () => {
    for (const crop of [
      plate((x, y) => [20 + x + y, 24 + 2 * y, 208 - x - y]),
      plate((x, y) => [20 + x + y, 24 + 2 * y, 208 - x - y], true),
      plate((x, y) => [(x % 11) * 20, (y % 7) * 20, (x % 11) * (y % 7) * 3]),
    ]) {
      const got = compare(["sourceSamples", "sourceRepair"], () => {
        const boundary = sampleMaskedBoundary(crop);
        return {
          boundary,
          deep: sampleMaskedBoundary(crop, 10),
          result: restorePredictableQwenBackground(crop, boundary),
        };
      });
      expect(got.result?.equals(crop.clean)).toBe(true);
    }
  });
  it("checks changes to known art, exposed edges and invented tones on the same samples", () => {
    const crop = plate((x, y) => {
      const v = (x + 2 * y) % 7 ? 248 : 30;
      return [v, v, v];
    });
    const sampled = sampleMaskedBoundary(crop);
    if (!sampled) throw new Error("missing boundary");
    const { active, collar } = sampled;
    const outcomes = compare(
      ["sourceEvidence", "sourceAgreement", "sourceSubstrate"],
      () =>
        [crop.clean, Buffer.alloc(crop.clean.length, 141), crop.original].map(
          (guess) => [
            verifiesQwenSubstrate(crop, guess, collar),
            agreesAcrossMasks(crop.clean, guess, active),
            unsupportedQwenPrediction(crop, guess),
          ],
        ),
    );
    expect(outcomes[0].slice(0, 2)).toEqual([true, true]);
    expect(outcomes[1]).toEqual([false, false, true]);
  });
  it("rejects nonopaque samples and a mask without a reliable border", () => {
    const crop = plate(() => [47, 61, 89]);
    crop.original[4 * crop.stencil.indexOf(255) + 3] = 126;
    expect(
      compare(["sourceSamples"], () => sampleMaskedBoundary(crop)),
    ).toBeUndefined();
    crop.stencil.fill(0);
    expect(
      compare(["sourceSamples"], () => sampleMaskedBoundary(crop)),
    ).toBeUndefined();
  });

  it("restores clipped ruby without crossing a breached frame or losing an unrelated stroke", () => {
    const { input, mask, w, h, clean, paint } = closedField();
    const run = () =>
      compare(["closedPaper"], () =>
        restoreEnclosedQwenPaper(input, mask, w, h),
      );
    expect(run()?.equals(clean)).toBe(true);
    for (let y = 24; y < 60; y++) paint(12, y, 255);
    expect(run()).toBeUndefined();
  });
  it("accepts a fully selected punctuation mark and checks all tight margins", () => {
    const { input, mask, w, h, clean } = closedField();
    for (let i = 0; i < mask.length; i++)
      mask[i] = Number(input[4 * i] !== clean[4 * i]);
    const result = compare(["closedPaper"], () =>
      restoreEnclosedQwenPaper(input, mask, w, h, true),
    );
    expect(result?.equals(clean)).toBe(true);
  });

  it("checks the unselected ray survives the compression fringe and rejects textured paper", () => {
    const { scan, mask, width, height } = burstField();
    const marked = Buffer.from(scan);
    for (let i = 0; i < mask.length; i++)
      if (!mask[i] && i % 5 < 2) marked.fill(212, 4 * i, 4 * i + 3);
    const [reject, fixed, textured] = compare(
      ["burstPaper", "pastePaper"],
      () => [
        restoreFlatQwenText(scan, mask, width, height),
        restoreFlatQwenText(scan, mask, width, height, true),
        restoreFlatQwenText(marked, mask, width, height, true),
      ],
    );
    expect([reject, textured]).toEqual([undefined, undefined]);
    expect(fixed?.[4 * (52 * width + 39)]).toBe(60);
    expect(fixed?.[4 * (52 * width + 51)]).toBe(255);
  });

  it("uses whole-letter context for dots, tilted print, two columns and detached dakuten", () => {
    const classify = (
      draw: (p: ReturnType<typeof printedBalloon>["print"]) => void,
    ) => {
      const { print, original, stencil, width, height } = printedBalloon();
      draw(print);
      return compare(["printedColumns"], () =>
        hasPrintedText(original, stencil, width, height),
      );
    };
    expect(
      classify((p) => {
        for (const x of [12, 23, 34]) p(x, 50, 4, 4, true, false);
      }),
    ).toBe(true);
    expect(
      classify((p) => {
        for (const x of [12, 23, 42]) p(x, 50, 4, 4, true, false);
      }),
    ).toBe(false);
    expect(
      classify((p) => {
        for (let i = 0; i < 5; i++)
          p(32 + 2 * i, 8 + 16 * i, 9, 10, true, false);
      }),
    ).toBe(true);
    expect(
      classify((p) => {
        for (const x of [26, 56])
          for (const y of [12, 36, 60]) p(x, y, 14, 16, true, false);
      }),
    ).toBe(true);
    expect(
      classify((p) => {
        for (const x of [26, 56])
          for (const y of [12, 36]) p(x, y, 14, 16, true, false);
      }),
    ).toBe(false);
    expect(
      classify((p) => {
        p(20, 26, 16, 22, true, false);
        p(20, 56, 16, 22, true, false);
        p(39, 23, 3, 9, true, false);
        p(43, 23, 3, 9, true, false);
      }),
    ).toBe(true);
    expect(classify((p) => p(5, 6, 90, 26, true, false))).toBe(false);
  });
  it("retains the unrelated dot while extending a partially selected pause", () => {
    const { print, restore, width } = printedBalloon();
    print(36, 13, 18, 12, true, false, true);
    print(36, 60, 18, 18, true, false, true);
    print(69, 31, 14, 13, true, false, true);
    for (const y of [32, 40, 48]) print(43, y, 4, 4, y === 48, false, true);
    print(93, 40, 4, 4, false, false, true);
    const image = compare(["smallReadings"], restore);
    expect(image?.[4 * (40 * width + 43)]).toBe(255);
    expect(image?.[4 * (40 * width + 93)]).toBe(25);
  });
  it("measures paper around separate letters when the local white shortcut cannot apply", () => {
    const { print, restore, width, height, original, stencil } =
      printedBalloon();
    for (const top of [18, 42, 66]) print(45, top, 12, 14, true, false, true);
    for (let y = 12; y < 89; y++)
      stencil.fill(255, width * y + 42, width * y + 60);
    for (let i = 0; i < stencil.length; i++)
      if (original[4 * i] === 255) original.fill(247, 4 * i, 4 * i + 3);
    const image = compare(["separatePaper"], restore);
    expect(image?.[4 * (42 * width + 45)]).toBe(247);
    expect(
      trySeparatePaper(original, stencil.fill(0), width, height),
    ).toBeNull();
  });
}

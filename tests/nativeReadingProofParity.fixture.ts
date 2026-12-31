import {
  retainedAside,
  retainedCaption,
} from "../src/main/inpainting/ideogramCaptionResidue";
import { caption, note } from "./fixtures/captionStrokes";
import { expect, it } from "vitest";
import { sharedAsidePaper } from "../src/main/inpainting/sharedAsidePaper";
import { tryReadingProof } from "../src/main/runtimeSupport/nativeSourcePaper";
import { splitReading } from "./fixtures/splitReading";
import { printedCrop } from "./fixtures/printedCrop";
import { compare, useRuntime } from "./nativeRasterCompare.fixture";
export function verifyReadingProofStages() {
  it.each([false, true])(
    "compares caption fragments on both axes, turned %s",
    (transposed) => {
      for (const conf of [{}, { sparse: true }, { repeated: true }]) {
        const { crop, owner, glyphs, result } = caption({
          ...conf,
          transposed,
        });
        glyphs(crop.original, 42);
        for (const x of [42, 73]) {
          result.fill(255);
          glyphs(result, x, 4, 34);
          const ok = compare(["captionResidue"], () =>
            retainedCaption(crop, owner, result),
          );
          if (!Object.keys(conf).length) expect(ok).toBe(true);
        }
      }
      for (const even of [false, true]) {
        const { crop, owner, copy, cleared } = note(transposed, even);
        const buffer = compare(["captionResidue"], () =>
          retainedAside(crop, owner, Buffer.from(copy))?.(cleared),
        );
        expect(Boolean(buffer)).toBe(!even);
      }
    },
  );
  it("uses the same measured glyph clusters and copy verdicts on both routes", () => {
    const { check, crop } = printedCrop();
    const before = Buffer.from(crop.original);
    expect(
      compare(["readingProof"], () => [8, 3, 1, 0].map((n) => check(n))),
    ).toEqual(["copy", "cluster", "fragment", undefined]);
    expect(before.equals(crop.original)).toBe(true);
    const override = useRuntime({ readingProof: () => 0 });
    try {
      expect(check(8)).toBeUndefined();
      expect(tryReadingProof(crop, new Uint8Array(), before)).toBeUndefined();
      expect(
        tryReadingProof(crop, crop.stencil, Buffer.alloc(2)),
      ).toBeUndefined();
    } finally {
      override.mockRestore();
    }
  });
  it("preserves the same crossing strokes, fringes and nearby balloon contour in the accelerated edit", () => {
    const { selection, other, lower, second } = splitReading();
    const run = () => sharedAsidePaper(selection, other, lower);
    expect(compare(["balloonAside"], run)).toBeDefined();
    second.data.fill(0);
    expect(compare(["balloonAside"], run)).toBeUndefined();
  });
}

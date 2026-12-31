import { expect, it } from "vitest";
import { composeHangul } from "../src/main/pipeline/ideogramLetteringHangul";
import { writePen } from "../src/main/pipeline/ideogramLetteringPen";
import {
  penWorkspace,
  writeChecked,
} from "../src/main/pipeline/ideogramLetteringPenCheck";
import { compare } from "./nativeRasterCompare.fixture";

const ink = {
  tilt: -0.42,
  lean: -0.27,
  thickness: 12,
  taper: 0.81,
  bend: 0.72,
  rough: 0,
  dry: 0.68,
  round: 0.12,
  sharp: 0.91,
};

export function verifyInkPen() {
  it("matches edge cuts, dry ridges and dotted punctuation on an existing mask", () => {
    const brush = {
      ...ink,
      rough: 0.49,
      flare: 0.74,
      flatTail: 0.43,
      lift: true,
    };
    const glyphs = composeHangul("휘익!", 13.5);
    const { mask } = compare(["penPaths"], () => {
      const w = 237,
        h = 165,
        mask = new Uint8Array(w * h);
      mask.fill(97, 77 * w, 98 * w);
      for (const [i, glyph] of glyphs.entries())
        writePen(
          { w, h, mask },
          { x: 38.5 + i * 97, y: 79, w: 89, h: 125 },
          glyph,
          brush,
          i - 2.3,
        );
      return { mask };
    });
    expect(mask.includes(255)).toBe(true);
  });
  it("retries failed counters and stops at the same partial write on collision", () => {
    const [glyph] = composeHangul("꽃", 13);
    const { first, collision, noCounters } = compare(
      ["penPaths", "penProof"],
      () => {
        const mask = new Uint8Array(136 * 136);
        const dst = { w: 136, h: 136, mask };
        const box = { x: 68, y: 68, w: 124, h: 124 };
        const scratch = penWorkspace(mask.length);
        const put = () => writeChecked(dst, box, glyph, ink, 2, scratch);
        const first = put();
        const collision = put();
        const noCounters = writeChecked(
          dst,
          box,
          { ...glyph, holes: 40 },
          ink,
          2,
          scratch,
        );
        return { first, collision, noCounters, mask, local: scratch.local };
      },
    );
    expect([first, collision, noCounters]).toEqual([true, false, false]);
  });
  it("keeps lifted retries and open counters on a stacked consonant", () => {
    const [glyph] = composeHangul("찤", 14.8);
    const reference = {
      ...ink,
      tilt: -0.48,
      lean: -0.35,
      thickness: 14,
      taper: 0.69,
      bend: 0.91,
      dry: 0.5,
      round: 0.24,
      sharp: 1,
    };
    const narrow = { ...reference, tilt: -0.258, lean: -0.072, taper: 0.2 };
    const outcome = compare(["penPaths", "penProof"], () => {
      const w = 170,
        h = 124,
        mask = new Uint8Array(w * h);
      const ok = writeChecked(
        { w, h, mask },
        { x: w / 2, y: h / 2, w: 154, h: 108 },
        glyph,
        narrow,
        2,
        penWorkspace(mask.length),
        reference,
      );
      return { ok, mask };
    });
    expect(outcome.ok).toBe(true);
  });
}

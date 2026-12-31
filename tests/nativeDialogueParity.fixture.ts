import { expect, it } from "vitest";
import * as binding from "../src/main/runtimeSupport/nativeRasterBinding";
import { canSkipPenCheck } from "../src/main/runtimeSupport/nativeContour";

// Same measured sleeve with and without two crossing floor lines as the
// Python inspector's positive control. The selection covers the lettering,
// not the interrupted pen ends that must remain eligible for registration.
function dialogueScene(witnesses: boolean) {
  const width = 206,
    height = 230;
  const original = Buffer.alloc(width * height * 4, 255);
  const mask = new Uint8Array(width * height);
  const prior = Buffer.from(original);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let shade = Math.max(
        12,
        255 * (Math.abs(x - (85 + 0.13 * (y - 65))) - 0.7),
      );
      if (witnesses && x > 50 && x < 166)
        for (const row of [105, 144]) {
          const floor = 255 * (Math.abs(y - (row - 0.14 * (x - 109))) - 0.5);
          shade = Math.min(shade, Math.max(17, floor));
        }
      const i = y * width + x;
      if (y >= 65 && y < 165 && x >= 70 && x <= 110) shade = 255;
      original.fill(Math.min(255, shade), 4 * i, 4 * i + 3);
      prior.fill(Math.min(255, shade), 4 * i, 4 * i + 3);
    }
  for (let t = 73; t < 159; t += 16)
    for (let y = t; y < t + 6; y++)
      for (let x = 78; x < 102; x++) {
        if (x >= 82 && x <= 95 && y !== t + 2 && y !== t + 5) continue;
        const p = y * width + x;
        original.fill(15, 4 * p, 4 * p + 3);
        for (const offset of [0, 1, -1, width, -width]) mask[p + offset] = 255;
      }
  return { width, mask, original, prior };
}
export function verifyDialogueStages() {
  it("does not skip a possible cut when independent ends, letter samples and paper all agree", () => {
    const stage = binding.acquireRaster()?.dialogueBridge;
    for (const witnesses of [false, true]) {
      const { width, mask, original, prior } = dialogueScene(witnesses);
      const before = Buffer.from(original);
      expect(stage?.(width, original, mask, prior)).toBe(Number(witnesses));
      expect(canSkipPenCheck(width, original, mask, prior)).toBe(!witnesses);
      expect(before.equals(original)).toBe(true);
      if (witnesses) {
        prior.fill(Buffer.from([13, 13, 13, 255]));
        expect(canSkipPenCheck(width, original, mask, prior)).toBe(true);
      }
    }
  });
  it("keeps incomplete or transparent evidence on the file-based inspection path", () => {
    const { width, mask, original, prior } = dialogueScene(false);
    original[(width * 100 + 82) * 4 + 3] = 254;
    expect(canSkipPenCheck(width, original, mask, prior)).toBe(false);
    expect(canSkipPenCheck(width, original, mask.subarray(2), prior)).toBe(
      false,
    );
    expect(canSkipPenCheck(width, original, mask, prior.subarray(1))).toBe(
      false,
    );
  });
}

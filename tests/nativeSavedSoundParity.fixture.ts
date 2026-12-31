import { PNG } from "pngjs";
import {
  erasedScreenPrint,
  isolatedScreenedSound,
} from "../src/main/inpainting/screenedSoundCells";
import { verifyEditorErasureProofs } from "./ideogramBlockProof.fixture";
import { expect, it } from "vitest";
import { compare } from "./nativeRasterCompare.fixture";
import { title, paintedPaper, placard, scene } from "./savedSound.fixture";
import { erasedSoundStrokes } from "../src/main/inpainting/erasedSoundStrokes";
import { erasedPrintedField } from "../src/main/inpainting/erasedPrintedField";
import {
  tryCounterShape,
  trySoundPrint,
  clearedBackground,
  manualEvidence,
  savedEvidence,
} from "../src/main/runtimeSupport/nativeSoundPaper";

export function verifySavedSoundStages() {
  verifyEditorErasureProofs();
  it("leaves small counters and hollow patterned lettering to their dedicated paths", () => {
    expect(
      tryCounterShape(
        Buffer.alloc(8),
        Uint32Array.of(1),
        1,
        2,
        new Uint8Array(2),
      ),
    ).toBeUndefined();
    const layer = new PNG({ width: 32, height: 32 });
    expect(
      trySoundPrint(layer, {
        rim: 2,
        tone: 15,
        pen: 6,
        hollow: true,
        pattern: {},
      }),
    ).toBe(false);
  });
  it("checks each screened face and measures true separation from neighbouring strokes", () => {
    const { options, box, saved, restore } = scene();
    const mark = new Uint8Array(box.w * box.h);
    const peer = () =>
      compare(["isolateScreenPrint"], () =>
        isolatedScreenedSound(options, box, mark),
      );
    const valid = () =>
      compare(["savedScreen"], () => erasedScreenPrint(saved));
    expect(valid()).toBe(true);
    expect(peer()).toBeUndefined();
    const i = 232 * box.w + 48;
    mark.fill(1, i, i + 15);
    mark.fill(1, i + box.w, i + box.w + 15);
    expect(peer()?.paste.data[221 * box.w + 120]).toBe(1);
    mark.fill(1, 221 * box.w + 118, 221 * box.w + 125);
    expect(peer()).toBeUndefined();
    restore(112, 130, 40, 87);
    expect(valid()).toBe(false);
    saved.before[0] = 240;
    expect(valid()).toBe(false);
  });
  it("uses the same signed edges, saved mask and white-ink veto for dense signs", () => {
    for (const frame of [
      placard().snapshot,
      paintedPaper(),
      paintedPaper(3, 2),
    ]) {
      const check = () =>
        compare(["savedPrinted"], () => erasedPrintedField(frame));
      check();
      frame.before.copy(frame.after, 0, 0, Math.floor(frame.before.length / 3));
      check();
      frame.mask.fill(0);
      expect(check()).toBe(false);
      expect(
        savedEvidence("savedPrinted", { ...frame, width: 1 }),
      ).toBeUndefined();
      expect(
        savedEvidence("savedPrinted", { ...frame, before: Buffer.alloc(4) }),
      ).toBeUndefined();
    }
  });
  it("proves a reverse title only on a continuous background with no surviving character", () => {
    for (const vertical of [true, false]) {
      for (const round of [true, false]) {
        const { before, after, mask, restore, check } = title(
          vertical,
          true,
          round,
        );
        const prior = Buffer.from(before);
        expect(compare(["savedDarkStrokes"], check)).toBe(true);
        restore(31, 39, 18, 67);
        expect(compare(["savedDarkStrokes"], check)).toBe(false);
        expect(before.equals(prior)).toBe(true);
        mask.fill(1);
        after.fill(0);
        compare(["savedDarkStrokes"], check);
      }
    }
  });
  it("keeps manual erasure and foreground checks distinct", () => {
    const w = 150,
      n = w * 130,
      old = Buffer.alloc(4 * n, 255),
      clean = Buffer.from(old),
      stroke = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (
        i % w > 32 &&
        i % w < 48 &&
        Math.floor(i / w) > 11 &&
        Math.floor(i / w) < 110
      ) {
        old.fill(0, i * 4, i * 4 + 3);
        stroke[i] = 1;
      }
    }
    expect(manualEvidence("savedManual", w, old, clean)).toBe(1);
    expect(manualEvidence("savedRetained", w, old, old)).toBe(1);
    expect(clearedBackground(w, old, clean, stroke)).toBe(true);
    expect(clearedBackground(w, old, old, stroke)).toBe(false);
    expect(clearedBackground(w, old, clean, stroke.slice(1))).toBeUndefined();
    clean[1] = 15;
    expect(manualEvidence("savedRetained", w, old, clean)).toBe(0);
    expect(
      manualEvidence("savedManual", 10, old, clean.subarray(1)),
    ).toBeUndefined();
  });
  it("checks connected lettering for separate screened faces before approving a partly cleared tip", () => {
    const { saved: f, restore } = scene();
    const check = () =>
      compare(["savedDarkStrokes"], () =>
        erasedSoundStrokes(f.box, f.before, f.after, f.mask, f.width),
      );
    expect(check()).toBe(true);
    restore(112, 130, 40, 87);
    expect(check()).toBe(false);
  });
}

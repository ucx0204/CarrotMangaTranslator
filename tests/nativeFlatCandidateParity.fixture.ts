import { expect, it } from "vitest";
import { caption, outlinedBubble, fixture } from "./fixtures/flatPaper";
import { restoreFluxFlatBackground } from "../src/main/inpainting/fluxFlatBackground";
import { tryFlatCandidate } from "../src/main/runtimeSupport/nativeSourcePaper";
import { compare } from "./nativeRasterCompare.fixture";

export function verifyFlatCandidateStages() {
  it.each([true, false])(
    "distinguishes the visible gradient from the exterior of a clipped caption, across %s",
    (across) => {
      for (const damaged of [true, false]) {
        const { input, mask, core, clean } = caption(across, !across);
        if (damaged) input.source[(10 * input.width + 7) * 4 + 1] = 0;
        const crop = { x: 16, y: 18, w: 3, h: 4 };
        const samples = compare(["flatCandidate"], () => {
          const generated = Buffer.alloc(48, 42),
            context = Buffer.alloc(48, 190);
          for (let i = 3; i < 48; i += 4) generated[i] = 255;
          restoreFluxFlatBackground(
            {
              ...input,
              height: 44,
              crop,
              generated,
              core,
              constraint: mask,
              nativeFlux: true,
              speechBubble: true,
            },
            context,
          );
          return { generated, context };
        });
        expect(samples.generated[0]).toBe(
          damaged ? 42 : clean[(18 * 48 + 16) * 4],
        );
        expect(samples.context[0]).toBe(190);
      }
    },
  );
  it.each([true, false])(
    "separates owned rims and clips the colour to native alpha when enabled, native %s",
    (nativeFlux) => {
      for (const wide of [false, true]) {
        const sample = outlinedBubble([181, 196, 205]);
        const core = wide ? sample.constraint : sample.core;
        const page = Buffer.from(sample.source);
        const result = compare(["flatCandidate"], () => {
          const generated = Buffer.from(sample.generated);
          restoreFluxFlatBackground({ ...sample, core, nativeFlux, generated });
          return generated;
        });
        expect(result[(30 * 60 + 30) * 4]).toBe(nativeFlux ? 120 : 181);
        expect(result[(30 * 60 + 19) * 4]).toBe(120);
        expect(sample.source.equals(page)).toBe(true);
      }
    },
  );
  it("keeps neighboring components separate and leaves both buffers untouched on rejected shapes", () => {
    const item = fixture(126);
    const { data } = item.constraint;
    data.fill(0, 160, 200);
    for (let i = 0; i < 400; i += 20) data.fill(0, i + 9, i + 11);
    const generated = compare(["flatCandidate"], () => {
      const copy = Buffer.from(item.generated);
      restoreFluxFlatBackground({ ...item, generated: copy });
      return copy;
    });
    expect(generated[(20 * 60 + 20) * 4]).toBe(126);
    expect(generated[(29 * 60 + 20) * 4]).toBe(120);
    const before = Buffer.from(item.generated);
    for (const update of [
      { height: 0 },
      { crop: { ...item.crop, x: -1 } },
      { crop: { ...item.crop, h: 10 } },
    ]) {
      expect(tryFlatCandidate({ ...item, ...update }, item.constraint)).toBe(
        false,
      );
    }
    expect(tryFlatCandidate(item, item.constraint, item.generated)).toBe(false);
    expect(item.generated.equals(before)).toBe(true);
  });
}

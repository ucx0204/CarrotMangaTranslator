import { assert, expect, it } from "vitest";
import { compare } from "./nativeRasterCompare.fixture";
import { screened, strokes, paper, shade } from "./printedSound.fixture";
import { printedScreenRun } from "../src/main/pipeline/ideogramLetteringScreenDensity";
import {
  generatedScreen,
  screenFrequency,
} from "../src/main/pipeline/ideogramLetteringScreen";
export function verifyWaveStages() {
  it("keeps the pitch, angle, layout, density and transparent rim of two-way screens", () => {
    for (const options of [
      {},
      { flat: true },
      { reverse: true },
      { gap: "end" as const },
    ]) {
      const { src, clean } = screened(options);
      const got = compare(
        [
          "printProjections",
          "printHarmonics",
          "printBands",
          "printLattice",
          "screenMoments",
        ],
        () => {
          const run = printedScreenRun(src, "번쩍", src, clean);
          assert(run);
          const drawn = strokes(src, run.cells);
          return {
            cells: run.cells,
            layer: run.display(drawn).data,
            press: run.display(drawn, clean).data,
            resampled: run.display(drawn, paper(73, 81)).data,
          };
        },
      );
      expect(got.cells).toHaveLength(2);
    }
  });
  it("leaves background ink and single hatches unclaimed", () => {
    const { src, clean } = screened({ hatch: true });
    expect(
      compare(["printProjections"], () => [
        printedScreenRun(src, "효과", src, clean),
        printedScreenRun(src, "효과", src, src),
      ]),
    ).toEqual([undefined, undefined]);
    const a = Float64Array.from({ length: 263 }, (_, i) => Math.cos(i * 0.892));
    expect(
      compare(["printHarmonics"], () =>
        screenFrequency(a, new Float64Array(a.length), 300),
      ),
    ).toBeUndefined();
  });
  it("keeps an unflattened copy only for an actual generated dot pattern", () => {
    const guide = paper(104, 104);
    for (let y = 8; y < 96; y++)
      for (let x = 8; x < 96; x++) shade(guide, x, y, 0);
    for (const color of [false, true]) {
      const got = compare(["generatedScreen"], () => {
        const raw = paper(104, 104);
        for (let y = 8; y < 96; y++)
          for (let x = 8; x < 96; x++) shade(raw, x, y, (x + y) % 2 ? 240 : 45);
        if (color) for (let i = 0; i < 900; i += 4) raw.data[i] = 0;
        raw.data[0] = 1;
        return { copy: generatedScreen(guide, raw)?.data, out: raw.data };
      });
      expect(got.copy?.[0]).toBe(color ? undefined : 1);
      expect(got.out[0]).toBe(color ? 1 : 255);
    }
  });
  it("borrows dot pitch while measuring the pose on a different local sheet", () => {
    const { src, clean } = screened();
    const { src: local, clean: background } = screened({ flat: true });
    const result = compare(
      ["printPose", "screenMoments"],
      () =>
        printedScreenRun(src, "휘리릭", local, clean, local, background)?.cells,
    );
    expect(result).toHaveLength(3);
  });

  it("does not print background dots when the upper screen remains in the cleaned image", () => {
    const { src, clean } = screened();
    src.data.copy(clean.data, 0, 0, 4 * src.width * 194);
    expect(
      compare(["printBands"], () => printedScreenRun(src, "번쩍", src, clean)),
    ).toBeUndefined();
  });
}

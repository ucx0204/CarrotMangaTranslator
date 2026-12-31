import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import {
  hatchFill,
  type Hatch,
} from "../src/main/pipeline/ideogramLetteringHatching";
import { interiorScreen } from "../src/main/pipeline/ideogramLetteringScreenPaper";
import { printSoundInk } from "../src/main/pipeline/ideogramLetteringSoundInk";
import { screen } from "./letteringScreen.fixture";
import { compare } from "./nativeRasterCompare.fixture";

function mask({ width, height }: Pick<PNG, "width" | "height">) {
  const layer = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    if (x % 32 >= 23 || y % 45 >= 38) continue;
    layer.data[4 * i + 3] = x % 32 === 22 ? 113 : 255;
  }
  return layer;
}

const ink = { hollow: true, tone: 8.5, pen: 3.1, rim: 1.35 };
export function verifyTextureStages() {
  it("matches line, checker and rotated dot fills on partly transparent edges", () => {
    const size = { width: 137, height: 95 };
    const hatches: Hatch[] = [
      { pitch: 6.5, line: 1.35, vertical: true },
      { pitch: 8.5, line: 1.75, vertical: false },
      { pitch: 7.7, line: 2.25, vertical: false, checker: true },
      {
        pitch: 12.7,
        line: 2.2,
        vertical: false,
        dots: { angle: -0.61, radius: 2.7 },
      },
    ];
    const outputs = hatches.map((hatch) =>
      compare(["soundPattern"], () => {
        const pattern = hatchFill(hatch, size.width, 1.35);
        return printSoundInk(mask(size), { ...ink, pattern }).data;
      }),
    );
    expect(outputs.every((data, i) => !i || !data.equals(outputs[0]))).toBe(
      true,
    );
    const custom = compare(
      [],
      () =>
        printSoundInk(mask(size), {
          ...ink,
          pattern: (i) => (i % 3 ? 160 : 94),
        }).data,
    );
    expect(custom.equals(outputs[0])).toBe(false);
  });

  it("retains the measured interior pitch, contrast and phase through keyline rendering", () => {
    const src = screen();
    compare(["screenInterior", "printHarmonics", "soundPattern"], () => {
      const sample = interiorScreen(src);
      for (let box = 0; box < 2; box++) {
        const entries = Uint32Array.from({ length: 96 * 96 }, (_, j) => {
          const y = 42 + box * 65 + Math.floor(j / 96);
          return y * src.width + 32 + box * 172 + (j % 96);
        });
        sample.add(entries, entries.length);
      }
      const pattern = sample.measure();
      assert(pattern);
      return printSoundInk(mask(src), { ...ink, pattern }).data;
    });
  });
}

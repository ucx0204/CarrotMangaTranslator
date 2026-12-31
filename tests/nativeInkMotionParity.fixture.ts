import { expect, it } from "vitest";
import { motionLayout } from "../src/main/pipeline/ideogramLetteringSoundVertical";
import { compare } from "./nativeRasterCompare.fixture";
import { box, raster } from "./soundPanels.fixture";

export function verifyMotionLayouts() {
  it("fits the last syllable to the preceding beats when a long vowel trails the word", () => {
    const src = raster(576, 180);
    const clean = raster(576, 180);
    box(src, 48, 40, 30, 60);
    box(src, 190, 50, 30, 60);
    box(src, 311, 98, 219, 9);
    const before = Buffer.from(src.data);
    const layout = (text: string) =>
      compare(["motionBeats"], () =>
        motionLayout(src, clean, src, text, false),
      );
    expect(layout("주우욱")?.beats?.at(-1)).toEqual({
      x: 334,
      y: 63.7,
      w: 178,
      h: 49.6,
    });
    layout("주우욱!");
    layout("쭉");
    expect(src.data.equals(before)).toBe(true);
    src.data.fill(255);
    expect(layout("쭉")).toBeUndefined();
  });

  it("preserves both recovered rows even when the exposed ink is too sparse for a second fit", () => {
    const src = raster(180, 400, 15);
    const clean = raster(180, 400, 15);
    box(src, 0, 200, 180, 200, 135);
    box(clean, 0, 200, 64, 200, 135);
    const marks = [
      [65, 40, 80, 20],
      [69, 148, 71, 18],
      [32, 234, 72, 18],
      [32, 343, 72, 18],
    ];
    for (const [x, y, w, h] of marks) {
      box(src, x - 9, y - 9, w + 18, h + 18, 247);
      box(src, x, y, w, h, 5);
    }
    const read = () =>
      compare(["motionBeats"], () =>
        motionLayout(src, clean, src, "킁킁", true),
      );
    const first = read();
    expect(first?.sparse).toBe(true);
    expect(first?.beats).toBeUndefined();
    expect(first?.frames?.length).toBe(2);
    box(clean, 0, 200, 100, 200, 135);
    const second = read();
    expect(second?.frames).toEqual(first?.frames);
    expect(second?.beats?.length).toBe(2);
  });
}

import { assert, expect, it } from "vitest";
import { isolateSoundReading } from "../src/main/jobs/soundEffectReading";
import { applySoundEffectTargetHighlight } from "../src/main/jobs/soundEffectTranslationImages";
import {
  tryMarkReading,
  tryTitleReading,
  tryReadingStrokes,
} from "../src/main/runtimeSupport/nativeSound";
import {
  compare,
  useRuntime as mockRuntime,
} from "./nativeRasterCompare.fixture";
import {
  fixture,
  draw,
  rect,
  size,
  options,
  printed,
  readingSize,
  title,
  titleCrop,
} from "./soundEffectReading.fixture";

export function verifyPageContextParity() {
  it("paints only the clipped highlight and leaves page data intact", () => {
    // Exercise clipped outlines, partial coordinates and all 256 component values.
    const source = Buffer.from(
      Array.from({ length: 4 * 97 * 83 }, (_, i) => (i * 71 + (i >> 2)) & 255),
    );
    const empty = { x: 0, y: 0, w: 0, h: 0 };
    expect(tryMarkReading(source, 97, 83, empty, 4)).toBe(false);
    expect(tryMarkReading(source, 97, 82, rect, 4)).toBe(false);
    expect(tryMarkReading(source, 0, 83, rect, 4)).toBe(false);
    expect(tryMarkReading(source, 97, 83, rect, 0)).toBe(false);
    expect(tryTitleReading(source, 97, empty)).toBeUndefined();
    expect(tryReadingStrokes(source, 97, empty, rect)).toBeUndefined();
    expect(tryReadingStrokes(source, 97, rect, empty)).toBeUndefined();
    expect(
      tryReadingStrokes(Buffer.alloc(4_000_004), 97, rect, rect),
    ).toBeUndefined();
    for (const box of [
      { x: -1.4, y: -2.5, w: 39, h: 67 },
      { x: 65, y: 17, w: 88, h: 78 },
      { x: 95, y: 20, w: 1, h: 55 },
      { x: 32, y: 19, w: 34, h: 1 },
      { x: 0, y: 0, w: 97, h: 83 },
    ]) {
      compare(["markReading"], () => {
        const carrier = Buffer.concat([Buffer.of(21), source, Buffer.of(33)]);
        applySoundEffectTargetHighlight(carrier.subarray(1, -1), 97, 83, box);
        return carrier;
      });
    }
  });
  it("preserves solid and outlined lettering, title padding and rejected selections", () => {
    const read = (data: Buffer, adjusted = false) => {
      const { page, region } = fixture(undefined, adjusted);
      return isolateSoundReading(page, region, options, rect, {
        ...size,
        toBitmap: () => data,
      });
    };
    const strokes = draw(),
      outline = draw(true);
    const transparent = Buffer.from(strokes);
    transparent[3] = 120;
    for (const data of [
      strokes,
      outline,
      transparent,
      draw(false, false),
      draw(false, true, 2),
      draw(true, false),
    ]) {
      const input = Buffer.from(data);
      const output = compare(["readingStrokes"], () =>
        read(data, data === outline),
      );
      expect(Boolean(output)).toBe(data === strokes || data === outline);
      expect(input.equals(data)).toBe(true);
    }
    const f = title();
    const select = (data: Buffer) =>
      isolateSoundReading(f.page, f.region, options, titleCrop, {
        ...readingSize,
        toBitmap: () => data,
      });
    const titleInk = printed(),
      cut = Buffer.from(titleInk);
    cut[cut.length - 1] = 251;
    const expected = compare(["titleReading"], () => select(titleInk));
    assert(expected);
    for (const data of [cut, Buffer.alloc(cut.length, 255)])
      expect(compare(["titleReading"], () => select(data))).toBeUndefined();
    // A rejected call must continue through the portable path. A normal
    // negative result is authoritative, even for data with measurable ink.
    let status: number | undefined;
    const fail = mockRuntime({
      readingStrokes: () => status,
      titleReading: () => undefined,
    });
    try {
      expect(read(outline)).toBeDefined();
      expect(select(titleInk)?.equals(expected)).toBe(true);
      status = 0;
      expect(read(strokes)).toBeUndefined();
    } finally {
      fail.mockRestore();
    }
  });
}

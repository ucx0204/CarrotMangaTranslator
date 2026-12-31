import { describe, expect, it } from "vitest";
import { restoreMirroredFrameCorner } from "../src/main/inpainting/qwenFrameCorner";

import {
  crop,
  right,
  top,
  original,
  frameScene as fixture,
} from "./qwenFrameCorner.fixture";
describe("native frame corner registration", () => {
  it("erases a line projected onto the wall by a decoded crop and preserves the original post and shadow", () => {
    const view = fixture(true, false);
    expect(restoreMirroredFrameCorner(view)).toBe(true);
    const pixel = (x: number, y: number) =>
      view.generated[4 * ((y - crop.y) * crop.w + x - crop.x)];
    expect(pixel(right + 18, top + 39)).toBe(original(right + 18, top + 39));
    expect(pixel(right + 10, top + 53)).toBe(original(right + 10, top + 53));
    expect(pixel(right, top + 65)).toBe(original(right, top + 65));
    expect(pixel(right + 7, top + 88)).toBe(original(right + 7, top + 88));
  });
  it.each([
    [false, false],
    [true, true],
  ])(
    "requires a corroborating second corner and original paper (%s, %s)",
    (peer, real) => {
      const view = fixture(peer, real),
        before = Buffer.from(view.generated);
      expect(restoreMirroredFrameCorner(view)).toBe(false);
      expect(view.generated.equals(before)).toBe(true);
    },
  );
});

import { assert, describe, expect, it } from "vitest";
import { measureQwenFramedScreen } from "../src/main/inpainting/qwenFramedScreen";
import { expandWindowMaskToPage } from "../src/main/inpainting/inpaintingWindowMask";
import {
  framedPaper as example,
  width,
  height,
  index,
  frame,
} from "./fixtures/printedScreen";
describe("Qwen narration box print ownership", () => {
  it("includes the measured clear collar and preserves unprinted dots, pen and frame", () => {
    const { source, instance, owner } = example();
    for (let y = 76; y < 81; y++)
      for (let x = 68; x < 74; x++)
        source.fill(27, 4 * index(x, y), 4 * index(x, y) + 3);
    const measured = measureQwenFramedScreen(
      source,
      { width, height },
      instance,
      owner,
    );
    assert.isDefined(measured);
    const mask = expandWindowMaskToPage(measured, width, height);
    expect(mask[index(49, 66)]).toBe(1);
    expect(mask[index(36, 66)]).toBe(0);
    expect(mask[index(103, 104)]).toBe(0);
    expect(mask[index(102, 104)]).toBe(0);
    expect(mask[index(9, 105)]).toBe(0);
    expect(mask[index(70, 78)]).toBe(0);
  });

  it.each(["flat", "open", "unoutlined", "gray", "empty"])(
    "leaves the normal paper and drawing route in charge of %s material",
    (variant) => {
      const { source, instance, owner } = example(variant);
      expect(
        measureQwenFramedScreen(source, { width, height }, instance, owner),
      ).toBeUndefined();
    },
  );

  it("requires a near-rectangular layout owner of measurable size", () => {
    const { source, instance, owner } = example();
    owner.data.fill(0, 0, owner.data.length / 7);
    expect(
      measureQwenFramedScreen(source, { width, height }, instance, owner),
    ).toBeUndefined();
    expect(
      measureQwenFramedScreen(source, { width, height }, instance, {
        bounds: { ...frame, w: 30 },
        data: owner.data,
      }),
    ).toBeUndefined();
  });
});

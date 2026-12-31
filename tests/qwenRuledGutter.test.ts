import { ruledGutter as scene } from "./fixtures/printedScreen";
import { describe, expect, it } from "vitest";
import { ruledGutterComposite } from "../src/main/inpainting/qwenFramedScreen";
import { expandWindowMaskToPage } from "../src/main/inpainting/inpaintingWindowMask";

describe("Qwen effect crossing a ruled page gutter", () => {
  it("copies a missed antialiased stroke from the native result only on measured outer paper", () => {
    const { size, bitmap, instance } = scene();
    const result = ruledGutterComposite(bitmap, size, instance);
    const full = expandWindowMaskToPage(result, size.width, size.height);
    expect(full[70 * size.width + 60]).toBe(1);
    expect(full[57 * size.width + 61]).toBe(1);
    expect(full[45 * size.width + 60]).toBe(0);
    expect(full[70 * size.width + 50]).toBe(0);
    expect(instance.data.reduce((a, b) => a + b)).toBe(44 * 11);
  });
  it("preserves a photographic or printed bank beside the same selected effect", () => {
    const { size, bitmap, ink, instance } = scene();
    for (let y = 63; y < 94; y++) for (let x = 35; x < 59; x++) ink(x, y, 195);
    expect(ruledGutterComposite(bitmap, size, instance)).toBe(instance);
  });
  it("retains a one-pixel drawn line and refuses to extend a stroke off the page", () => {
    const { size, bitmap, ink, instance } = scene();
    for (let y = 57; y < 60; y++)
      for (let x = 0; x < size.width; x++) ink(x, y, 255);
    expect(ruledGutterComposite(bitmap, size, instance)).toBe(instance);
    const atEdge = { ...instance, bounds: { ...instance.bounds, x: 10 } };
    expect(ruledGutterComposite(bitmap, size, atEdge)).toBe(atEdge);
    const thumbnail = {
      bounds: { x: 75, y: 47, w: 10, h: 8 },
      data: new Uint8Array(80).fill(1),
    };
    expect(ruledGutterComposite(bitmap, size, thumbnail)).toBe(thumbnail);
  });
});

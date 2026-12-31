import { describe, expect, it } from "vitest";
import { mergeWorkflowTypography } from "../src/main/pageWorkflow/pageWorkflowTypographyMerge";
import { retainPrintedInk } from "../src/main/pageWorkflow/workflowPrintedInk";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { plan, inverse, plate } from "./workflowPrintedInk.fixture";

describe("measured black strokes with white keylines", () => {
  it.each([false, true])(
    "restores a measured automatic foreground and borrows the raster without mutating it, horizontal %s",
    (horizontal) => {
      const { page, output, original, b } = plate(horizontal);
      const saved = Buffer.from(original.raster.bgra);
      const next = mergeWorkflowTypography(page, output, plan, original)
        .blocks[0];
      expect(next).toMatchObject({
        textColor: b.textColor,
        outlineColor: b.outlineColor,
        outlineWidthScale: 2.25,
        fontFamily: "gaegu",
        sourceFontFacePx: 24,
      });
      expect(workflowRegionKey(page, next)).toBe(b.workflowOrigin?.geometryKey);
      expect(page).toEqual(original.page);
      expect(saved.equals(original.raster.bgra)).toBe(true);
      expect(
        mergeWorkflowTypography(page, output, plan).blocks[0],
      ).toMatchObject(inverse);
    },
  );
  it.each(["hollow", "dot", "white", "tint", "one", "solidBox", "transparent"])(
    "keeps the model result on %s",
    (kind) => {
      const { read, applied } = plate(false, kind);
      expect(read()).toBe(applied);
    },
  );
  it("does not reinterpret manual edits or a stale source/raster", () => {
    const { page, b, original, read, applied } = plate();
    for (const change of [
      { bold: true },
      { italic: true },
      { fontFamily: "manual" },
      { fontSizePx: 78 },
      { textColor: "#ccc" },
      { outlineColor: "#333" },
      { outlineWidthPx: 1 },
      { outlineWidthScale: 2 },
      { outerOutlineWidthPx: 3 },
      { textGlow: {} },
      { textEffect: {} },
      { textBackgroundEnabled: true },
      { generatedLettering: {} },
      { textRole: "sound" },
      { translatedText: "edited" },
      { bbox: { ...b.bbox, x: 1 } },
      { workflowOrigin: undefined },
      { workflowOrigin: { ...b.workflowOrigin, sizeApplied: true } },
      { workflowOrigin: { ...b.workflowOrigin, fontApplied: true } },
    ]) {
      expect(
        retainPrintedInk(page, Object.assign({}, b, change), applied, original),
      ).toBe(applied);
    }
    for (const change of [
      { fontSizeIntent: "manual" },
      { sourceFontSizeConfidence: 0.1 },
      { sourceFontFacePx: 16 },
      { textColor: "#ddd" },
      { outlineColor: "#222" },
    ]) {
      const value = Object.assign({}, applied, change);
      expect(retainPrintedInk(page, b, value, original)).toBe(value);
    }
    for (const change of [
      { pageWorkflow: undefined },
      { width: 197 },
      { height: 162 },
      { id: "old" },
      { imagePath: "other" },
    ])
      expect(
        retainPrintedInk({ ...page, ...change }, b, applied, original),
      ).toBe(applied);
    original.raster.bgra = new Uint8Array(0);
    expect(read()).toBe(applied);
    original.runId = "earlier";
    expect(read()).toBe(applied);
  });
});

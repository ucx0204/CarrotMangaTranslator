import { describe, expect, it } from "vitest";
import {
  workflowReceipt,
  completeWorkflowReceipt,
} from "../src/main/application/pageWorkflowReceipts";
import { mergeWorkflowTypography } from "../src/main/pageWorkflow/pageWorkflowTypographyMerge";
import { retainPrintedInk } from "../src/main/pageWorkflow/workflowPrintedInk";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { makePage } from "./helpers/workspacePointerFixtures";

const plan = {
  ...createPageWorkflowPlan(["detect", "typography"]),
  autoFont: true,
  autoSize: true,
};
const ctx = { plan, runId: "fresh" };
const inverse = { textColor: "#f7f7f2", outlineColor: "#141414" };
function darkStroke(x: number, y: number, kind: string) {
  if (kind === "dot") return x === 11 && y === 9;
  if (x < 6 || x > 23 || y < 6 || y > 23) return false;
  if (kind === "solidBox") return true;
  return kind === "hollow"
    ? x <= 8 || x >= 21 || y <= 8 || y >= 21
    : x <= 10 || y >= 19;
}
function testRaster(horizontal: boolean, kind: string) {
  const raster = { width: 200, height: 200, bgra: new Uint8Array(160000) };
  raster.bgra.fill(255);
  for (let r = 0; r < 90; r++)
    for (let c = 0; c < 30; c++) {
      const x = horizontal ? r % 30 : c,
        y = horizontal ? c : r % 30;
      const offset =
        4 * ((20 + (horizontal ? c : r)) * 200 + 20 + (horizontal ? r : c));
      const outside = x < 2 || x >= 28 || y < 2 || y >= 28;
      if (
        outside ||
        (darkStroke(x, y, kind) &&
          kind !== "white" &&
          (kind !== "one" || r < 30))
      )
        raster.bgra.fill(0, offset, offset + 3);
      if (kind === "tint") raster.bgra[offset] = 77;
      if (kind === "transparent") raster.bgra[offset + 3] = 0;
    }
  return raster;
}
function plate(horizontal = false, kind = "solid") {
  const page = makePage({
    blockPatch: {
      bold: false,
      italic: false,
      textColor: "#111111",
      outlineColor: "#ffffff",
      sourceDirection: horizontal ? "horizontal" : "vertical",
      textRole: "ordinary",
      fontSizeIntent: undefined,
    },
  });
  page.width = page.height = 200;
  const b = page.blocks[0];
  b.bbox = pixelsToBbox(
    { x: 20, y: 20, w: horizontal ? 90 : 30, h: horizontal ? 30 : 90 },
    200,
    200,
  );
  b.bboxSpace = "normalized_1000";
  b.workflowOrigin = {
    geometryKey: workflowRegionKey(page, b),
    initialFontSize: b.fontSizePx,
    initialFontFamily: b.fontFamily,
    initialFontStyle: {
      bold: false,
      italic: false,
      textColor: b.textColor,
      outlineColor: b.outlineColor,
    },
  };
  page.pageWorkflow = completeWorkflowReceipt(
    workflowReceipt(ctx, page),
    { ...page, blocks: [], blockOrder: [] },
    page,
    "detect",
  ).pageWorkflow;
  const output = structuredClone(page);
  Object.assign(output.blocks[0], inverse, {
    fontSizeIntent: "source-match",
    sourceFontFacePx: 24,
    sourceFontSizeConfidence: 0.8,
    fontFamily: "gaegu",
  });
  const raster = testRaster(horizontal, kind);
  const original = { page: structuredClone(page), raster, runId: ctx.runId };
  const applied = output.blocks[0];
  const read = () => retainPrintedInk(page, b, applied, original);
  return { page, output, original, b, read, applied };
}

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

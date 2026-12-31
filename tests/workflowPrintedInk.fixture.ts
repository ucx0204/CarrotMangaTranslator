import {
  workflowReceipt,
  completeWorkflowReceipt,
} from "../src/main/application/pageWorkflowReceipts";
import { retainPrintedInk } from "../src/main/pageWorkflow/workflowPrintedInk";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { makePage } from "./helpers/workspacePointerFixtures";

export const plan = {
  ...createPageWorkflowPlan(["detect", "typography"]),
  autoFont: true,
  autoSize: true,
};
const ctx = { plan, runId: "fresh" };
export const inverse = { textColor: "#f7f7f2", outlineColor: "#141414" };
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
export function plate(horizontal = false, kind = "solid") {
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

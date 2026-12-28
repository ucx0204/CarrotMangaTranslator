import React from "react";
import { installWorkflowRuleRenderer } from "./workflowRules";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { PageArtwork } from "../components/PageArtwork";
import { loadBlockFonts } from "../lib/blockFontLoading";
import { assertExportFontsLoaded } from "./fontValidation";
import { createBlockFontCatalog } from "../lib/fonts";
import { waitForWarpDisplacementMaps } from "../lib/warpDisplacementMap";
import { parsePageExportData } from "./documentData";
import { assertDecodedPageExportImageSize } from "./rasterValidation";
import type { PageExportRasterSize } from "../../../shared/pageExportLimits";
import "./styles.css";

let currentRoot: ReturnType<typeof createRoot> | undefined;

function replaceExportPage(payload: string): boolean {
  const { dataset } = document.body;
  const element = document.getElementById("page-export-data");
  if (!currentRoot || !element || dataset.ready !== "1") return false;
  currentRoot.unmount();
  currentRoot = undefined;
  delete dataset.ready;
  delete dataset.outputWidth;
  delete dataset.outputHeight;
  delete dataset.transparentBackground;
  delete document.documentElement.dataset.transparentBackground;
  // Always use the same JSON parser, schema validation and font readiness
  // checks as the first page. Never carry React state between pages.
  element.textContent = payload;
  bootPageExport();
  return true;
}
Object.assign(window, { replaceExportPage });

function bootPageExport(): void {
  void startPageExport().catch((error: unknown) => {
    const message =
      error instanceof Error ? error.message : "Unknown page export error";
    console.error("Page export render failed.", error);
    document.body.dataset.error = message;
  });
}

if (document.readyState === "loading") {
  window.addEventListener("load", bootPageExport, { once: true });
} else {
  bootPageExport();
}

async function startPageExport(): Promise<void> {
  const stage = document.getElementById("stage");
  if (!stage) throw new Error("Page export stage is missing.");
  const data = parsePageExportData(document.getElementById("page-export-data"));
  const showImage = !data.transparentBackground;
  if (!showImage) {
    // The production renderer stylesheet gives :root the dark app surface.
    // Mark both root and body so the PSD-only text capture stays genuinely
    // transparent instead of baking a full-canvas #101114 layer.
    document.documentElement.dataset.transparentBackground = "1";
    document.body.dataset.transparentBackground = "1";
  }
  const catalog = createBlockFontCatalog(
    data.fontLibrary.customFonts,
    data.fontLibrary.preferences,
  );
  installWorkflowRuleRenderer(catalog);
  const [, fontReport] = await Promise.all([
    decodeExportImage(data.imageSrc, data.sourceSize),
    loadBlockFonts(document, data.page.blocks, catalog),
  ]);
  assertExportFontsLoaded(fontReport, catalog);
  const root = createRoot(stage);
  currentRoot = root;
  flushSync(() => {
    root.render(
      <PageArtwork
        fontCatalog={catalog}
        imageSrc={data.imageSrc}
        page={data.page}
        showImage={showImage}
        visibleBlockIds={data.visibleBlockIds}
        visualSize={data.outputSize}
      />,
    );
  });
  await waitForRenderedImages(stage, showImage);
  await waitForWarpDisplacementMaps(stage);
  await waitForTwoAnimationFrames();
  document.body.dataset.outputWidth = String(data.outputSize.width);
  document.body.dataset.outputHeight = String(data.outputSize.height);
  document.body.dataset.ready = "1";
}

async function decodeExportImage(
  src: string,
  expected: PageExportRasterSize,
): Promise<PageExportRasterSize> {
  const image = new Image();
  image.decoding = "sync";
  image.src = src;
  await image.decode();
  const actual = { width: image.naturalWidth, height: image.naturalHeight };
  assertDecodedPageExportImageSize(actual, expected);
  return actual;
}

async function waitForRenderedImages(
  stage: HTMLElement,
  showImage: boolean,
): Promise<void> {
  if (showImage && !stage.querySelector(".page-image"))
    throw new Error("Page export image was not rendered.");
  const images = Array.from(
    stage.querySelectorAll<HTMLImageElement>("img:not([data-warp-map])"),
  );
  await Promise.all(images.map((image) => image.decode()));
}

function waitForTwoAnimationFrames(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}

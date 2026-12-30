import { readRgbaPng, writeRgbaPng } from "../runtimeSupport/rasterPng";
import { nativeImage } from "electron";
import { PNG } from "pngjs";
import type { EditorLetteringFrame } from "../../shared/ideogramEditorFrame";
import type { IdeogramLetteringCandidate } from "../../shared/ideogramLettering";
import type { MangaPage } from "../../shared/libraryTypes";
import type { BBox, Point } from "../../shared/textTypes";
import { bboxToPixelRect } from "../inpainting/maskGeometry";
import { accountForLetteringImages } from "../pipeline/ideogramLetteringRaster";

type Frames = ReadonlyMap<string, EditorLetteringFrame>;
const header = "data:image/png;base64,";

function fillPolygon(
  mask: Uint8Array,
  page: MangaPage,
  points: Point[],
  value: number,
) {
  const { width, height } = page;
  const pixels = points.map((p) => ({
    x: (p.x * width) / 1000,
    y: (p.y * height) / 1000,
  }));
  const ys = pixels.map((p) => p.y);
  const top = Math.max(0, Math.ceil(Math.min(...ys) - 0.5));
  const bottom = Math.min(height, Math.ceil(Math.max(...ys) - 0.5));
  for (let y = top; y < bottom; y++) {
    const xs: number[] = [];
    for (let i = 0; i < pixels.length; i++) {
      const a = pixels[i],
        b = pixels[(i + 1) % pixels.length];
      if (a.y > y + 0.5 === b.y > y + 0.5) continue;
      xs.push(
        Math.ceil(a.x + ((y + 0.5 - a.y) * (b.x - a.x)) / (b.y - a.y) - 0.5),
      );
    }
    xs.sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i += 2) {
      const x = Math.max(0, xs[i - 1]),
        end = Math.min(width, xs[i]);
      if (end > x) mask.fill(value, y * width + x, y * width + end);
    }
  }
}

/** Restrict erasure to the union of the actual authored silhouettes. */
export function editorFrameProtection(page: MangaPage, frames: Frames) {
  const keep = page.blocks.flatMap((b) =>
    frames.has(b.id) ? (b.generatedLettering?.occlusionPolygons ?? []) : [],
  );
  if (!keep.length && ![...frames.values()].some((f) => f.boundary)) return;
  const mask = new Uint8Array(page.width * page.height).fill(1);
  for (const { boundary, bbox } of frames.values()) {
    if (boundary) fillPolygon(mask, page, boundary, 0);
    else {
      const box = bboxToPixelRect(bbox, page, "center");
      for (let y = box.y; y < box.y + box.h; y++)
        mask.fill(0, y * page.width + box.x, y * page.width + box.x + box.w);
    }
  }
  for (const polygon of keep) fillPolygon(mask, page, polygon, 1);
  return mask;
}

function visibleLayer(dataUrl: string, placement: BBox) {
  const raw = Buffer.from(dataUrl.slice(header.length), "base64");
  const source = readRgbaPng(raw);
  const fullWidth = source.width / placement.w,
    fullHeight = source.height / placement.h;
  // Bound transparent margins even if a tiny corner is all that remains
  // on-screen. Avoid any resampling for ordinary partially clipped blocks.
  const scale = Math.min(
    1,
    4096 / Math.max(fullWidth, fullHeight),
    Math.sqrt(4_194_304 / (fullWidth * fullHeight)),
  );
  const width = Math.round(fullWidth * scale),
    height = Math.round(fullHeight * scale);
  if (width < 1 || height < 1) return;
  const w = Math.round(source.width * scale),
    h = Math.round(source.height * scale);
  if (w < 1 || h < 1) return;
  const layer =
    scale === 1
      ? source
      : readRgbaPng(
          nativeImage
            .createFromBuffer(raw)
            .resize({ width: w, height: h, quality: "best" })
            .toPNG(),
        );
  const output = new PNG({ width, height, fill: true });
  const x = Math.min(width - w, Math.round(placement.x * width)),
    y = Math.min(height - h, Math.round(placement.y * height));
  PNG.bitblt(layer, output, 0, 0, w, h, x, y);
  const padded = header + writeRgbaPng(output).toString("base64");
  return padded.length <= 8_000_000 ? padded : undefined;
}

export function fitEditorLayers(
  items: IdeogramLetteringCandidate[],
  frames: Frames,
) {
  let remaining = 32 * 1024 * 1024;
  return items.map((item): IdeogramLetteringCandidate => {
    const placement = frames.get(item.blockId)?.placement;
    if (!placement || !item.guide) {
      const result = { ...item };
      remaining = accountForLetteringImages(result, remaining);
      return result;
    } else {
      const guide = visibleLayer(item.guide, placement);
      const generated = item.generated
        ? visibleLayer(item.generated, placement)
        : undefined;
      if (guide && (!item.generated || generated)) {
        const result = { ...item, guide, generated };
        remaining = accountForLetteringImages(result, remaining);
        return result;
      }
    }
    const { blockId, sourceText, translatedText } = item;
    return { blockId, sourceText, translatedText, issue: "storage" };
  });
}

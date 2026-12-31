import type { MangaPage } from "../../shared/libraryTypes";
import type { PageExportRenderSession } from "../pageExport";
import { rasterStage } from "../runtimeSupport/nativeRaster";
import { readColorRows } from "../runtimeSupport/rasterPng";
import type { PagePsdTextLayerInput } from "./pagePsdExport";

type Capture = NonNullable<PageExportRenderSession["renderTransparentPage"]>;

type Sheet = {
  codes: Uint8Array;
  pixels: Uint8Array;
  marks: Uint8Array;
  count: number;
};

function plan(page: MangaPage): Sheet | undefined {
  const { blocks, width, height } = page;
  const slots = blocks.length,
    area = width * height;
  if (
    slots < 5 ||
    slots > 70 ||
    area > 16 * 1024 * 1024 ||
    !Number.isSafeInteger(area) ||
    area < 1
  )
    return;
  if (new Set(blocks.map((b) => b.id)).size !== slots) return;
  const codes = new Uint8Array(slots);
  const count = rasterStage("psdPlan")?.(slots, codes);
  if (!count || count >= slots || count > 8) return;
  return {
    codes,
    count,
    pixels: new Uint8Array(area * 4),
    marks: new Uint8Array(area),
  };
}

function collect(page: MangaPage, sheet: Sheet, bit: number, png: Buffer) {
  if (
    png.length < 33 ||
    png.readUInt32BE(16) !== page.width ||
    png.readUInt32BE(20) !== page.height
  )
    return false;
  const parsed = readColorRows(png);
  if (parsed?.bpp !== 4) return false;
  return (
    rasterStage("psdCapture")?.(
      page.width,
      parsed.rows,
      Uint8Array.of(bit),
      sheet.marks,
      sheet.pixels,
    ) === 1
  );
}

function unpack(
  page: MangaPage,
  { codes, marks, pixels }: Sheet,
): PagePsdTextLayerInput[] | undefined {
  const boxes = new Uint32Array(codes.length * 4);
  const status = rasterStage("psdBounds")?.(page.width, codes, marks, boxes);
  if (!status || status > marks.length * 2 + 1) return;
  const packed = new Uint8Array((status - 1) * 4);
  if (
    packed.length &&
    rasterStage("psdPack")?.(
      page.width,
      codes,
      marks,
      pixels,
      boxes,
      packed,
    ) !== 1
  )
    return;
  return splitLayers(page, boxes, packed);
}

function splitLayers(page: MangaPage, boxes: Uint32Array, packed: Uint8Array) {
  const result: PagePsdTextLayerInput[] = [];
  let cursor = 0;
  for (const [i, block] of page.blocks.entries()) {
    const k = i * 4,
      left = boxes[k],
      top = boxes[k + 1],
      width = boxes[k + 2],
      height = boxes[k + 3];
    if (!width && !height) {
      result.push({ block, cropped: null });
      continue;
    }
    const end = cursor + width * height * 4;
    if (
      !width ||
      !height ||
      left + width > page.width ||
      top + height > page.height ||
      end > packed.length
    )
      return;
    const imageData = { width, height, data: packed.subarray(cursor, end) };
    result.push({
      block,
      cropped: { left, top, hasTransparentPixel: true, imageData },
    });
    cursor = end;
  }
  if (cursor === packed.length) return result;
}

// Each block belongs to a different set of equally many exposures.
// A missing or conflicting pixel discards the whole batch. The caller
// then renders single layers, keeping both the z-order and editable text.
export async function tryPsdLayerGroups(
  page: MangaPage,
  render: Capture,
  check: () => void,
) {
  const sheet = plan(page);
  if (!sheet) return;
  for (let i = 0; i < sheet.count; i++) {
    check();
    const bit = 1 << i;
    const visibleBlockIds = page.blocks
      .filter((_, j) => sheet.codes[j] & bit)
      .map((b) => b.id);
    const png = await render(page, {
      format: "png",
      resolutionMode: "original",
      visibleBlockIds,
    });
    check();
    if (!collect(page, sheet, bit, png)) return;
  }
  return unpack(page, sheet);
}

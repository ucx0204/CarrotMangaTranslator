import {
  type ErasedPreviewSource,
  prepareErasedSource,
  previewErasedCrop,
  stampErasedCrop,
} from "../runtimeSupport/nativeEditorLayers";
import { readNativeImagePng } from "../runtimeSupport/nativeImagePng";
import {
  readColorRows,
  readRgbaPng,
  writeRgbaPng,
} from "../runtimeSupport/rasterPng";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PNG } from "pngjs";
import { bboxOverlapRatio } from "../../shared/geometry";
import type { IdeogramLetteringCandidate } from "../../shared/ideogramLettering";
import type { MangaPage } from "../../shared/libraryTypes";
import type { PixelRect } from "../../shared/region";
import {
  loadPageImage,
  resolveInpaintedImagePath,
} from "../inpainting/imageIO";
import {
  loadMaskArtifact,
  persistActualInpaintMask,
} from "../inpainting/inpaintMaskArtifact";
import { bboxToPixelRect } from "../inpainting/maskGeometry";
import type { ImageDecodeFallback } from "../regionCrop";

type Erased = NonNullable<IdeogramLetteringCandidate["erased"]>;
type Background = { inpaintedImagePath: string; inpaintMaskPath: string };
const header = "data:image/png;base64,";

async function currentRaster(page: MangaPage, decode?: ImageDecodeFallback) {
  const image = await loadPageImage(
    page.inpaintedImagePath ?? page.imagePath,
    decode,
  );
  return readNativeImagePng(image);
}

function checkSize(page: MangaPage, image: Pick<PNG, "width" | "height">) {
  if (image.width !== page.width || image.height !== page.height)
    throw new Error("미리보기와 현재 페이지의 크기가 다릅니다.");
}

function cropChanges(
  before: PNG,
  after: ErasedPreviewSource,
  mask: Uint8Array,
  rect: PixelRect,
) {
  // Merge at source resolution. Scaling a sparse alpha mask on top of the
  // separately resized scan would leave faint traces around the old strokes.
  const crop = new PNG({ width: rect.w, height: rect.h });
  if (previewErasedCrop(before, after, mask, rect, crop))
    return { rect, dataUrl: header + writeRgbaPng(crop).toString("base64") };
}

/** A retry may preserve only some candidates. Each frame keeps all original
 * pixels outside the SFX mask, even if the model changed its surroundings. */
export async function previewErasedLettering(
  page: MangaPage,
  background: Background,
  items: IdeogramLetteringCandidate[],
  signal: AbortSignal,
  decode?: ImageDecodeFallback,
) {
  if (!items.some((item) => item.guide)) return items;
  const blocks = new Map(page.blocks.map((b) => [b.id, b]));
  const frames = new Map<string, PixelRect>();
  for (const item of items) {
    const block = item.guide && blocks.get(item.blockId);
    if (block)
      frames.set(block.id, bboxToPixelRect(block.bbox, page, "center"));
  }
  const [before, after, mask] = await Promise.all([
    currentRaster(page, decode),
    readFile(background.inpaintedImagePath, { signal }).then((data) =>
      prepareErasedSource(
        page,
        frames.values(),
        () => readRgbaPng(data),
        () => readColorRows(data),
      ),
    ),
    loadMaskArtifact(background.inpaintMaskPath, page.width, page.height),
  ]);
  signal.throwIfAborted();
  checkSize(page, before);
  checkSize(page, after);
  return attachErasedLettering(items, (id) => {
    const rect = frames.get(id);
    if (rect) return cropChanges(before, after, mask, rect);
  });
}

export function attachErasedLettering(
  items: IdeogramLetteringCandidate[],
  get: (id: string) => Erased | undefined,
) {
  let remaining = 32 * 1024 * 1024;
  for (const item of items)
    remaining -= (item.guide?.length ?? 0) + (item.generated?.length ?? 0);
  return items.map((item): IdeogramLetteringCandidate => {
    if (!item.guide) return item;
    const erased = get(item.blockId);
    if (!erased) return item;
    if (erased.dataUrl.length > Math.min(8_000_000, remaining)) {
      remaining += item.guide.length + (item.generated?.length ?? 0);
      return {
        blockId: item.blockId,
        sourceText: item.sourceText,
        translatedText: item.translatedText,
        issue: "storage",
      };
    }
    remaining -= erased.dataUrl.length;
    return { ...item, erased };
  });
}

function stamp(
  image: PNG,
  original: Buffer,
  mask: Uint8Array | undefined,
  { rect, dataUrl }: Erased,
) {
  const crop = readRgbaPng(Buffer.from(dataUrl.slice(header.length), "base64"));
  if (
    crop.width !== rect.w ||
    crop.height !== rect.h ||
    rect.x < 0 ||
    rect.y < 0 ||
    rect.x + rect.w > image.width ||
    rect.y + rect.h > image.height
  )
    throw new Error("원문을 지울 영역이 페이지와 일치하지 않습니다.");
  stampErasedCrop(image, original, mask, rect, crop);
}

async function compose(
  page: MangaPage,
  patches: Erased[],
  decode?: ImageDecodeFallback,
  mask?: Uint8Array,
) {
  const image = await currentRaster(page, decode);
  checkSize(page, image);
  // Overlapping picks from different retries may include unchanged context.
  // Only those need a second full-page raster to avoid undoing another pick.
  const overlap = patches.some(({ rect }, i) =>
    patches.some((other, j) => j < i && bboxOverlapRatio(rect, other.rect) > 0),
  );
  const original = overlap ? Buffer.from(image.data) : image.data;
  for (const patch of patches) stamp(image, original, mask, patch);
  return image;
}

export async function stageErasedLettering(
  page: MangaPage,
  layers: ReadonlyMap<string, Erased | undefined>,
  path: string,
  signal: AbortSignal,
  decode?: ImageDecodeFallback,
) {
  const patches = Array.from(layers.values()).filter(
    (entry): entry is Erased => !!entry,
  );
  if (!patches.length) return;
  const image = await compose(page, patches, decode);
  signal.throwIfAborted();
  await writeFile(path, writeRgbaPng(image), { flag: "wx", signal });
  return { inpaintedImagePath: path };
}

/** Called only with main-process selections. Reassemble exactly the crops
 * displayed by the editor, preserving earlier retouches and their masks. */
export async function saveErasedLettering(
  page: MangaPage,
  patches: Erased[],
  decode?: ImageDecodeFallback,
): Promise<MangaPage> {
  if (!patches.length) return page;
  const mask = new Uint8Array(page.width * page.height);
  const image = await compose(page, patches, decode, mask);
  const { width, height } = image;
  const suffix = "lettering";
  const path = resolveInpaintedImagePath(page.imagePath, suffix);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, writeRgbaPng(image), { flag: "wx" });
  try {
    const saved = await persistActualInpaintMask({
      page,
      mask,
      width,
      height,
      suffix,
      decodeFallback: decode,
    });
    return {
      ...page,
      inpaintedImagePath: path,
      inpaintMaskPath: saved.path,
      maskProvenance: saved.provenance,
    };
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
}

import {
  manualEvidence,
  clearedBackground,
} from "../runtimeSupport/nativeSoundPaper";
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp } from "node:fs/promises";
import { basename, join } from "node:path";
import type { MangaPage } from "../../shared/libraryTypes";
import { workflowRegionKey } from "../../shared/pageWorkflowPolicy";
import {
  assertVisibleRegions,
  translatedPageReading,
} from "../codexImageEditing";
import {
  normalizedSourceFrame,
  sameSoundFrame,
} from "../ideogramReviewedSound";
import { backgroundSoundInk } from "../inpainting/backgroundSoundInk";
import {
  erasedSoundStrokes,
  retainedSoundMark,
} from "../inpainting/erasedSoundStrokes";
import { loadPageImage } from "../inpainting/imageIO";
import {
  buildMaskFromBitmapDifference,
  loadMaskArtifact,
} from "../inpainting/inpaintMaskArtifact";
import type { ErasureProgressReporter } from "../inpainting/inpaintingEnginePool";
import {
  bboxToPixelRect,
  mergeMaskIntoPage,
  type PixelRect,
} from "../inpainting/maskGeometry";
import { maskComponents } from "../inpainting/rasterMasks";
import type { ImageDecodeFallback } from "../regionCrop";
import { reviewedErasureProtection } from "./soundEffectImageEditing";
import { inpaintReviewedSoundEffectPage } from "./soundEffectTargetedInpainting";

type Block = MangaPage["blocks"][number];
type Request = {
  page: MangaPage;
  originalPage?: MangaPage;
  protectedMask?: Uint8Array;
  blockIds: readonly string[];
  directory: string;
  signal: AbortSignal;
  decode?: ImageDecodeFallback;
  onGpuWait?: ErasureProgressReporter;
};

type Image = {
  getSize(): { width: number; height: number };
  crop(rect: Electron.Rectangle): { toBitmap(): Buffer };
};
type Runtime = {
  read: (path: string, decode?: ImageDecodeFallback) => Promise<Image>;
  inpaint: typeof inpaintReviewedSoundEffectPage;
};
const production: Runtime = {
  read: loadPageImage,
  inpaint: inpaintReviewedSoundEffectPage,
};

function pixels(image: Image, box: PixelRect) {
  return image
    .crop({ x: box.x, y: box.y, width: box.w, height: box.h })
    .toBitmap();
}

// A newly drawn block can be over bare paper. Keep even very faint markings
// unless all four channels are essentially constant throughout the selection.
function blank(image: Buffer) {
  for (let i = 4; i < image.length; i++)
    if (Math.abs(image[i] - image[i % 4]) > 6) return false;
  return true;
}

// Manual erasures need not have a workflow receipt. Compare both polarities
// of source edges in place. A nearby edit, an empty mask or a uniform exposure
// shift cannot account for the disappearance of the printed strokes.
function removed(before: Buffer, after: Buffer, box: PixelRect) {
  const width = box.w;
  const decision = manualEvidence("savedManual", width, before, after);
  if (decision !== undefined)
    return (
      decision === 1 ||
      (decision === 2 && backgroundRemoved(before, after, box))
    );
  return inspectChanges(before, after, box);
}
function inspectChanges(before: Buffer, after: Buffer, box: PixelRect) {
  const { w: width, h: height } = box;
  let edges = 0,
    retained = 0;
  let uncovered = 0;
  function edge(i: number, j: number) {
    for (let c = 0; c < 3; c++) {
      const old = before[i + c] - before[j + c];
      if (Math.abs(old) < 56) continue;
      edges++;
      if (Math.sign(old) * (after[i + c] - after[j + c]) > 32) retained++;
      return;
    }
  }
  const row = 4 * width;
  for (let i = 4; i < before.length; i += 4) {
    if (before[i + 1] < 128 && after[i + 1] >= 160) uncovered++;
    if (i >= row) edge(i, i - row);
    if (i % row) edge(i, i - 4);
  }
  if (edges >= 12 && retained <= 0.02 * edges) return true;
  return (
    uncovered >= Math.max(120, 0.02 * width * height) &&
    backgroundRemoved(before, after, box)
  );
}

function backgroundRemoved(
  before: Buffer,
  after: Buffer,
  { w: width, h: height }: PixelRect,
) {
  // A page with foreground figures can retain most edges even after every
  // background letter has disappeared. Check the same visible brush strokes
  // the eraser owns. Do this only if substantial dark ink has disappeared.
  const field = backgroundSoundInk(
    { width, height, data: before },
    { x: 0, y: 0, w: width, h: height },
  );
  if (!field) return false;
  const cleared = clearedBackground(width, before, after, field.ink);
  if (cleared !== undefined) return cleared;
  let letters = 0,
    remaining = 0;
  for (let i = 0; i < field.ink.length; i++) {
    if (!field.ink[i] || before[i * 4 + 1] >= 128) continue;
    letters++;
    if (after[i * 4 + 1] < 160) remaining++;
  }
  return letters >= 120 && remaining < 0.01 * letters;
}

// A receipt establishes that the area changed, not that every letter was
// removed. Retry a visibly intact, detached stroke on otherwise white paper.
function retainedInk(before: Buffer, after: Buffer, box: PixelRect) {
  const { w, h } = box;
  if (before.equals(after)) return true;
  const n = w * h;
  if (n > 240_000) return false;
  const native = manualEvidence("savedRetained", w, before, after);
  if (native !== undefined) return native === 1;
  let white = 0;
  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = after[i * 4 + 1];
    if (v > 247) white++;
    if (v < 128 && before[i * 4 + 1] < 128) ink[i] = 1;
  }
  return (
    white > 0.65 * n &&
    maskComponents(ink, w, h, Math.max(24, 0.008 * n)).some((piece) =>
      retainedSoundMark(piece, box),
    )
  );
}

function frame(page: MangaPage, block: Block) {
  return bboxToPixelRect(normalizedSourceFrame(page, block), page, "center");
}

// Materializing an editor block as a reviewed SFX may change its coordinate
// system. Reuse a receipt only for the same source and same writable pixels.
function hasReceipt(page: MangaPage, original: MangaPage, block: Block) {
  const prior = original.blocks.find((b) => b.id === block.id);
  return (
    prior &&
    original.imagePath === page.imagePath &&
    original.inpaintedImagePath === page.inpaintedImagePath &&
    original.width === page.width &&
    original.height === page.height &&
    original.erasedWorkflowRegions?.[block.id] ===
      workflowRegionKey(original, prior) &&
    sameSoundFrame(frame(original, prior), frame(page, block))
  );
}

function copyProtection(
  page: MangaPage,
  protectedMask?: Uint8Array,
): Uint8Array | undefined {
  if (!protectedMask) return;
  if (protectedMask.length !== page.width * page.height)
    throw new Error("원문을 지울 영역의 크기를 다시 확인해 주세요.");
  return Uint8Array.from(protectedMask);
}

function savedStrokes(page: MangaPage, signal: AbortSignal) {
  let mask: Uint8Array | undefined;
  return async (box: PixelRect, before: Buffer, after: Buffer) => {
    if (!page.inpaintMaskPath || before.equals(after)) return false;
    mask ??= await loadMaskArtifact(
      page.inpaintMaskPath,
      page.width,
      page.height,
    );
    signal.throwIfAborted();
    return erasedSoundStrokes(box, before, after, mask, page.width);
  };
}

async function pending(
  { page, originalPage = page, signal, decode, protectedMask }: Request,
  blocks: Block[],
  read: Runtime["read"],
) {
  const previous = page.inpaintedImagePath;
  const ids = new Set<string>();
  let prior = copyProtection(page, protectedMask);
  const load = async (path: string) => {
    const image = await read(path, decode);
    signal.throwIfAborted();
    const size = image.getSize();
    if (size.width !== page.width || size.height !== page.height)
      throw new Error("원본과 작업 중인 페이지의 크기가 다릅니다.");
    return image;
  };
  const original = await load(page.imagePath);
  const background = previous ? await load(previous) : undefined;
  const erased = savedStrokes(page, signal);
  for (const block of blocks) {
    const box = frame(page, block);
    const before = pixels(original, box);
    if (blank(before)) continue;
    if (background) {
      const after = pixels(background, box);
      if (blank(after) || removed(before, after, box)) continue;
      if (
        hasReceipt(page, originalPage, block) &&
        !retainedInk(before, after, box)
      )
        continue;
      if (await erased(box, before, after)) continue;
      prior = protectPrior(page, box, before, after, prior);
    }
    ids.add(block.id);
  }
  return { ids, prior };
}

// A previous model pass can expose a second, overlapping background
// effect. Let the standard SFX planner see those strokes. Keep manual
// retouching and unversioned edits intact.
function protectPrior(
  page: MangaPage,
  box: PixelRect,
  before: Buffer,
  after: Buffer,
  prior?: Uint8Array,
) {
  if (page.maskProvenance === "actual-mask") return prior;
  const changed = buildMaskFromBitmapDifference(before, after, box.w, box.h);
  if (!changed.some(Boolean)) return prior;
  prior ??= new Uint8Array(page.width * page.height);
  mergeMaskIntoPage(prior, page.width, box, changed);
  return prior;
}

// The SFX writer resolves its image and mask folders relative to the source.
// Keep the entire preview in the caller's disposable directory. The library
// is read only until the user applies a reviewed lettering candidate.
async function stageSource(page: MangaPage, directory: string) {
  await mkdir(directory, { recursive: true });
  const root = await mkdtemp(join(directory, "erase-"));
  const pages = join(root, "pages");
  await mkdir(pages);
  const imagePath = join(pages, basename(page.imagePath));
  await copyFile(page.imagePath, imagePath, constants.COPYFILE_EXCL);
  return { ...page, imagePath };
}

function reviewedBlocks({ page, blockIds }: Request) {
  const selected = new Set(blockIds);
  const blocks = page.blocks.filter((b) => selected.has(b.id));
  if (
    !blocks.length ||
    blocks.length !== selected.size ||
    blocks.some((b) => b.imageGenerationBlocked)
  )
    throw new Error("글자를 만들 영역을 다시 확인해 주세요.");
  const reviewed = { ...page, blocks };
  assertVisibleRegions(reviewed);
  return reviewed;
}

export async function prepareIdeogramBlockErasure(
  input: Request,
  runtime = production,
) {
  const { page, signal, directory, decode, onGpuWait } = input;
  signal.throwIfAborted();
  const reviewed = reviewedBlocks(input);
  const { ids, prior } = await pending(input, reviewed.blocks, runtime.read);
  if (!ids.size) return;
  const reading = translatedPageReading(reviewed, "image");
  for (const region of reading.regions)
    if (!ids.has(region.id)) region.action = "keep";
  const protection = reviewedErasureProtection(reading, page);
  if (prior && protection)
    mergeMaskIntoPage(
      prior,
      page.width,
      { x: 0, y: 0, w: page.width, h: page.height },
      protection,
    );
  const staged = await stageSource(page, directory);
  signal.throwIfAborted();
  const result = await runtime.inpaint(
    staged,
    [...ids],
    decode ?? (async () => null),
    signal,
    { protectedMask: prior ?? protection, onGpuWait },
  );
  signal.throwIfAborted();
  return preparedAssets(result, ids);
}

function preparedAssets(
  result: Awaited<ReturnType<Runtime["inpaint"]>>,
  ids: Set<string>,
) {
  const { inpaintedImagePath, inpaintMaskPath, maskProvenance } =
    result.page ?? {};
  if (
    !inpaintedImagePath ||
    !inpaintMaskPath ||
    !maskProvenance ||
    [...ids].some((id) => !result.erasedBlockIds?.includes(id))
  )
    throw new Error(
      result.warnings.join("\n") || "선택한 영역의 원문을 지우지 못했습니다.",
    );
  return { inpaintedImagePath, inpaintMaskPath, maskProvenance };
}

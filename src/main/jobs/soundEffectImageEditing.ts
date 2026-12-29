import type { SoundEffectIdeogramOptions } from "../../shared/analysisTypes";
import type { CodexPageReading } from "../../shared/codexTypesettingTypes";
import { getActiveGeneratedLettering } from "../../shared/generatedLettering";
import type { IdeogramLetteringProgress } from "../../shared/ideogramContracts";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import {
  applyReviewedRegions,
  assertVisibleRegions,
  CodexImageEditError,
  editTranslatedPageWithCodex,
  translatedPageReading,
  type CodexImageEdit,
} from "../codexImageEditing";
import { normalizedSourceFrame } from "../ideogramReviewedSound";
import {
  externalImageMask,
  externalImageRegionIsHidden,
} from "../imageRedactionContext";
import type { ErasureProgressReporter } from "../inpainting/inpaintingEnginePool";
import { mergeMaskIntoPage } from "../inpainting/maskGeometry";
import { readingEditProtection } from "../regionEditProtection";
import type { SoundEffectImageStage } from "./soundEffectImageStages";
import type { DeferredSoundEffectPage } from "./soundEffectTranslationReview";

type Entry = {
  regionId: string;
  block: TranslationBlock;
  additionalBlocks?: TranslationBlock[];
};

type SoundEffectImageEdit = Omit<CodexImageEdit, "onCheckpoint"> & {
  chapterId: string;
  fullPage: MangaPage;
  ideogramLettering?: SoundEffectIdeogramOptions;
  localStage?: SoundEffectImageStage;
  onCheckpoint: (
    page: MangaPage,
    erased?: string | readonly string[],
  ) => Promise<void>;
  onGpuWait: (
    step: "background" | "sfx",
    ...progress: Parameters<ErasureProgressReporter>
  ) => void;
  onPreparation: (
    progress: Omit<IdeogramLetteringProgress, "requestId">,
  ) => void;
};

const editors = {
  codex: editTranslatedPageWithCodex,
};

function pendingLocalBlocks(
  edit: CodexImageEdit,
  stage: SoundEffectImageStage,
) {
  const erased = new Set(edit.erasedBlockIds);
  return edit.page.blocks.filter((block) => {
    if (block.imageGenerationBlocked || getActiveGeneratedLettering(block))
      return false;
    if (stage.kind === "erase")
      return edit.eraseOriginal && !erased.has(block.id);
    return !edit.eraseOriginal || erased.has(block.id);
  });
}

// A completed effect or a failed erasure can still be the selected style
// sample. Keep the review order for groups whose original ID was split.
function styleReferenceRegions(
  { page, fullPage }: SoundEffectImageEdit,
  approved: CodexPageReading,
  pending: CodexPageReading,
) {
  const groups = new Set(
    pending.regions
      .filter((region) => region.action === "image" && region.styleGroupId)
      .map((region) => region.styleGroupId),
  );
  if (!groups.size) return;
  const selected = new Set(page.blocks.map(({ id }) => id));
  const source = new Map(fullPage.blocks.map((block) => [block.id, block]));
  return pending.regions.map((region, index) => {
    const original = approved.regions[index];
    const block = source.get(original.id);
    if (
      region.action !== "keep" ||
      original.action !== "image" ||
      !groups.has(original.styleGroupId) ||
      !selected.has(original.id) ||
      !block ||
      block.imageGenerationBlocked ||
      block.sourceText !== original.sourceText ||
      block.translatedText !== original.translatedText ||
      externalImageRegionIsHidden(
        fullPage,
        normalizedSourceFrame(fullPage, block),
      )
    )
      return region;
    return original;
  });
}

/** Local erasure and lettering share the same revision-checked page checkpoint. */
export async function editSoundEffectImages(
  input: SoundEffectImageEdit,
  runtime = editors,
): Promise<MangaPage> {
  const {
    ideogramLettering,
    localStage,
    fullPage,
    chapterId,
    onGpuWait,
    onPreparation,
    ...edit
  } = input;
  if (!ideogramLettering) return runtime.codex(edit);
  const { reviewedReading, signal, page } = edit;
  signal.throwIfAborted();
  if (!localStage || !reviewedReading || edit.output !== "image")
    throw new Error("확인한 효과음 이미지 영역을 찾지 못했습니다.");
  const pending = pendingLocalBlocks(edit, localStage);
  if (!pending.length) return page;
  const ids = new Set(pending.map(({ id }) => id));
  const reading = {
    ...reviewedReading,
    regions: reviewedReading.regions.map((region) =>
      ids.has(region.id) ? region : { ...region, action: "keep" as const },
    ),
  };
  if (localStage.kind === "letter") {
    return localStage.ideogram({
      ...edit,
      fullPage,
      chapterId,
      ideogramLettering,
      onPreparation,
      onGpuWait: (detail) => onGpuWait("sfx", detail),
      page: { ...page, blocks: pending },
      reviewedReading: reading,
      styleRegions: styleReferenceRegions(input, reviewedReading, reading),
    });
  }

  assertVisibleRegions({ ...page, blocks: pending });
  return eraseReviewedBlocks(input, localStage.inpaint, [...ids], reading);
}

async function eraseReviewedBlocks(
  edit: SoundEffectImageEdit,
  inpaint: Extract<SoundEffectImageStage, { kind: "erase" }>["inpaint"],
  ids: string[],
  reading: NonNullable<CodexImageEdit["reviewedReading"]>,
) {
  const { signal, fullPage, onGpuWait } = edit;
  signal.throwIfAborted();
  edit.progress({ stage: "images", step: "background" });
  const result = await inpaint(fullPage, ids, edit.decode, signal, {
    protectedMask: reviewedErasureProtection(reading, fullPage),
    onGpuWait: (...progress) => onGpuWait("background", ...progress),
  });
  signal.throwIfAborted();
  const erased = ids.filter((id) => result.erasedBlockIds?.includes(id));
  if (result.page && erased.length) {
    await edit.onCheckpoint(result.page, erased);
    signal.throwIfAborted();
    if (erased.length === ids.length) return result.page;
  }
  throw new CodexImageEditError(
    result.page ?? edit.page,
    new Error(result.warnings.join("\n") || "효과음 원문을 지우지 못했습니다."),
  );
}

export function reviewedErasureProtection(
  reading: NonNullable<CodexImageEdit["reviewedReading"]>,
  page: MangaPage,
): Uint8Array | undefined {
  const blocked = page.blocks.filter((block) => block.imageGenerationBlocked);
  const keep = translatedPageReading(
    { ...page, blocks: blocked },
    "text",
  ).regions.map((region) => ({ ...region, action: "keep" as const }));
  const protectedMask = readingEditProtection(
    { ...reading, regions: [...reading.regions, ...keep] },
    page,
  );
  const hidden = externalImageMask(page.imagePath, page.width, page.height);
  if (!hidden?.some(Boolean)) return protectedMask;
  if (!protectedMask) return hidden;
  mergeMaskIntoPage(
    protectedMask,
    page.width,
    { x: 0, y: 0, w: page.width, h: page.height },
    hidden,
  );
  return protectedMask;
}

/** Persist approved text and geometry before the independently checkpointed image phase. */
export function prepareSoundEffectPageEntries(
  page: DeferredSoundEffectPage,
  entries: Entry[],
): Entry[] {
  if (!page.reading) return entries;
  const reviewed = applyReviewedRegions(
    { ...page.target.page, blocks: entries.map((entry) => entry.block) },
    page.reading,
  );
  return editedEntries(entries, reviewed.blocks, page.reading);
}

function editedEntries(
  entries: Entry[],
  blocks: TranslationBlock[],
  reading: NonNullable<DeferredSoundEffectPage["reading"]>,
): Entry[] {
  const parents = new Map(
    reading.regions.map((region) => [region.id, region.parentRegionId]),
  );
  // Group split lettering once, preserving the review order inside each effect.
  const groups = new Map<string, TranslationBlock[]>();
  for (const block of blocks) {
    const id = parents.get(block.id) ?? block.id;
    const group = groups.get(id);
    if (group) group.push(block);
    else groups.set(id, [block]);
  }
  return entries.flatMap((entry) => {
    const edited = groups.get(entry.block.id);
    if (!edited) return [];
    return [
      {
        regionId: entry.regionId,
        block: edited[0],
        ...(edited.length > 1 ? { additionalBlocks: edited.slice(1) } : {}),
      },
    ];
  });
}

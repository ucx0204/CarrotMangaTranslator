import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { CodexPageRegion } from "../shared/codexTypesettingTypes";
import type { BBox, TranslationBlock } from "../shared/textTypes";
import type { ChapterSnapshot, MangaPage } from "../shared/libraryTypes";
import { getActiveGeneratedLettering } from "../shared/generatedLettering";
import type { SoundEffectImageRecovery } from "../shared/analysisTypes";
import { SoundEffectIdeogramOptionsSchema } from "../shared/ideogramGenerationSchemas";
import {
  createPageRevision,
  createSoundEffectReviewPageRevision,
} from "../shared/pageRevision";
import { getRunPaths, openChapter } from "./library";
import { readJsonFile, writeJsonFile } from "./libraryStore/storage";
import { translatedPageReading } from "./codexImageEditing";
import {
  SOUND_EFFECT_IMAGE_RECOVERY_FILE as FILE,
  SOUND_EFFECT_IMAGE_RECOVERY_RUN_ID as UUID,
  type SoundEffectImageRecoveryPlan,
} from "./soundEffectImageRecoveryPlan";

/** Sidecar under the existing run directory; chapter/library formats are unchanged. */
export async function saveSoundEffectImageRecovery(
  plan: SoundEffectImageRecoveryPlan,
): Promise<void> {
  if (!UUID.test(plan.runId))
    throw new Error("효과음 복구 작업 ID가 올바르지 않습니다.");
  const paths = await getRunPaths(plan.chapterId, plan.runId);
  await writeJsonFile(join(paths.runDir, FILE), plan);
}

export async function loadSoundEffectImageRecovery(
  chapter: ChapterSnapshot,
  runId: string,
): Promise<SoundEffectImageRecoveryPlan | null> {
  if (!UUID.test(runId))
    throw new Error("효과음 복구 작업 ID가 올바르지 않습니다.");
  const { runDir } = await getRunPaths(chapter.id, runId);
  const missing = Symbol("missing");
  const plan = await readJsonFile<
    SoundEffectImageRecoveryPlan | typeof missing
  >(join(runDir, FILE), missing);
  if (plan === missing)
    return legacySoundEffectImageRecovery(chapter, runId, runDir);
  if (
    !plan ||
    plan.runId !== runId ||
    plan.chapterId !== chapter.id ||
    typeof plan.eraseOriginal !== "boolean" ||
    !validImageEngine(plan) ||
    !Array.isArray(plan.pages) ||
    !plan.pages.every((page) => validRecoveryPage(page, plan.version)) ||
    new Set(plan.pages.map((page) => page.pageId)).size !== plan.pages.length
  )
    throw new Error("효과음 복구 기록이 올바르지 않습니다.");
  return plan;
}

function validImageEngine(plan: SoundEffectImageRecoveryPlan): boolean {
  if (plan.version === 1)
    return (
      !Object.hasOwn(plan, "ideogramLettering") &&
      ["image", "text"].includes(plan.output)
    );
  return (
    plan.version === 2 &&
    plan.output === "image" &&
    SoundEffectIdeogramOptionsSchema.safeParse(plan.ideogramLettering).success
  );
}

function countPendingSoundEffectLetters(
  page: MangaPage | undefined,
  blockIds: readonly string[],
): number {
  const pending = new Set(blockIds);
  for (const block of page?.blocks ?? []) {
    if (getActiveGeneratedLettering(block)) pending.delete(block.id);
  }
  return pending.size;
}

/** Produce a detached candidate. The job publishes it only after the library commit. */
export function nextSoundEffectImageTarget(
  plan: SoundEffectImageRecoveryPlan,
  previous: SoundEffectImageRecoveryPlan["pages"][number],
  stored: MangaPage,
  erased?: string | readonly string[],
) {
  const target = {
    ...previous,
    revision: createPageRevision(stored),
    erasedBlockIds: [...previous.erasedBlockIds],
  };
  const blocks = new Map(stored.blocks.map((block) => [block.id, block]));
  target.reading = {
    ...target.reading,
    regions: target.reading.regions.map((region) => {
      const block = blocks.get(region.id);
      return block
        ? {
            ...region,
            sourceBbox: block.bbox,
            renderBbox: block.renderBbox ?? block.bbox,
          }
        : region;
    }),
  };
  for (const id of typeof erased === "string" ? [erased] : (erased ?? [])) {
    if (target.blockIds.includes(id) && !target.erasedBlockIds.includes(id))
      target.erasedBlockIds.push(id);
  }
  // A cancellation after the last accepted candidate must not requeue this page.
  if (plan.ideogramLettering && !erased && !target.error)
    target.completed =
      countPendingSoundEffectLetters(stored, target.blockIds) === 0;
  return target;
}

/** A saved SFX position may change between erasure and an explicit lettering retry.
 * Reconstruct only the old display coordinates and the two defaults emitted by
 * review and editor saves. Every other field must still match the saved revision. */
export function matchesMovedSoundEffectRevision(
  plan: SoundEffectImageRecoveryPlan,
  target: SoundEffectImageRecoveryPlan["pages"][number],
  page: MangaPage,
  approvedRevision: string | undefined,
): boolean {
  if (
    !plan.ideogramLettering ||
    !plan.eraseOriginal ||
    target.completed ||
    !target.blockIds.length ||
    target.erasedBlockIds.length !== target.blockIds.length ||
    !target.blockIds.every((id) => target.erasedBlockIds.includes(id)) ||
    page.id !== target.pageId ||
    approvedRevision !== createSoundEffectReviewPageRevision(page)
  )
    return false;
  const previous = new Map<string, BBox>();
  for (const id of target.blockIds) {
    const block = page.blocks.find((item) => item.id === id);
    const region = target.reading.regions.find((item) => item.id === id);
    const box = reviewedLetteringPosition(block, region);
    if (!box) return false;
    previous.set(id, box);
  }
  return ([undefined, "normalized_1000"] as const).some((renderBboxSpace) => {
    const blocks = page.blocks.map((block) => {
      const renderBbox = previous.get(block.id);
      return renderBbox ? { ...block, renderBbox, renderBboxSpace } : block;
    });
    return createPageRevision({ ...page, blocks }) === target.revision;
  });
}

function reviewedLetteringPosition(
  block: TranslationBlock | undefined,
  region: CodexPageRegion | undefined,
): BBox | undefined {
  if (!block || !region) return;
  const box = block.renderBbox;
  const reviewed = region.renderBbox;
  if (
    !matchesReviewedSoundEffect(block, region) ||
    block.generatedLettering ||
    block.imageGenerationBlocked ||
    block.renderBboxSpace !== "normalized_1000" ||
    !box ||
    !reviewed ||
    box.w !== reviewed.w ||
    box.h !== reviewed.h ||
    ![box.x, box.y, reviewed.x, reviewed.y].every(Number.isFinite)
  )
    return;
  return { ...box, x: reviewed.x, y: reviewed.y };
}

function matchesReviewedSoundEffect(
  block: TranslationBlock,
  region: CodexPageRegion,
): boolean {
  const source = region.sourceBbox;
  return (
    block.textRole === "sound" &&
    region.role === "sound" &&
    region.action === "image" &&
    block.bboxSpace === "normalized_1000" &&
    block.sourceText === region.sourceText &&
    block.translatedText === region.translatedText &&
    !!source &&
    block.bbox.x === source.x &&
    block.bbox.y === source.y &&
    block.bbox.w === source.w &&
    block.bbox.h === source.h
  );
}

export async function getSoundEffectImageRecovery(
  chapterId: string,
): Promise<SoundEffectImageRecovery | null> {
  const chapter = await openChapter(chapterId);
  const { chapterDir } = await getRunPaths(chapterId, "recovery-list");
  const root = join(chapterDir, "runs");
  const entries = await readdir(root, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const runs = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && UUID.test(entry.name))
      .map(async (entry) => ({
        id: entry.name,
        time: (await stat(join(root, entry.name))).mtimeMs,
      })),
  );
  for (const run of runs.sort((a, b) => b.time - a.time)) {
    const plan = await loadSoundEffectImageRecovery(chapter, run.id);
    if (!plan) continue;
    const pending = plan.pages.filter((page) => !page.completed);
    if (!pending.length) continue;
    return {
      runId: plan.runId,
      chapterId,
      eraseOriginal: plan.eraseOriginal,
      output: plan.output,
      ...(plan.ideogramLettering && {
        ideogramLettering: plan.ideogramLettering,
      }),
      blockCount: pending.reduce((sum, target) => {
        if (!plan.ideogramLettering) return sum + target.blockIds.length;
        const page = chapter.pages.find((item) => item.id === target.pageId);
        return sum + countPendingSoundEffectLetters(page, target.blockIds);
      }, 0),
      targets: pending.flatMap((target) => {
        const page = chapter.pages.find((page) => page.id === target.pageId);
        return page
          ? [
              {
                pageId: page.id,
                pageRevision: createSoundEffectReviewPageRevision(page),
              },
            ]
          : [];
      }),
    };
  }
  return null;
}

/** Older runs already stored approved text/boxes in resolved SFX blocks. Never retranslate them. */
async function legacySoundEffectImageRecovery(
  chapter: ChapterSnapshot,
  runId: string,
  directory: string,
): Promise<SoundEffectImageRecoveryPlan | null> {
  const pages = chapter.pages.flatMap((page) => {
    const blocks = page.blocks.filter(
      (block) =>
        block.id.includes(`-${runId}-sfx-`) &&
        !block.generatedLettering &&
        !block.imageGenerationBlocked,
    );
    return blocks.length
      ? [
          {
            pageId: page.id,
            revision: createPageRevision(page),
            blockIds: blocks.map((block) => block.id),
            reading: translatedPageReading({ ...page, blocks }, "image"),
            erasedBlockIds: [],
            completed: false,
          },
        ]
      : [];
  });
  if (!pages.length) return null;
  const imageRoot = join(directory, "codex-image");
  const imagePages = await readdir(imageRoot, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  let attempted = false;
  let eraseOriginal = false;
  for (const page of imagePages.filter((entry) => entry.isDirectory())) {
    for (const file of await readdir(join(imageRoot, page.name))) {
      if (!/^image-call-[\w-]+\.json$/.test(file)) continue;
      const call = await readJsonFile<{ purpose?: string }>(
        join(imageRoot, page.name, file),
      );
      attempted = true;
      eraseOriginal ||= call.purpose === "background";
    }
  }
  return attempted
    ? {
        version: 1,
        runId,
        chapterId: chapter.id,
        output: "image",
        eraseOriginal,
        pages,
      }
    : null;
}

function validRecoveryPage(
  page: SoundEffectImageRecoveryPlan["pages"][number],
  version: SoundEffectImageRecoveryPlan["version"],
): boolean {
  if (
    !page ||
    !validRecoveryIdentity(page, version) ||
    typeof page.completed !== "boolean" ||
    !Array.isArray(page.blockIds) ||
    !page.blockIds.every(
      (id) => typeof id === "string" && /^[\w-]+$/.test(id),
    ) ||
    new Set(page.blockIds).size !== page.blockIds.length ||
    !Array.isArray(page.erasedBlockIds) ||
    !page.erasedBlockIds.every((id) => page.blockIds.includes(id))
  )
    return false;
  const ids = page.reading.regions
    .filter((region) => region.action !== "keep")
    .map((region) => region.id);
  return (
    ids.length === page.blockIds.length &&
    new Set(ids).size === ids.length &&
    ids.every((id) => page.blockIds.includes(id))
  );
}

function validRecoveryIdentity(
  page: SoundEffectImageRecoveryPlan["pages"][number],
  version: SoundEffectImageRecoveryPlan["version"],
): boolean {
  return (
    typeof page.pageId === "string" &&
    /^page-v1:[a-f0-9]{16}$/.test(page.revision) &&
    Array.isArray(page.reading?.regions) &&
    page.reading.regions.every(
      (region) =>
        region &&
        (version === 1 ||
          region.action === "keep" ||
          region.action === "image"),
    )
  );
}

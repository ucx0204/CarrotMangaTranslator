import { hashStableValue } from "./blockFingerprint";
import { resolvePendingSoundEffectReviewRegions } from "./soundEffectReview";
import { workflowSoundEffectOptions } from "./pageWorkflowSettings";
import type { UiSettings } from "./settingsTypes";
import { verticalStripRevision } from "./verticalStrip";
import type { MangaPage, ChapterSnapshot } from "./libraryTypes";
import {
  type PageWorkflowPlan,
  type PageWorkflowIssue,
  type PageWorkflowRequest,
  type PageWorkflowPreflight,
} from "./pageWorkflowTypes";
import {
  PAGE_WORKFLOW_STAGES,
  workflowTranslates,
  type PageWorkflowStage,
} from "./pageWorkflowStages";

/** Keep the full issues for retry and diagnostics. The UI needs one short result. */
export function summarizePageWorkflowIssues(
  issues: readonly PageWorkflowIssue[],
) {
  const messages = new Set<string>();
  const pages = new Map<string, number>();
  for (const issue of issues) {
    if (issue.stage === "erase" && issue.pageId && issue.incompleteBlockCount) {
      pages.set(
        `${issue.chapterId}/${issue.pageId}`,
        issue.incompleteBlockCount,
      );
    } else if (issue.message.trim()) {
      messages.add(issue.message.trim());
    }
  }
  const summary: string[] = [];
  if (pages.size) {
    const blocks = [...pages.values()].reduce((sum, count) => sum + count, 0);
    const where = pages.size > 1 ? `${pages.size}개 페이지에서 ` : "";
    summary.push(`${where}원문 ${blocks}개를 지우지 못했습니다.`);
  }
  const visible = [...messages].slice(0, 2 - summary.length);
  const more = messages.size - visible.length;
  summary.push(...visible);
  if (more) summary.push(`외 ${more}건`);
  return summary.join(" · ");
}

function needsLocalImageModel(plan: PageWorkflowPlan, ui?: UiSettings) {
  const effects = workflowSoundEffectOptions(ui, plan);
  return (
    (plan.stages.includes("erase") && plan.erasureEngine !== "codex") ||
    (plan.stages.includes("sfx") &&
      (effects.lettering === "ideogram" || effects.inpaintAfterTranslation))
  );
}

/**
 * Local Gemma translation, local erasure and a persistent Hunyuan OCR server
 * own the model runtime. Hunyuan's server stays resident between pages, so
 * sharing only each page's inference lock would overlap model allocations.
 */
export function pageWorkflowNeedsExclusiveModel(
  request: Pick<PageWorkflowRequest, "plan">,
  settings:
    | { modelProvider?: string; ocr?: { pipeline?: string }; ui?: UiSettings }
    | null
    | undefined,
): boolean {
  const { plan } = request;
  return (
    (plan.stages.includes("ocr") && settings?.ocr?.pipeline === "hunyuan") ||
    (workflowTranslates(plan) &&
      (settings?.modelProvider ?? "gemma") === "gemma") ||
    needsLocalImageModel(plan, settings?.ui)
  );
}

/** Resuming uses frozen rules, but must never redirect the caller's targets. */
export function assertPageWorkflowResumeSelection(
  requested: PageWorkflowRequest["selection"],
  saved: PageWorkflowRequest["selection"],
): void {
  const targets = new Map(
    saved.map((item) => [item.chapterId, new Set(item.pageIds)]),
  );
  if (
    requested.length !== saved.length ||
    requested.some((item) => {
      const pages = targets.get(item.chapterId);
      return (
        !pages ||
        pages.size !== item.pageIds.length ||
        item.pageIds.some((id) => !pages.has(id))
      );
    })
  )
    throw new Error(
      "저장된 페이지 작업의 대상과 요청한 대상이 다릅니다. 현재 대상을 새 작업으로 실행하세요.",
    );
}

export function workflowRegionKey(
  page: MangaPage,
  block: MangaPage["blocks"][number],
): string {
  return hashStableValue([
    page.imagePath,
    page.width,
    page.height,
    block.bbox,
    block.bboxSpace,
  ]);
}

export function workflowStageKey(
  page: MangaPage,
  stage: PageWorkflowStage,
): string {
  const geometry = page.blocks.map((block) => [
    block.id,
    workflowRegionKey(page, block),
  ]);
  if (stage === "sfx")
    return hashStableValue([
      geometry,
      page.soundEffectReview,
      page.inpaintedImagePath,
      page.inpaintMaskPath,
      page.blocks.map((block) => block.textRole),
    ]);
  if (stage === "detect") {
    const revision =
      !geometry.length && verticalStripRevision(page.width, page.height);
    return hashStableValue(
      revision
        ? [page.imagePath, geometry, revision]
        : [page.imagePath, geometry],
    );
  }
  if (stage === "erase")
    return hashStableValue([
      geometry,
      page.blocks.map((b) => b.inpaintExcluded),
      page.inpaintedImagePath,
      page.erasedWorkflowRegions,
    ]);
  if (stage === "ocr" || stage === "source-rules")
    return hashStableValue([geometry, page.blocks.map((b) => b.sourceText)]);
  if (stage === "translate" || stage === "translation-rules")
    return hashStableValue([
      geometry,
      page.blockOrder,
      page.blocks.map((b) => [b.sourceText, b.translatedText]),
    ]);
  return hashStableValue([
    geometry,
    page.blocks,
    stage === "layout" ? page.inpaintedImagePath : undefined,
  ]);
}

function automaticBackground(page: MangaPage) {
  if (hasCustomRegions(page)) return false;
  return (
    !!page.inpaintedImagePath &&
    !!page.inpaintMaskPath &&
    page.maskProvenance === "actual-mask" &&
    !page.translationCheckpoint &&
    !page.translationCompletion &&
    page.blocks.length > 0 &&
    page.blocks.every((block) => {
      const key = workflowRegionKey(page, block);
      return (
        !block.inpaintExcluded &&
        !block.generatedLettering &&
        block.bubbleLayout?.origin !== "manual" &&
        block.workflowOrigin?.geometryKey === key &&
        page.erasedWorkflowRegions?.[block.id] === key
      );
    })
  );
}

function hasCustomRegions(page: MangaPage) {
  const review = page.soundEffectReview;
  return (
    review &&
    (review.manualRegions.length ||
      review.resolvedRegions.length ||
      review.regionOverrides.length)
  );
}

// An explicit full redo needs the strokes that disappeared in the first pass.
// Verify both ends of the previous operation. A different output (retouch),
// pre-existing work on the input, or a partial selection keeps the working copy.
export function workflowErasureSource(page: MangaPage, plan: PageWorkflowPlan) {
  const previous = page.pageWorkflow?.steps.erase;
  if (
    plan.erasureEngine !== "local" ||
    !plan.overwrite.includes("erase") ||
    !previous ||
    !automaticBackground(page) ||
    previous.outputKey !== workflowStageKey(page, "erase")
  )
    return page;
  const source = {
    ...page,
    inpaintedImagePath: undefined,
    inpaintMaskPath: undefined,
    maskProvenance: undefined,
    erasedWorkflowRegions: undefined,
  };
  return previous.inputKey === workflowStageKey(source, "erase")
    ? source
    : page;
}

export function workflowTargetBlocks(
  page: MangaPage,
  stage: PageWorkflowStage,
  plan: PageWorkflowPlan,
) {
  const overwrite = plan.overwrite.includes(stage);
  if (stage === "ocr")
    return page.blocks.filter((block) => overwrite || !block.sourceText.trim());
  if (stage === "translate")
    return page.blocks.filter(
      (block) =>
        Boolean(block.sourceText.trim()) &&
        (overwrite || !block.translatedText.trim()),
    );
  if (stage === "erase")
    return page.blocks.filter(
      (block) =>
        !block.inpaintExcluded &&
        (overwrite ||
          !page.inpaintedImagePath ||
          page.erasedWorkflowRegions?.[block.id] !==
            workflowRegionKey(page, block)),
    );
  if (stage === "layout")
    return page.blocks.filter((block) => overwrite || !block.bubbleLayout);
  if (stage === "typography")
    return page.blocks.filter((block) => {
      const fields = workflowTypographyFields(block, plan);
      return fields.font || fields.size;
    });
  return page.blocks;
}

export function workflowTypographyFields(
  block: MangaPage["blocks"][number],
  plan: PageWorkflowPlan,
) {
  const overwrite = plan.overwrite.includes("typography");
  const origin = block.workflowOrigin;
  return {
    font:
      plan.autoFont &&
      (overwrite ||
        !block.fontFamily ||
        Boolean(
          origin &&
          !origin.fontApplied &&
          block.fontFamily === origin.initialFontFamily,
        )),
    size:
      plan.autoSize &&
      (overwrite ||
        Boolean(
          origin &&
          !origin.sizeApplied &&
          block.fontSizeIntent !== "manual" &&
          block.fontSizePx === origin.initialFontSize,
        )),
  };
}

export function preflightPageWorkflow(
  request: PageWorkflowRequest,
  chapters: ChapterSnapshot[],
): PageWorkflowPreflight {
  const result: PageWorkflowPreflight = {
    issues: [],
    counts: [],
    pageCount: 0,
  };
  const pages = collectWorkflowPages(request, chapters, result);
  result.pageCount = pages.length;
  for (const stage of PAGE_WORKFLOW_STAGES.filter((id) =>
    request.plan.stages.includes(id),
  )) {
    const count = { stage, process: 0, preserve: 0, empty: 0 };
    for (const target of pages) {
      const issue = workflowPrerequisiteIssue(target.page, stage, request.plan);
      if (issue)
        result.issues.push({
          chapterId: target.chapterId,
          pageId: target.page.id,
          stage,
          message: issue,
        });
      count[workflowPageDisposition(target.page, stage, request.plan)] += 1;
    }
    result.counts.push(count);
  }
  return result;
}

function workflowPrerequisiteIssue(
  page: MangaPage,
  stage: PageWorkflowStage,
  plan: PageWorkflowPlan,
): string | undefined {
  if (stage === "detect" || stage === "sfx") return;
  const willDetect = plan.stages.includes("detect");
  if (
    !page.blocks.length &&
    !plan.overwrite.includes("detect") &&
    page.pageWorkflow?.emptyDetectionKey === workflowStageKey(page, "detect")
  )
    return;
  if (page.blocks.length === 0 && !willDetect)
    return "블록이 없습니다. 블록 검출을 선택하거나 이 페이지를 제외하세요.";
  return workflowTextPrerequisite(page, stage, plan, willDetect);
}

function missingWorkflowTranslation(
  page: MangaPage,
  plan: PageWorkflowPlan,
  willDetect: boolean,
) {
  return (
    (willDetect &&
      (!page.blocks.length || plan.overwrite.includes("detect"))) ||
    workflowTargetBlocks(page, "layout", plan).some(
      (block) => !block.translatedText.trim(),
    )
  );
}

function collectWorkflowPages(
  request: PageWorkflowRequest,
  chapters: ChapterSnapshot[],
  result: PageWorkflowPreflight,
) {
  const pages: Array<{ chapterId: string; page: MangaPage }> = [];
  for (const selection of request.selection) {
    const chapter = chapters.find((item) => item.id === selection.chapterId);
    for (const pageId of new Set(selection.pageIds)) {
      const page = chapter?.pages.find((item) => item.id === pageId);
      if (page) pages.push({ chapterId: selection.chapterId, page });
      else
        result.issues.push({
          chapterId: selection.chapterId,
          pageId,
          message: "페이지를 찾지 못했습니다.",
        });
    }
  }

  return pages;
}

function workflowExpectsEffects(page: MangaPage, plan: PageWorkflowPlan) {
  return (
    (plan.stages.includes("detect") &&
      (!page.blocks.length || plan.overwrite.includes("detect"))) ||
    resolvePendingSoundEffectReviewRegions(page.soundEffectReview, page.blocks)
      .length > 0
  );
}

function workflowPageDisposition(
  page: MangaPage,
  stage: PageWorkflowStage,
  plan: PageWorkflowPlan,
): "empty" | "preserve" | "process" {
  if (stage === "sfx")
    return workflowExpectsEffects(page, plan) ? "process" : "empty";
  if (
    !page.blocks.length &&
    page.pageWorkflow?.emptyDetectionKey === workflowStageKey(page, "detect") &&
    !plan.overwrite.includes("detect")
  )
    return "empty";
  if (stage === "detect")
    return page.blocks.length > 0 && !plan.overwrite.includes(stage)
      ? "preserve"
      : "process";
  return page.blocks.length > 0 &&
    workflowTargetBlocks(page, stage, plan).length === 0
    ? "preserve"
    : "process";
}

function missingWorkflowSource(
  page: MangaPage,
  plan: PageWorkflowPlan,
  willDetect: boolean,
) {
  if (willDetect && (!page.blocks.length || plan.overwrite.includes("detect")))
    return true;
  return page.blocks.some(
    (block) =>
      !block.sourceText.trim() &&
      (plan.overwrite.includes("translate") || !block.translatedText.trim()),
  );
}

function workflowTextPrerequisite(
  page: MangaPage,
  stage: PageWorkflowStage,
  plan: PageWorkflowPlan,
  willDetect: boolean,
) {
  if (
    stage === "layout" &&
    !plan.stages.includes("translate") &&
    missingWorkflowTranslation(page, plan, willDetect)
  )
    return "번역문이 없습니다. 번역 또는 번역문 입력이 필요합니다.";
  if (stage !== "translate") return;
  if (plan.stages.includes("ocr")) return;
  if (missingWorkflowSource(page, plan, willDetect))
    return "번역할 원문이 없습니다. 원문 읽기 또는 원문 입력이 필요합니다.";
}

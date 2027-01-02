import type { StartSoundEffectTranslationRequest } from "../../shared/analysisTypes";
import type { AnalysisJobState } from "./translationJobRunners";
import type {
  SoundEffectTranslationJobState,
  TranslationJobContext,
} from "./translationJobTypes";
import type { InpaintingJobContext } from "./inpaintingJobTypes";
import type { InpaintingJobState } from "./inpaintingJobPageTypes";
import type { InpaintingJobRuntime } from "./inpaintingJobRuntime";
import { createAnalysisJobEventTimer, emitJobEvent } from "./jobEvents";
import {
  jobScopeChapter,
  type JobPageScope,
  type JobPageStep,
} from "../../shared/jobPageScope";
import type { ChapterSnapshot } from "../../shared/libraryTypes";
import type { JobEvent } from "../../shared/jobTypes";
import { isLogOnlyEvent, isTerminalJobStatus } from "../../shared/jobContracts";

type Stage = "erase" | "translate" | "sfx";
type Target = { chapter: ChapterSnapshot; pageIds: string[] };

/** Resolve positions once from stored order, then drop the chapter snapshots.
 * Progress indices refer to the selected pages, not the chapter as a whole. */
function createJobScopeReporter(stage: Stage, getTargets: () => Target[]) {
  let initial: JobPageScope | undefined;
  let positions: JobPageStep[] | undefined;
  return (event: JobEvent): JobEvent => {
    if (isLogOnlyEvent(event)) return event;
    if (!positions) {
      const targets = getTargets();
      if (!targets.length) return event;
      const chapters = targets.map(({ chapter, pageIds }) =>
        jobScopeChapter(chapter, pageIds),
      );
      initial = {
        workId: targets[0].chapter.workId,
        chapters,
        stages: [stage],
      };
      positions = chapters.flatMap(({ id, total, pages }) =>
        Array.from({ length: pages?.length ?? total }, (_, i) => ({
          stage,
          chapterId: id,
          page: pages?.[i] ?? i + 1,
        })),
      );
    }
    const start = initial;
    initial = undefined;
    const step = event.pageStep ?? pageStepForEvent(event, stage, positions);
    if (!step && !start) return event;
    return {
      ...event,
      ...(start ? { pageScope: start } : {}),
      ...(step ? { pageStep: step } : {}),
    };
  };
}

function pageStepForEvent(
  event: JobEvent,
  stage: Stage,
  positions: JobPageStep[],
): JobPageStep | undefined {
  if (
    event.pageIndex === undefined ||
    event.pageTotal !== positions.length ||
    isTerminalJobStatus(event.status)
  )
    return;
  if (stage === "sfx") return;
  const position = positions[event.pageIndex - 1];
  if (!position) return;
  if (event.phase === "page_skipped") return { ...position, outcome: "failed" };
  if (event.phase === "page_done") return { ...position, outcome: "saved" };
  return position;
}

export function createRegionReporter(
  context: TranslationJobContext,
  regionRequestId?: string,
) {
  const time = createAnalysisJobEventTimer();
  return (event: JobEvent) =>
    emitJobEvent(
      context.jobs,
      context.getMainWindow(),
      time(regionRequestId ? { ...event, regionRequestId } : event),
    );
}

export function createAnalysisReporter(
  context: TranslationJobContext,
  state: AnalysisJobState,
) {
  const time = createAnalysisJobEventTimer();
  const report = createJobScopeReporter("translate", () =>
    state.resolved
      ? [
          {
            chapter: state.resolved.chapter,
            pageIds: state.resolved.pages.map((page) => page.id),
          },
        ]
      : [],
  );
  return (event: JobEvent) =>
    emitJobEvent(
      context.jobs,
      context.getMainWindow(),
      report(
        time({
          ...event,
          ...(state.targetSnapshots?.length
            ? { targets: state.targetSnapshots }
            : {}),
        }),
      ),
    );
}

export function createErasureReporter(
  context: InpaintingJobContext,
  state: InpaintingJobState,
  runtime: InpaintingJobRuntime,
) {
  const report = createJobScopeReporter("erase", () =>
    [...state.targetPageIds].flatMap(([chapterId, ids]) => {
      const chapter = state.chapters.get(chapterId);
      return chapter ? [{ chapter, pageIds: [...ids] }] : [];
    }),
  );
  return (event: JobEvent) =>
    runtime.emitEvent(
      context.jobs,
      context.getMainWindow(),
      report({
        ...event,
        ...(state.targetSnapshots.length
          ? { targets: state.targetSnapshots }
          : {}),
      }),
    );
}

export function createSoundEffectReporter(
  context: TranslationJobContext,
  state: SoundEffectTranslationJobState,
  request: StartSoundEffectTranslationRequest,
) {
  const time = createAnalysisJobEventTimer();
  const report = createJobScopeReporter("sfx", () =>
    state.chapter
      ? [
          {
            chapter: state.chapter,
            pageIds: request.targets.map((target) => target.pageId),
          },
        ]
      : [],
  );
  return (event: JobEvent) => {
    const next = report(time(event));
    if (
      next.pageScope &&
      (request.ideogramLettering ||
        (request.codexTypesetting &&
          request.codexTypesetting.sfxRendering !== "font"))
    )
      next.pageScope = {
        ...next.pageScope,
        lettering: request.ideogramLettering ? "ideogram" : "codex",
        reviewBeforeGeneration: !request.resumeImageRunId,
      };
    emitJobEvent(context.jobs, context.getMainWindow(), next);
  };
}

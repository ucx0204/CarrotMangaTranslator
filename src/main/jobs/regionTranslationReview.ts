import {
  confirmPageRegions,
  editableRegionPage,
} from "../codexImageRegionPlanning";
import type { RegionAnalysisRequest } from "../../shared/analysisTypes";
import type { JobEvent } from "../../shared/jobTypes";
import type {
  ConfirmRegionTranslationRequest,
  RegionTextReview,
} from "../../shared/regionTextReview";
import {
  confirmRegionTranslationSchema,
  regionTextReviewSchema,
} from "../../shared/regionTextReview";
import type { CodexPageReading } from "../../shared/codexTypesettingTypes";
import { applyRegionTextReview } from "../application/regionTextReview";
import type { MangaPage } from "../../shared/libraryTypes";
import {
  applyReviewedRegions,
  translatedPageReading,
} from "../codexImageEditing";
import { readingEditProtection } from "../regionEditProtection";

type Pending = {
  sessionId: string;
  reading: CodexPageReading;
  resolve: (reading: CodexPageReading) => void;
};
const pending = new Map<string, Pending>();

export async function waitForRegionTextReview(options: {
  jobId: string;
  sessionId: string;
  reading: CodexPageReading;
  signal: AbortSignal;
  show: (review: RegionTextReview) => void;
}): Promise<CodexPageReading> {
  const { jobId, sessionId, reading, signal } = options;
  signal.throwIfAborted();
  const regions = reading.regions.filter((region) => region.action !== "keep");
  if (!regions.length)
    throw new Error("선택 영역에서 번역할 글자를 찾지 못했습니다.");
  if (pending.has(jobId)) throw new Error("이미 번역문을 확인하고 있습니다.");
  let cancel!: () => void;
  try {
    return await new Promise<CodexPageReading>((resolve, reject) => {
      cancel = () => reject(signal.reason);
      pending.set(jobId, { sessionId, reading, resolve });
      signal.addEventListener("abort", cancel, { once: true });
      // Fail before waiting if the event cannot cross the IPC boundary.
      options.show(
        regionTextReviewSchema.parse({
          sessionId,
          regions: regions.map(
            ({ id, sourceText, translatedText, sourceBbox, styleGroupId }) => ({
              id,
              sourceText,
              translatedText,
              sourceBbox,
              styleGroupId,
            }),
          ),
        }),
      );
    });
  } finally {
    pending.delete(jobId);
    signal.removeEventListener("abort", cancel);
  }
}

export function confirmRegionTranslation(
  input: ConfirmRegionTranslationRequest,
): boolean {
  const request = confirmRegionTranslationSchema.parse(input);
  const review = pending.get(request.jobId);
  if (!review || review.sessionId !== request.sessionId)
    throw new Error("번역문 확인이 만료되었습니다. 영역을 다시 선택해 주세요.");
  review.resolve(applyRegionTextReview(review.reading, request));
  pending.delete(request.jobId);
  return true;
}
export function regionReadingReview(
  request: Pick<RegionAnalysisRequest, "textReviewSessionId">,
  id: string,
  signal: AbortSignal,
  emit: (event: JobEvent) => void,
) {
  const sessionId = request.textReviewSessionId;
  if (!sessionId) return undefined;
  return (reading: Parameters<typeof waitForRegionTextReview>[0]["reading"]) =>
    waitForRegionTextReview({
      jobId: id,
      sessionId,
      reading,
      signal,
      show: (regionTextReview) =>
        emit({
          id,
          kind: "gemma-analysis",
          status: "running",
          phase: "model_requesting",
          progressText: "번역문 확인",
          codexProgress: {
            stage: "reading",
            step: "confirmText",
            completed: 0,
            total: 1,
            page: 1,
          },
          pageIndex: 1,
          pageTotal: 1,
          regionTextReview,
        }),
    });
}

/** Text-only jobs pause at the same boundary as image jobs, before any erasure or save. */
export async function reviewRegionText(
  page: MangaPage,
  job: {
    request: Pick<
      RegionAnalysisRequest,
      "textReviewSessionId" | "eraseOriginal"
    >;
    id: string;
    signal: AbortSignal;
    emit: (event: JobEvent) => void;
  },
  context?: Parameters<typeof confirmPageRegions>[3],
) {
  const { request, id, signal, emit } = job;
  const confirm = regionReadingReview(request, id, signal, emit);
  if (!confirm) return { page };
  const editable = editableRegionPage(page);
  const { page: reviewed, reading } = await confirmPageRegions(
    editable,
    translatedPageReading(editable, "text"),
    confirm,
    context,
  );
  signal.throwIfAborted();
  return {
    page: applyReviewedRegions(reviewed, reading),
    protectedMask: request.eraseOriginal
      ? readingEditProtection(reading, reviewed)
      : undefined,
  };
}

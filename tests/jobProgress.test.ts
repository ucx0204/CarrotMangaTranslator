import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import { formatElapsedDuration } from "../src/renderer/src/lib/appHelpers";
import { formatAppOperationProgress } from "../src/renderer/src/lib/appOperationPresentation";
import {
  formatJobEventLine,
  formatJobLabel,
  resolveProgressSnapshot,
} from "../src/renderer/src/lib/jobProgress";
import {
  formatBytes,
  formatModelBytes,
  summarizeWarnings,
} from "../src/renderer/src/lib/jobProgressFormatting";

const testTranslator = ((key: string) =>
  `translated:${key}`) as TFunction<"renderer">;

describe("job progress helpers", () => {
  it("reserves 100% for the end of a model transfer", () => {
    const progress = (progressBytes: number) =>
      resolveProgressSnapshot({
        status: "running",
        phase: "model_downloading",
        progressBytes,
        progressTotalBytes: 10_000,
      });
    expect(progress(9_999)).toMatchObject({ current: 99, total: 100 });
    expect(progress(10_000)).toMatchObject({ current: 100, total: 100 });
  });

  it("uses consistent decimal model sizes for testing and removal while preserving backup units", () => {
    expect(formatModelBytes(0)).toBe("0 B");
    expect(formatModelBytes(336_211_292, "ko")).toBe("336.21 MB");
    expect(formatModelBytes(17_990_843_296)).toBe("17.99 GB");
    const progress = (
      kind: "model-test" | "model-removal" | "environment-backup",
    ) =>
      formatAppOperationProgress(
        { kind, progressUnit: "bytes" },
        { current: 1_194_827_776, total: 17_990_843_296 },
        "en",
        String,
      );
    expect(progress("model-test")).toBe("1.19 GB / 17.99 GB");
    expect(progress("model-removal")).toBe("1.19 GB / 17.99 GB");
    expect(progress("environment-backup")).toBe("1.11 GB / 16.8 GB");
  });

  it("shows font analysis and clears the implied completed-page progress outside workflows", () => {
    const job = {
      status: "running" as const,
      phase: "font_matching_running" as const,
      progressText: "기본 방식으로 폰트 분석 중",
      progressCurrent: 19,
      progressTotal: 19,
    };
    expect(formatJobLabel(job)).toBe("기본 방식으로 폰트 분석 중");
    expect(formatJobLabel({ ...job, progressText: "" }, testTranslator)).toBe(
      "translated:job.phase.fontMatchingRunning",
    );
    expect(resolveProgressSnapshot(job)).toEqual({ mode: "indeterminate" });
    expect(
      formatJobLabel(
        { ...job, phase: "font_matching_downloading", progressText: "" },
        testTranslator,
      ),
    ).toBe("translated:job.phase.fontMatchingDownloading");
  });

  it("formats structured page progress into short Korean labels", () => {
    expect(
      formatJobEventLine({
        id: "job-1",
        kind: "gemma-analysis",
        status: "running",
        progressText: "raw",
        phase: "page_running",
        pageIndex: 3,
        pageTotal: 20,
        progressCurrent: 3,
        progressTotal: 20,
      }),
    ).toBe("3 / 20 페이지 번역 중");

    expect(
      formatJobLabel({
        status: "running",
        phase: "page_retry",
        pageIndex: 3,
        pageTotal: 20,
        attempt: 2,
        attemptTotal: 5,
      }),
    ).toBe("3 / 20 페이지 재시도 2 / 5");

    expect(
      formatJobLabel({
        status: "running",
        phase: "ocr_running",
        pageIndex: 3,
        pageTotal: 20,
      }),
    ).toBe("3 / 20 페이지 Paddle OCR 원문 읽는 중");

    expect(
      formatJobLabel({
        status: "running",
        phase: "ocr_running",
        ocrPipeline: "hayai",
        pageIndex: 3,
        pageTotal: 20,
      }),
    ).toBe("3 / 20 페이지 HayaiOCR 원문 읽는 중");

    expect(
      formatJobLabel({
        status: "starting",
        phase: "ocr_preparing",
        ocrPipeline: "hayai",
      }),
    ).toBe("HayaiOCR 준비 중");

    expect(
      formatJobLabel({
        status: "starting",
        phase: "ocr_downloading",
        ocrPipeline: "hayai",
      }),
    ).toBe("HayaiOCR 다운로드/설치 중");

    expect(
      formatJobLabel({
        status: "running",
        phase: "ocr_running",
        ocrPipeline: "hayai",
        progressText: "Paddle OCR 선분석 완료",
      }),
    ).toBe("HayaiOCR 원문 읽는 중");

    expect(
      formatJobLabel({
        status: "running",
        phase: "ocr_running",
        progressText: "Paddle OCR 선분석 완료",
      }),
    ).toBe("Paddle OCR 선분석 완료");

    expect(
      formatJobLabel({
        status: "running",
        phase: "model_requesting",
        pageIndex: 3,
        pageTotal: 20,
      }),
    ).toBe("3 / 20 페이지 AI 번역 요청 중");
  });

  it("keeps elapsed time out of work-center status records", () => {
    expect(
      formatJobEventLine({
        id: "job-1",
        kind: "gemma-analysis",
        status: "running",
        progressText: "raw",
        phase: "page_done",
        pageIndex: 3,
        pageTotal: 20,
        pageElapsedMs: 83_400,
      }),
    ).toBe("3 / 20 페이지 글자·폰트 맞춤 중");

    expect(
      formatJobEventLine({
        id: "job-1",
        kind: "gemma-analysis",
        status: "completed",
        progressText: "번역 완료",
        phase: "done",
        jobElapsedMs: 3_723_400,
      }),
    ).toBe("번역 완료");
    expect(formatElapsedDuration(420)).toBe("1초 미만");
    expect(formatElapsedDuration(45_200)).toBe("45초");
    expect(formatElapsedDuration(-1)).toBeNull();
    expect(formatElapsedDuration(Number.NaN)).toBeNull();

    expect(
      formatJobEventLine({
        id: "job-2",
        kind: "gemma-analysis",
        status: "running",
        progressText: "raw",
        phase: "page_done",
        pageIndex: 1,
        pageTotal: 1,
      }),
    ).toBe("1 / 1 페이지 글자·폰트 맞춤 중");
  });

  it("returns a clamped determinate progress snapshot", () => {
    expect(
      resolveProgressSnapshot({
        status: "running",
        progressCurrent: 21,
        progressTotal: 20,
      }),
    ).toEqual({
      mode: "determinate",
      current: 20,
      total: 20,
      ratio: 1,
    });

    expect(
      resolveProgressSnapshot({
        status: "running",
        progressMode: "determinate",
        progressPercent: 0.42,
      }),
    ).toEqual({
      mode: "determinate",
      current: 42,
      total: 100,
      ratio: 0.42,
    });
  });

  it("uses an indeterminate snapshot while the model is booting or downloading", () => {
    expect(
      formatJobLabel({
        status: "starting",
        phase: "booting",
        progressText: "Gemma 4 서버 시작 중",
      }),
    ).toBe("Gemma 4 서버 시작 중");
    expect(
      formatJobLabel({
        status: "starting",
        phase: "model_downloading",
        progressText: "모델 파일 다운로드 중",
      }),
    ).toBe("모델 파일 다운로드 중");

    expect(
      resolveProgressSnapshot({ status: "starting", phase: "booting" }),
    ).toEqual({
      mode: "indeterminate",
    });

    expect(
      resolveProgressSnapshot({
        status: "starting",
        phase: "model_downloading",
      }),
    ).toEqual({
      mode: "indeterminate",
    });
  });

  it("retains chapter progress through per-page setup but respects actual transfers and explicit waits", () => {
    const step = {
      status: "running",
      workflowProgress: { pageCount: 60, stageCount: 7 },
      progressCurrent: 27,
      progressTotal: 420,
    } as const;
    const progress = resolveProgressSnapshot({
      ...step,
      phase: "page_running",
    });
    expect(progress).toMatchObject({
      mode: "determinate",
      current: 27,
      total: 420,
    });
    const restart = { ...step, phase: "booting" as const };
    expect(resolveProgressSnapshot(restart)).toEqual(progress);
    for (const override of [
      { workflowProgress: undefined },
      { progressCurrent: 0 },
      { progressTotal: 0 },
      { progressMode: "indeterminate" as const },
      { phase: "font_matching_running" as const },
    ]) {
      expect(resolveProgressSnapshot({ ...restart, ...override })).toEqual({
        mode: "indeterminate",
      });
    }
    expect(
      resolveProgressSnapshot({
        ...step,
        phase: "model_downloading",
        progressBytes: 220,
        progressTotalBytes: 500,
      }),
    ).toMatchObject({ mode: "determinate", current: 44, total: 100 });
  });

  it("keeps explicit log-only install progress out of fake percent mode", () => {
    expect(
      resolveProgressSnapshot({
        status: "running",
        phase: "ocr_downloading",
        progressMode: "log-only",
        progressPercent: 0.5,
      }),
    ).toEqual({
      mode: "log-only",
    });
  });

  it("keeps the finalizing label unchanged", () => {
    expect(formatJobLabel({ status: "running", phase: "finalizing" })).toBe(
      "결과 정리 중",
    );
  });

  it("labels a partial terminal job without calling it completed", () => {
    expect(formatJobLabel({ status: "partial", phase: "partial" })).toBe(
      "작업 부분 완료",
    );
  });

  it("shows the exact settings field for token budget failures", () => {
    expect(
      formatJobLabel({
        status: "failed",
        phase: "failed",
        failureGuidance: "increase-max-output-tokens",
      }),
    ).toBe(
      "출력 한도에 도달해 모델 응답이 중간에 끊겼습니다. 설정 > 번역에서 ‘최대 출력 토큰’을 늘려 주세요.",
    );
    expect(
      formatJobLabel({
        status: "failed",
        phase: "failed",
        failureGuidance: "increase-work-context-budget",
      }),
    ).toContain("작품 정보 한도");
    expect(
      formatJobLabel({
        status: "failed",
        phase: "failed",
        failureGuidance: "increase-context-length",
      }),
    ).toContain("VRAM");
  });

  it("preserves detailed event text while allowing locale refreshes to discard it", () => {
    const job = {
      status: "running" as const,
      phase: "finalizing" as const,
      progressText: "Exporting page 2 / 4",
    };

    expect(
      formatJobEventLine(
        { id: "job-1", kind: "inpainting", ...job },
        testTranslator,
      ),
    ).toBe("Exporting page 2 / 4");
    expect(
      formatJobLabel(job, testTranslator, {
        preserveUnknownProgressText: false,
      }),
    ).toBe("translated:job.phase.finalizing");
  });

  it("summarizes warnings into a short user-facing sentence", () => {
    expect(
      summarizeWarnings([
        "001.png: 5회 재시도 후 실패하여 이 페이지는 건너뜁니다. 마지막 오류: timeout",
        "002.png: 불확실한 OCR 조각이 2개 있습니다.",
      ]),
    ).toBe("일부 페이지를 건너뛰었고 OCR 확인이 필요한 블록도 있습니다.");

    expect(summarizeWarnings([])).toBeNull();
    expect(summarizeWarnings(["page_skipped: 001.png"])).toContain("건너뛰고");
    expect(summarizeWarnings(["uncertain_ocr: 002.png"])).toContain("OCR 확인");
    expect(summarizeWarnings(["generic warning"])).toContain("작업은 계속");
  });

  it("formats byte progress across invalid, small, and scaled values", () => {
    expect(formatBytes(Number.NaN)).toBeNull();
    expect(formatBytes(-1)).toBeNull();
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.00 KB");
    expect(formatBytes(12 * 1024)).toBe("12.0 KB");
    expect(formatBytes(128 * 1024)).toBe("128 KB");
    expect(formatBytes(1.5 * 1024 ** 3, "en-US")).toBe("1.50 GB");
  });

  it("honors explicit indeterminate and empty determinate progress", () => {
    expect(
      resolveProgressSnapshot({
        status: "running",
        progressMode: "indeterminate",
      }),
    ).toEqual({ mode: "indeterminate" });
    expect(
      resolveProgressSnapshot({
        status: "running",
        progressMode: "determinate",
      }),
    ).toBeNull();
    expect(
      resolveProgressSnapshot({
        status: "running",
        progressPercent: -0.5,
      }),
    ).toEqual({ mode: "determinate", current: 0, total: 100, ratio: 0 });
  });
});

import type { JobPhase } from "../../../shared/jobTypes";
import type { TFunction } from "i18next";
import { translate } from "./appHelpers";

export function formatBytes(
  bytes: number | null | undefined,
  locale?: string,
): string | null {
  return formatScaledBytes(bytes, locale, 1024);
}

/** Model download totals, transfers and disk usage share decimal GB. */
export function formatModelBytes(
  bytes: number | null | undefined,
  locale?: string,
): string | null {
  return formatScaledBytes(bytes, locale, 1000);
}

function formatScaledBytes(
  bytes: number | null | undefined,
  locale: string | undefined,
  base: 1000 | 1024,
): string | null {
  if (!Number.isFinite(bytes) || (bytes ?? 0) < 0) {
    return null;
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes ?? 0;
  let unitIndex = 0;
  while (value >= base && unitIndex < units.length - 1) {
    value /= base;
    unitIndex += 1;
  }
  const precision = base === 1000 || value < 10 ? 2 : value < 100 ? 1 : 0;
  const digits = unitIndex === 0 ? 0 : precision;
  const formatted = locale
    ? new Intl.NumberFormat(locale, {
        maximumFractionDigits: digits,
        minimumFractionDigits: digits,
      }).format(value)
    : value.toFixed(digits);
  return `${formatted} ${units[unitIndex]}`;
}

export function summarizeWarnings(
  warnings: string[],
  t?: TFunction<"renderer">,
): string | null {
  if (warnings.length === 0) {
    return null;
  }

  const skipped = warnings.filter(isSkippedPageWarning).length;
  const uncertain = warnings.filter(isUncertainOcrWarning).length;
  if (skipped > 0 && uncertain > 0) {
    return translate(
      t,
      "job.warnings.skippedAndUncertain",
      "일부 페이지를 건너뛰었고 OCR 확인이 필요한 블록도 있습니다.",
    );
  }
  if (skipped > 0) {
    return translate(
      t,
      "job.warnings.skipped",
      "일부 페이지는 건너뛰고 다음 페이지로 진행했습니다.",
    );
  }
  if (uncertain > 0) {
    return translate(
      t,
      "job.warnings.uncertain",
      "일부 블록은 OCR 확인이 더 필요합니다.",
    );
  }
  return translate(
    t,
    "job.warnings.generic",
    "중간 경고가 있었지만 작업은 계속 진행되었습니다.",
  );
}

function isSkippedPageWarning(warning: string): boolean {
  return warning.startsWith("page_skipped:") || warning.includes("건너뜁니다");
}

function isUncertainOcrWarning(warning: string): boolean {
  return (
    warning.startsWith("uncertain_ocr:") ||
    warning.includes("불확실한 OCR") ||
    warning.includes("정확히 읽지 못한 부분")
  );
}

export const PROGRESS_TEXT_FALLBACK_BY_PHASE: Partial<
  Record<JobPhase, { key: string; fallback: string }>
> = {
  booting: { key: "job.phase.booting", fallback: "모델 준비 중" },
  model_downloading: {
    key: "job.phase.modelDownloading",
    fallback: "모델 다운로드 중",
  },
  font_matching_downloading: {
    key: "job.phase.fontMatchingDownloading",
    fallback: "폰트 분석 모델 다운로드 중",
  },
  font_matching_running: {
    key: "job.phase.fontMatchingRunning",
    fallback: "폰트 분석 중",
  },
  inpainting_preparing: {
    key: "job.phase.inpaintingPreparing",
    fallback: "원문 지우기 준비 중",
  },
  finalizing: { key: "job.phase.finalizing", fallback: "결과 정리 중" },
  done: { key: "job.phase.done", fallback: "작업 완료" },
  partial: { key: "job.phase.partial", fallback: "작업 부분 완료" },
};

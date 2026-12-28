import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
/** @vitest-environment jsdom */

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusDockButton } from "../src/renderer/src/components/StatusDockButton";
import { appI18n, initializeAppI18n } from "../src/renderer/src/appI18n";
import { reduceJobEventBatch } from "../src/renderer/src/hooks/jobEventState";
import { resolveProgressSnapshot } from "../src/renderer/src/lib/jobProgress";
import type { JobEvent, JobState } from "../src/shared/jobTypes";

beforeEach(() => {
  window.mangaApi = createTestMangaGatewayStub();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("install progress in the Work Center", () => {
  it.each([
    "model_downloading",
    "ocr_downloading",
    "font_matching_downloading",
  ] as const)(
    "shows %s instead of page counts and returns to the original page",
    async (phase) => {
      await initializeAppI18n("ko");
      const t = appI18n.getFixedT("ko", "renderer");
      const running: JobEvent = {
        id: "workflow",
        kind: "gemma-analysis",
        status: "running",
        phase: "model_requesting",
        progressText: "1화 · 원문 제거 · 001.jpg",
        progressCurrent: 176,
        progressTotal: 308,
        workflowProgress: { pageCount: 44, stageCount: 7 },
      };
      const current = (job: JobState) => (
        <StatusDockButton
          jobState={job}
          progressSnapshot={resolveProgressSnapshot(job)}
          showProgressBar
          statusLines={[]}
          onCancelJob={vi.fn()}
          onClear={vi.fn()}
        />
      );
      const transfer: JobEvent = {
        ...running,
        phase,
        progressText: "모델 다운로드 중",
        detail: "native/model.bin",
        progressBytes: 2_890_500_000,
        progressTotalBytes: 6_150_000_000,
      };
      const unknown = reduceJobEventBatch(
        running,
        [
          {
            ...transfer,
            progressTotalBytes: undefined,
            progressMode: "indeterminate",
          },
        ],
        t,
      );
      const view = render(current(unknown));
      fireEvent.click(screen.getByRole("button", { name: "작업 센터 열기" }));
      expect(
        screen.getByRole("progressbar").hasAttribute("aria-valuenow"),
      ).toBe(false);
      expect(screen.getByText("2.89 GB")).not.toBeNull();
      expect(screen.queryByText("진행 중")).toBeNull();
      expect(
        screen.getByRole("progressbar").getAttribute("aria-valuetext"),
      ).toBe("2.89 GB");
      const downloading = reduceJobEventBatch(
        unknown,
        [
          transfer,
          {
            ...running,
            progressMode: "log-only",
            installLogLine: "runtime diagnostic",
          },
        ],
        t,
      );
      view.rerender(current(downloading));
      expect(screen.getByText("47%")).not.toBeNull();
      expect(screen.getByText("2.89 GB / 6.15 GB")).not.toBeNull();
      expect(
        screen.getByRole("progressbar").getAttribute("aria-valuenow"),
      ).toBe("47");
      expect(
        screen.queryByText(/단계 작업|native\/model|runtime diagnostic/),
      ).toBeNull();
      const resumed = reduceJobEventBatch(downloading, [running], t);
      view.rerender(current(resumed));
      expect(resumed.detail).toBeUndefined();
      expect(screen.getByText("단계 작업 176 / 308")).not.toBeNull();
      expect(
        screen.getByRole("progressbar").getAttribute("aria-valuenow"),
      ).toBe("176");
      expect(screen.queryByText(/GB|다운로드/)).toBeNull();
    },
  );

  it("shows download bytes without a dialog or verbose install log", () => {
    const lines = Array.from(
      { length: 30 },
      (_, index) => `setup ${index + 1}`,
    );
    render(
      <StatusDockButton
        jobState={makeDownloadJob(lines)}
        progressSnapshot={{
          current: 5,
          mode: "determinate",
          ratio: 0.5,
          total: 10,
        }}
        showProgressBar
        statusLines={["모델을 내려받는 중"]}
        onCancelJob={vi.fn()}
        onClear={vi.fn()}
      />,
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "작업 센터 열기" }));
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "5",
    );
    expect(screen.getByText("5.24 MB / 10.49 MB")).not.toBeNull();
    expect(screen.queryByText("다운로드·설치 상세")).toBeNull();
    expect(screen.queryByText("setup 30")).toBeNull();
    expect(screen.getAllByText("모델 다운로드 중")).toHaveLength(1);
  });

  it("shows internet research stage, query, and credits in the same center", () => {
    render(
      <StatusDockButton
        jobState={{
          id: "research-1",
          kind: "internet-research",
          status: "running",
          progressText: "웹 근거 수집 중",
          research: {
            stage: "searching",
            query: "작품명 공식 캐릭터",
            creditsUsed: 2,
            creditLimit: 10,
          },
        }}
        progressSnapshot={{ mode: "indeterminate" }}
        showProgressBar
        statusLines={["자료 출처와 인용을 검토하는 중"]}
        onCancelJob={vi.fn()}
        onClear={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "작업 센터 열기" }));
    const center = screen.getByRole("region", { name: "작업 센터" });
    expect(within(center).getByText("조사 진행 상황")).not.toBeNull();
    expect(within(center).getByText("작품명 공식 캐릭터")).not.toBeNull();
    expect(within(center).getByText("크레딧 2 / 10")).not.toBeNull();
    expect(within(center).queryByText("웹 근거 수집 중")).toBeNull();
    expect(center.querySelector(".job-pill")).toBeNull();
    expect(center.querySelector(".progress-card")).toBeNull();
    expect(within(center).queryByText("상태 기록")).toBeNull();
    expect(
      within(center).queryByText("자료 출처와 인용을 검토하는 중"),
    ).toBeNull();
  });
});

function makeDownloadJob(installLogLines: string[]): JobState {
  return {
    id: "download-1",
    installLogLines,
    kind: "gemma-analysis",
    phase: "model_downloading",
    progressBytes: 5 * 1024 * 1024,
    progressTotalBytes: 10 * 1024 * 1024,
    progressText: "모델 다운로드 중",
    status: "running",
  };
}

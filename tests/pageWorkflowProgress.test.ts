import { pageWorkflowIpcContracts } from "../src/shared/ipcPageWorkflowContracts";
import { describe, expect, it } from "vitest";
import {
  createPageWorkflowProgress,
  emitWorkflowCompletion,
} from "../src/main/jobs/pageWorkflowProgress";
import type { JobEvent } from "../src/shared/jobTypes";
import { makePage, makeChapter } from "./helpers/workspacePointerFixtures";
import { summarizePageWorkflowIssues } from "../src/shared/pageWorkflowPolicy";

describe("page workflow progress ownership", () => {
  it("delivers a partial result with counted and uncounted failures over IPC", () => {
    const counted = {
      chapterId: "chapter",
      pageId: "18",
      stage: "erase",
      message: "missed",
      incompleteBlockCount: 1,
    };
    const uncounted = {
      ...counted,
      pageId: "31",
      message: "other",
      incompleteBlockCount: undefined,
    };
    const result = {
      runId: "10000000-1111-4111-8111-000000000123",
      status: "partial",
      chapters: [],
      issues: [counted, uncounted],
    };
    const schema = pageWorkflowIpcContracts.startPageWorkflow.result;
    expect(schema.parse(result)).toEqual(result);
    for (const incompleteBlockCount of [-1, 0, 1.5, "1"]) {
      expect(
        schema.safeParse({
          ...result,
          issues: [{ ...counted, incompleteBlockCount }],
        }).success,
      ).toBe(false);
    }
    expect(
      schema.safeParse({ ...result, issues: [{ ...counted, extra: true }] })
        .success,
    ).toBe(false);
  });

  it("reports distinct erasure regions instead of the first failed page", () => {
    const events: JobEvent[] = [];
    const first = {
      chapterId: "a",
      pageId: "1",
      stage: "erase" as const,
      message: "one",
      incompleteBlockCount: 1,
    };
    const issues = [
      first,
      first,
      { ...first, chapterId: "b", incompleteBlockCount: 2 },
    ];
    emitWorkflowCompletion(
      (e) => events.push(e),
      "run",
      { runId: "run", status: "partial", issues, chapters: [] },
      12,
    );
    expect(events[0].progressText).toBe(
      "2개 페이지에서 원문 3개를 지우지 못했습니다.",
    );
    expect(issues).toHaveLength(3);
    const text = (message: string) => ({ chapterId: "a", message });
    expect(
      summarizePageWorkflowIssues([
        first,
        text("OCR"),
        text(" OCR "),
        text("번역"),
      ]),
    ).toBe("원문 1개를 지우지 못했습니다. · OCR · 외 1건");
    expect(
      summarizePageWorkflowIssues([text(" "), text("오류"), text("오류")]),
    ).toBe("오류");
  });

  it.each(["cancelled", "failed", "partial", "completed"] as const)(
    "emits truthful %s progress",
    (status) => {
      const events: JobEvent[] = [];
      const last: JobEvent = {
        id: "run",
        kind: "gemma-analysis",
        status: "running",
        phase: "model_requesting",
        progressText: "requesting",
        progressCurrent: 12,
        progressTotal: 1062,
        pageIndex: 4,
        pageTotal: 100,
      };
      emitWorkflowCompletion(
        (event) => events.push(event),
        "run",
        { runId: "run", status, issues: [], chapters: [] },
        1062,
        last,
      );
      expect(events[0]).toMatchObject({
        status,
        phase: status === "completed" ? "done" : status,
        progressCurrent: status === "completed" ? 1062 : 12,
        progressTotal: 1062,
        pageIndex: 4,
      });
      if (status !== "completed")
        expect(events[0].progressText).not.toContain("완료");
    },
  );
  it("retains aggregate progress through nested requests, retries and finalization", () => {
    const events: JobEvent[] = [];
    const progress = createPageWorkflowProgress(
      "outer",
      { pageCount: 34, stageCount: 2 },
      (e) => events.push(e),
    );
    const page = makePage();
    progress.begin("translate", page, makeChapter(page));
    for (const phase of [
      "model_requesting",
      "page_retry",
      "finalizing",
    ] as const) {
      progress.emit({
        id: "inner",
        kind: "gemma-analysis",
        status: "running",
        phase,
        progressText: "OpenAI Codex 번역 요청 중",
        detail: "gpt-6-astra",
        progressCurrent: 1,
        progressTotal: 1,
        pageIndex: 1,
        pageTotal: 1,
        progressPercent: 1,
        progressMode: "determinate",
      });
      expect(events.at(-1)).toMatchObject({
        id: "outer",
        status: "running",
        phase,
        progressCurrent: 0,
        progressTotal: 68,
        detail: "gpt-6-astra",
        pageIndex: undefined,
        pageTotal: undefined,
        progressPercent: undefined,
      });
      expect(events.at(-1)?.progressText).toContain(page.name);
    }
    progress.settled("translate", page, makeChapter(page));
    progress.begin("translate", { ...page, id: "second" }, makeChapter(page));
    expect(events.at(-1)).toMatchObject({
      progressCurrent: 1,
      progressTotal: 68,
    });
  });
});

it("switches chapter and stage before preparation, without stale or duplicate page labels", () => {
  const events: JobEvent[] = [];
  const progress = createPageWorkflowProgress(
    "run",
    { pageCount: 232, stageCount: 7 },
    (e) => events.push(e),
  );
  const page = { ...makePage(), name: "022.jpg" };
  const chapter = { ...makeChapter(page), id: "chapter-2", title: "2화" };
  progress.begin("typography", page, chapter);
  progress.settled("typography", page, chapter);
  progress.prepare("erase", chapter);
  progress.emit({
    id: "inner",
    kind: "gemma-analysis",
    status: "running",
    phase: "inpainting_preparing",
    progressText: "021.jpg 분석 중",
  });
  expect(events.at(-1)).toMatchObject({
    progressText: "2화 · 원문 제거 · 021.jpg 분석 중",
    workflowProgress: { chapterId: "chapter-2" },
    progressCurrent: 1,
    progressTotal: 1624,
  });
  const third = { ...chapter, id: "chapter-3", title: "3화" };
  progress.begin("translate", page, third);
  progress.emit({
    id: "inner",
    kind: "gemma-analysis",
    status: "running",
    phase: "page_running",
    progressText: "022.jpg 분석 중",
  });
  expect(events.at(-1)).toMatchObject({
    progressText: "3화 · 번역 · 022.jpg 분석 중",
    workflowProgress: { chapterId: "chapter-3" },
  });
});

it("does not publish inner completion as a durable outer checkpoint", () => {
  const events: JobEvent[] = [];
  const progress = createPageWorkflowProgress(
    "run",
    { pageCount: 1, stageCount: 1 },
    (e) => events.push(e),
  );
  const page = makePage(),
    chapter = makeChapter(page);
  progress.begin("translate", page, chapter);
  for (const phase of [
    "page_done",
    "page_skipped",
    "inpainting_done",
  ] as const) {
    progress.emit({
      id: "inner",
      kind: "gemma-analysis",
      status: "running",
      phase,
      progressText: "inner result",
    });
    expect(events.at(-1)).toMatchObject({
      phase: "page_running",
      progressCurrent: 0,
    });
  }
  progress.settled("translate", page, chapter);
  expect(events.at(-1)).toMatchObject({
    phase: "page_done",
    progressCurrent: 1,
  });
});

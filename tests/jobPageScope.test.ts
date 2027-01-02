import { expect, it, vi } from "vitest";
import { ActiveJobStore } from "../src/main/jobs/activeJob";
import { createJobEventEmitter } from "../src/main/jobs/jobEvents";
import {
  createPageWorkflowProgress,
  workflowStartEvent,
} from "../src/main/jobs/pageWorkflowProgress";
import {
  jobScopeChapter,
  projectJobPageScope,
  type JobPageScope,
} from "../src/shared/jobPageScope";
import { JobEventSchema } from "../src/shared/ipcJobSchemas";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import type { JobEvent } from "../src/shared/jobTypes";
import { makeChapter, makePage } from "./helpers/workspacePointerFixtures";
import {
  completeWorkflowReceipt,
  workflowReceipt,
} from "../src/main/application/pageWorkflowReceipts";
import {
  ModelTaskQueue,
  describeModelTask,
} from "../src/renderer/src/hooks/modelTaskQueue";
import {
  chapterPageGroups,
  compactChapterRange,
  currentTaskScope,
  pageRanges,
  queuedScope,
  scopeTotals,
} from "../src/renderer/src/hooks/modelTaskScope";

function sample() {
  const pages = Array.from({ length: 11 }, (_, i) => ({
    ...makePage(),
    id: "page-" + (i + 1),
  }));
  const chapter = {
    ...makeChapter(pages[0]),
    pages,
    pageOrder: pages.map((p) => p.id),
  };
  const plan = createPageWorkflowPlan(["sfx", "translate"]);
  plan.soundEffects = {
    lettering: "codex",
    reviewBeforeGeneration: false,
    inpaintAfterTranslation: true,
    autoFontMatching: false,
  };
  const selection = [
    {
      chapterId: chapter.id,
      pageIds: ["page-2", "page-3", "page-7", "page-11"],
    },
  ];
  const run = { id: "workflow", request: { plan, selection } };
  return { pages, chapter, run };
}

it("counts prior saves before a resumed SFX batch, but never when a stage, page or setting changed", () => {
  const { pages, chapter, run } = sample();
  const keys = { translate: "translation", sfx: "images" };
  const { plan } = run.request;
  for (const i of [0, 1, 2, 6]) {
    const page = pages[i];
    const receipt = workflowReceipt({ runId: run.id, plan }, page);
    const translated = completeWorkflowReceipt(
      receipt,
      page,
      page,
      "translate",
      keys.translate,
    );
    pages[i] =
      i === 2
        ? translated
        : completeWorkflowReceipt(
            workflowReceipt({ runId: run.id, plan }, translated),
            translated,
            translated,
            "sfx",
            keys.sfx,
          );
  }
  pages[6] = { ...pages[6], inpaintedImagePath: "changed.png" };
  const prior = (options = keys) =>
    workflowStartEvent(run, [chapter], 4, options).pageScope?.chapters[0].done;
  expect(prior()).toEqual([2]);
  expect(prior({ ...keys, translate: "different" })).toBeUndefined();
  expect(prior({ ...keys, sfx: "different" })).toBeUndefined();
  run.request.plan.cumulative = !plan.cumulative;
  expect(prior()).toBeUndefined();
});

it("sends only checkpoints between the initial and final selections and keeps a reconnectable snapshot", () => {
  const { pages, chapter, run } = sample();
  const start = workflowStartEvent(run, [chapter], 4);
  const jobs = new ActiveJobStore();
  jobs.start({
    id: start.id,
    kind: start.kind,
    abortController: new AbortController(),
  });
  const sent: JobEvent[] = [];
  const writeLog = vi.fn();
  const send = createJobEventEmitter({
    writeLog,
    validateEvent(event) {
      JobEventSchema.parse(event);
    },
  });
  const emit = (event: JobEvent) =>
    send(
      jobs,
      {
        webContents: {
          send: (_, value) => sent.push(JobEventSchema.parse(value)),
        },
      },
      event,
    );
  emit(start);
  expect(sent[0].pageScope).toMatchObject({
    stages: ["translate", "sfx"],
    lettering: "codex",
    reviewBeforeGeneration: false,
    chapters: [{ id: chapter.id, total: 11, pages: [2, 3, 7, 11] }],
  });
  expect(JSON.stringify(sent[0].pageScope)).not.toContain("imagePath");
  const progress = createPageWorkflowProgress(
    run.id,
    { pageCount: 4, stageCount: 2 },
    emit,
  );
  progress.begin("translate", pages[1], chapter);
  progress.settled("translate", pages[1], chapter);
  progress.settled("translate", pages[2], chapter, {
    chapterId: chapter.id,
    pageId: pages[2].id,
    stage: "translate",
    message: "stopped",
  });
  progress.begin("translate", pages[6], chapter);
  const snapshot = () => jobs.get(run.id)?.lastEvent?.pageScope;
  expect(snapshot()).toMatchObject({
    active: { page: 7, stage: "translate" },
    stageDone: [2, 3],
    chapters: [{ failed: [3] }],
  });
  expect(snapshot()?.chapters[0].done).toBeUndefined();
  progress.prepare("sfx", chapter);
  progress.emit({
    id: run.id,
    kind: "sound-effect-translation",
    phase: "page_done",
    status: "running",
    progressText: "saved",
    pageStep: {
      stage: "sfx",
      chapterId: chapter.id,
      page: 2,
      outcome: "saved",
    },
  });
  progress.settled("sfx", pages[1], chapter);
  progress.settled("sfx", pages[2], chapter);
  progress.begin("sfx", pages[10], chapter);
  expect(snapshot()?.chapters[0]).toMatchObject({ done: [2], failed: [3] });
  expect(snapshot()?.active?.page).toBe(11);
  expect(sent.slice(1).every((event) => event.pageScope === undefined)).toBe(
    true,
  );
  expect(
    sent.reduce<JobPageScope | undefined>(projectJobPageScope, undefined),
  ).toEqual(snapshot());
  emit({
    id: start.id,
    kind: start.kind,
    status: "partial",
    phase: "partial",
    progressText: "partial",
  });
  expect(sent.at(-1)?.pageScope).toMatchObject({
    chapters: [{ done: [2], failed: [3] }],
  });
  expect(sent.at(-1)?.pageScope?.active).toBeUndefined();
  jobs.clearIfCurrent(run.id);
});

it("ignores unmatched positions and stages, and keeps real chapter order when the selection is sparse or reversed", () => {
  const { chapter, run } = sample();
  const event = workflowStartEvent(run, [chapter], 4);
  const scope = event.pageScope;
  expect(jobScopeChapter(chapter, chapter.pageOrder)).not.toHaveProperty(
    "pages",
  );
  expect(jobScopeChapter(chapter, ["page-11", "page-1"])).toMatchObject({
    pages: [11, 1],
  });
  const checkpoint: JobEvent = {
    id: "x",
    kind: "gemma-analysis",
    status: "running",
    progressText: "x",
  };
  for (const step of [
    { stage: "sfx", chapterId: "different", page: 7 },
    { stage: "sfx", chapterId: chapter.id, page: 6 },
    { stage: "erase", chapterId: chapter.id, page: 7 },
    { stage: "sfx", chapterId: chapter.id, page: 12 },
  ] as const) {
    expect(
      projectJobPageScope(scope, {
        ...checkpoint,
        pageStep: { ...step, outcome: "saved" },
      }),
    ).toBe(scope);
  }
  expect(
    JobEventSchema.safeParse({
      ...checkpoint,
      pageStep: { stage: "sfx", chapterId: chapter.id, page: 0 },
    }).success,
  ).toBe(false);
  expect(pageRanges([11, 9, 8, 7, 3, 4, 4, 5])).toBe("3–5, 7–9, 11");
  expect(
    compactChapterRange(
      ["4.1화", "4.2화"].map((title) => ({ id: title, title, total: 1 })),
    ),
  ).toBeUndefined();
  expect(
    compactChapterRange(
      ["2화", "4화"].map((title) => ({ id: title, title, total: 1 })),
    ),
  ).toBeUndefined();
});

it("keeps failed classic translation pages in scope when only successes enter erasure and ignores unrelated jobs", async () => {
  const { chapter, run } = sample();
  const work = {
    id: chapter.workId,
    title: "work",
    chapters: [{ ...chapter, pageCount: chapter.pages.length }],
    chapterOrder: [chapter.id],
    createdAt: chapter.createdAt,
    updatedAt: chapter.updatedAt,
  };
  const task = describeModelTask(
    {
      kind: "translation",
      request: {
        blockMode: "auto",
        workflowMode: "cumulative",
        eraseOriginalWorkflow: true,
        selection: run.request.selection.map((s) => ({
          ...s,
          mode: "page-set",
          restartPageIds: s.pageIds,
        })),
      },
    },
    chapter,
    { works: [work], workOrder: [work.id] },
  );
  if (!task) throw new Error("missing task");
  const queue = new ModelTaskQueue();
  const pass = jobScopeChapter(chapter, run.request.selection[0].pageIds);
  const translation: JobEvent = {
    id: "t",
    kind: "gemma-analysis",
    status: "partial",
    progressText: "partial",
    pageScope: {
      workId: chapter.workId,
      stages: ["translate"],
      chapters: [{ ...pass, done: [2, 7, 11], failed: [3] }],
    },
  };
  await queue.track(task, async () => {
    queue.recordResult({ ...translation, origin: "mcp" });
    expect(queue.snapshot().current).toBe(task);
    queue.recordResult(translation);
    const middle = queue.snapshot().current;
    if (!middle) throw new Error("missing entry");
    expect(scopeTotals(queuedScope(middle, false))).toEqual({
      total: 4,
      done: 0,
      remaining: 3,
      failed: 1,
    });
    queue.recordResult({
      id: "e",
      kind: "inpainting",
      status: "completed",
      progressText: "saved",
      pageScope: {
        workId: chapter.workId,
        stages: ["erase"],
        chapters: [{ ...pass, pages: [2, 7, 11], done: [2, 7, 11] }],
      },
    });
    const last = queue.snapshot().current;
    if (!last) throw new Error("missing entry");
    const scope = queuedScope(last, false);
    expect(scopeTotals(scope)).toEqual({
      total: 4,
      done: 3,
      remaining: 0,
      failed: 1,
    });
    expect(chapterPageGroups(scope, scope.chapters[0])).toEqual([
      ["done", [2, 7, 11]],
      ["failed", [3]],
    ]);
  });
  expect(queue.snapshot().current).toBeNull();
});

it("resolves a pending pass from stored ordinals, keeps prior errors and waits for the other chapter", async () => {
  const { chapter } = sample();
  const other = { ...chapter, id: "second", title: "2화" };
  const work = {
    id: chapter.workId,
    title: "work",
    chapters: [chapter, other].map((item) => ({
      ...item,
      pageCount: item.pages.length,
    })),
    chapterOrder: [chapter.id, other.id],
    createdAt: chapter.createdAt,
    updatedAt: chapter.updatedAt,
  };
  const entry = describeModelTask(
    {
      kind: "translation",
      request: {
        eraseOriginalWorkflow: true,
        blockMode: "auto",
        workflowMode: "standard",
        selection: work.chapterOrder.map((chapterId) => ({
          chapterId,
          mode: "pending",
        })),
      },
    },
    chapter,
    { works: [work], workOrder: [work.id] },
  );
  if (!entry) throw new Error("Missing task");
  const queue = new ModelTaskQueue();
  const pass = {
    ...jobScopeChapter(chapter, ["page-1", "page-4", "page-10"]),
    failed: [4],
  };
  const event: JobEvent = {
    id: "inner",
    kind: "gemma-analysis",
    status: "partial",
    progressText: "partial",
    pageScope: { workId: work.id, stages: ["translate"], chapters: [pass] },
  };
  const outer = { ...entry, id: "other-entry" };
  queue.add(entry);
  queue.add(entry);
  queue.add(outer);
  expect(queue.claim(outer)).toBe(false);
  expect(queue.claim(entry)).toBe(true);
  expect(queue.claim(outer)).toBe(false);
  queue.add(entry);
  queue.finish(outer);
  expect(queue.snapshot().current).toBe(entry);
  expect(queue.snapshot().waiting).toEqual([outer]);
  const controls = () => ({
    ...queue.snapshot(),
    busy: true,
    enqueue: () => false,
    move: queue.move,
    remove: () => {},
    togglePause: queue.togglePause,
  });
  await queue.track(outer, async () => {
    expect(queue.snapshot().current).toBe(entry);
  });
  queue.recordResult({ ...event, status: "running" });
  queue.recordResult({
    ...event,
    pageScope: { workId: work.id, stages: ["sfx"], chapters: [pass] },
  });
  expect(queue.snapshot().current).toBe(entry);
  const translating = currentTaskScope(
    {
      ...event,
      status: "running",
      pageScope: {
        workId: work.id,
        stages: ["translate"],
        chapters: [pass],
        stageDone: [1, 4],
        active: { stage: "translate", chapterId: chapter.id, page: 10 },
      },
    },
    controls(),
  );
  if (!translating) throw new Error("Missing live translation");
  expect(chapterPageGroups(translating, translating.chapters[0])).toEqual([
    ["processed", [1]],
    ["running", [10]],
    ["failed", [4]],
  ]);
  expect(
    chapterPageGroups(translating, translating.chapters[1]),
  ).toBeUndefined();
  queue.recordResult(event);
  const erasing: JobEvent = {
    ...event,
    status: "running",
    kind: "inpainting",
    pageScope: {
      workId: work.id,
      stages: ["erase"],
      chapters: [{ ...pass, pages: [1, 10], failed: [], done: [1] }],
      active: { chapterId: chapter.id, page: 10, stage: "erase" },
    },
  };
  const scope = currentTaskScope(erasing, controls());
  if (!scope) throw new Error("Missing scope");
  expect(scopeTotals(scope)).toEqual({
    total: undefined,
    done: 1,
    failed: 1,
    remaining: undefined,
  });
  expect(chapterPageGroups(scope, scope.chapters[0])).toEqual([
    ["done", [1]],
    ["running", [10]],
    ["failed", [4]],
  ]);
  expect(scope.chapters[1]).toBe(entry.chapters[1]);
  const all = jobScopeChapter(other, other.pageOrder);
  queue.recordResult({
    ...erasing,
    status: "completed",
    pageScope: { workId: work.id, stages: ["erase"], chapters: [all] },
  });
  const current = queue.snapshot().current;
  if (!current) throw new Error("Missing current task");
  expect(current.chapters[1]).toMatchObject({
    id: other.id,
    complete: true,
    total: 11,
  });
  queue.finish(entry);
  expect(queue.snapshot().current).toBeNull();
});

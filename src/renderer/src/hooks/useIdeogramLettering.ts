import React from "react";
import type { IdeogramLetteringProgress } from "../../../shared/ideogramContracts";
import type { IdeogramModel } from "../../../shared/ideogramModels";
import type {
  ApprovedIdeogramLettering,
  CommitIdeogramLetteringRequest,
  IdeogramLetteringPreview,
  IdeogramLetteringRequest,
  IdeogramLetteringSelection,
  IdeogramLetteringCandidate,
} from "../../../shared/ideogramLettering";
import type { MangaPage } from "../../../shared/libraryTypes";
import type { PageJobTargetSnapshot } from "../../../shared/pageRevision";
import { ideogramGateway } from "../api/ideogramGateway";

export type LetteringEditor = {
  page: MangaPage;
  target: PageJobTargetSnapshot;
  image: string;
  original: string;
  blockIds: string[];
  initialModel?: IdeogramModel;
  q4LowMemory: "on" | "off" | "unavailable";
  check: () => void;
  save: () => Promise<PageJobTargetSnapshot>;
  apply: (approved: ApprovedIdeogramLettering) => void;
  commit?: (request: CommitIdeogramLetteringRequest) => Promise<void>;
  onClose: () => void;
};

type Choice = IdeogramLetteringSelection["choice"];
type Patch = ApprovedIdeogramLettering["patches"][number];
type Held = { patch: Patch; choice: Choice; item: IdeogramLetteringCandidate };
type Options = Pick<
  IdeogramLetteringRequest,
  | "variant"
  | "q4LowMemory"
  | "guideStyle"
  | "seed"
  | "matchOriginal"
  | "eraseOriginal"
>;
type Review = {
  held: Map<string, Held>;
  choices: Map<string, Choice>;
  preview?: IdeogramLetteringPreview;
  q4LowMemory?: boolean;
};
type Stage = "saving" | "approving" | "preview" | "applying" | "stopping";

function emptyReview(held = new Map<string, Held>()): Review {
  return { held, choices: new Map() };
}

function select(review: Review, id: string, choice: Choice | "keep") {
  if (review.held.has(id)) {
    if (choice !== "keep") return review;
    const held = new Map(review.held);
    held.delete(id);
    return { ...review, held };
  }
  const item = review.preview?.items.find((i) => i.blockId === id);
  const choices = new Map(review.choices);
  if (choice === "keep") choices.delete(id);
  else if (item?.[choice]) choices.set(id, choice);
  return { ...review, choices };
}

function sameTarget(a: PageJobTargetSnapshot, b: PageJobTargetSnapshot) {
  return (
    a.chapterId === b.chapterId &&
    a.pageId === b.pageId &&
    a.revision === b.revision
  );
}

/** A retry consumes the one-shot review. Keep only the explicitly approved
 * bitmap for each picked block until the final, single editor transaction. */
async function collect(
  review: Review,
  target: PageJobTargetSnapshot,
  holdId?: string,
  retryId?: string,
) {
  const { preview, choices } = review;
  if (!preview) return review.held;
  const { requestId } = preview;
  const next = retryId ? { retryId } : {};
  if (!choices.size) {
    await ideogramGateway.cancelIdeogramLettering({ requestId, ...next });
    return review.held;
  }
  const result = await ideogramGateway.approveIdeogramLettering({
    target,
    requestId,
    ...(holdId && { holdId }),
    ...next,
    selections: Array.from(choices, ([blockId, choice]) => ({
      blockId,
      choice,
    })),
  });
  if (
    !sameTarget(target, result.target) ||
    result.patches.length !== choices.size
  )
    throw new Error("Invalid lettering response");
  return collectHeld(review, preview, result);
}

function collectHeld(
  review: Review,
  preview: IdeogramLetteringPreview,
  result: ApprovedIdeogramLettering,
) {
  const { choices } = review;
  const held = new Map(review.held);
  for (const patch of result.patches) {
    const { blockId, generatedLettering } = patch;
    const choice = choices.get(blockId);
    const item = preview.items.find((i) => i.blockId === blockId);
    if (
      !item ||
      !choice ||
      held.has(blockId) ||
      item[choice] !== generatedLettering.dataUrl
    )
      throw new Error("Unexpected lettering patch");
    held.set(blockId, {
      patch,
      choice,
      item: {
        blockId,
        sourceText: item.sourceText,
        translatedText: item.translatedText,
        erased: item.erased,
        [choice]: generatedLettering.dataUrl,
        ...(choice === "generated"
          ? { hollow: item.hollow, retrySeed: item.retrySeed }
          : {}),
      },
    });
  }
  return held;
}

// A subsequent modal may open before the previous native worker has exited.
let closing = Promise.resolve();

function release(requestId: string) {
  const task = ideogramGateway.cancelIdeogramLettering({ requestId });
  closing = Promise.all([
    closing,
    task.catch((error: unknown) =>
      console.error("Could not cancel lettering", error),
    ),
  ]).then(() => undefined);
  return task;
}

type Run = {
  stage: Stage;
  pending?: boolean;
  requestId?: string;
  retryId?: string;
  unsubscribe?: () => void;
};

function useLetteringRequest(editor: LetteringEditor) {
  const [review, setReview] = React.useState<Review>(() => emptyReview());
  const [busy, setBusy] = React.useState<Stage>();
  const [error, setError] = React.useState<Stage>();
  const [progress, setProgress] = React.useState<IdeogramLetteringProgress>();
  const active = React.useRef<Run | null>(null);
  const [initial] = React.useState(editor.target);
  const [holdId] = React.useState(() =>
    editor.commit ? crypto.randomUUID() : undefined,
  );
  const changed = !sameTarget(initial, editor.target);
  const dispose = React.useCallback(() => {
    const run = active.current;
    active.current = null;
    run?.unsubscribe?.();
    if (run) run.unsubscribe = undefined;
    if (run?.retryId) void release(run.retryId);
    if (run?.requestId) return release(run.requestId);
    return Promise.resolve();
  }, []);
  React.useLayoutEffect(
    () => () => {
      void dispose();
      if (holdId) void release(holdId);
    },
    [changed, dispose, holdId],
  );
  React.useLayoutEffect(() => {
    if (!changed) return;
    setReview(emptyReview());
    setBusy(undefined);
    setError(undefined);
  }, [changed]);

  function start(run: Run, stage: Stage) {
    run.stage = stage;
    run.pending = true;
    setBusy(stage);
    setProgress(undefined);
    setError(undefined);
    active.current = run;
  }

  async function stop() {
    const cancellation = dispose();
    const run: Run = { stage: "stopping" };
    start(run, "stopping");
    setReview(emptyReview(review.held));
    try {
      await cancellation;
    } catch (_error) {
      if (active.current === run) setError("stopping");
    } finally {
      run.pending = false;
      if (active.current === run) setBusy(undefined);
    }
  }

  return {
    active,
    holdId,
    review,
    setReview,
    busy,
    setBusy,
    progress,
    setProgress,
    start,
    stop,
    error,
    setError,
    changed,
    close: () => {
      if (active.current?.pending && active.current.stage === "applying")
        return;
      void dispose();
      editor.onClose();
    },
  };
}

async function previewRequest(
  input: Omit<IdeogramLetteringRequest, "requestId">,
  run: Run,
  state: ReturnType<typeof useLetteringRequest>,
) {
  const requestId = run.retryId ?? crypto.randomUUID();
  run.retryId = undefined;
  run.requestId = requestId;
  const request = { ...input, requestId };
  const unsubscribe = ideogramGateway.onIdeogramLetteringProgress((event) => {
    if (state.active.current === run && requestId === event.requestId)
      state.setProgress(event);
  });
  run.unsubscribe = unsubscribe;
  try {
    const preview = await ideogramGateway.previewIdeogramLettering(request);
    if (
      preview.requestId !== requestId ||
      !sameTarget(preview.target, request.target)
    )
      throw new Error("Unexpected lettering preview");
    return preview;
  } finally {
    run.unsubscribe?.();
    run.unsubscribe = undefined;
  }
}

async function applyHeld(
  editor: LetteringEditor,
  held: Review["held"],
  target: PageJobTargetSnapshot,
  holdId?: string,
) {
  if (Array.from(held.values()).some(({ item }) => item.erased)) {
    if (!holdId || !editor.commit) throw new Error("Missing lettering commit");
    await editor.commit({
      requestId: holdId,
      target,
      blockIds: [...held.keys()],
    });
  } else {
    editor.apply({
      target,
      patches: Array.from(held.values(), (entry) => entry.patch),
    });
  }
  editor.onClose();
}

function nextRetry(
  review: Review,
  options: Options | undefined,
  holdId: string | undefined,
) {
  if (options?.eraseOriginal && review.preview?.eraseOriginal && holdId)
    return crypto.randomUUID();
}

export function useIdeogramLettering(editor: LetteringEditor) {
  const state = useLetteringRequest(editor);
  const { review, active, start, setBusy, setError, setReview } = state;
  const count = review.choices.size + review.held.size;
  const choose = (id: string, choice: Choice | "keep") => {
    if (!state.busy) setReview((current) => select(current, id, choice));
  };

  const fail = (job: Run) => {
    setError(job.stage);
    if (job.stage === "saving") return;
    if (job.requestId) void release(job.requestId);
    if (job.retryId) void release(job.retryId);
    job.requestId = undefined;
    setReview((previous) => emptyReview(previous.held));
  };
  const canRun = (options?: Options) =>
    !state.changed &&
    !state.busy &&
    !active.current?.pending &&
    (options ? count < editor.blockIds.length : count > 0);
  const run = async (options?: Options) => {
    if (!canRun(options)) return;
    const job: Run = { stage: "saving", requestId: review.preview?.requestId };
    const current = () => active.current === job;
    start(job, "saving");
    try {
      await closing;
      if (!current()) return;
      editor.check();
      const target = options ? await editor.save() : editor.target;
      if (!current()) return;
      editor.check();
      start(job, "approving");
      job.retryId = nextRetry(review, options, state.holdId);
      const held = await collect(review, target, state.holdId, job.retryId);
      if (!current()) return;
      job.requestId = undefined;
      setReview(emptyReview(held));
      editor.check();
      if (!options) {
        start(job, "applying");
        await applyHeld(editor, held, target, state.holdId);
        return;
      }
      const blockIds = editor.blockIds.filter((id) => !held.has(id));
      start(job, "preview");
      const preview = await previewRequest(
        { ...options, target, blockIds },
        job,
        state,
      );
      if (!current()) return;
      editor.check();
      const { q4LowMemory } = options;
      setReview({ ...emptyReview(held), preview, q4LowMemory });
    } catch (_error) {
      if (!current()) return;
      fail(job);
    } finally {
      job.pending = false;
      if (current()) setBusy(undefined);
    }
  };
  return {
    review,
    count,
    choose,
    run,
    progress: state.progress,
    error: state.error,
    busy: state.busy,
    stop: state.stop,
    close: state.close,
    changed: state.changed,
  };
}

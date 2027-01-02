import { useEffect, useRef, useState } from "react";
import type {
  SoundEffectTextReview,
  ConfirmSoundEffectTextReview,
} from "../../../shared/soundEffectTextReview";
import { readActiveJobs } from "../api/appGateway";
import type { JobEvent } from "../../../shared/jobTypes";
import { analysisGateway } from "../api/analysisGateway";
import { isTerminalJobStatus } from "../../../shared/jobContracts";

type Pending = { jobId: string; review: SoundEffectTextReview };
// Page workflows use their parent job ID. Keep simultaneous reviews in
// arrival order and discard duplicates, including reconnect snapshots.
function updateReviewQueue(current: Pending[], event: JobEvent) {
  if (isTerminalJobStatus(event.status))
    return current.some((item) => item.jobId === event.id)
      ? current.filter((item) => item.jobId !== event.id)
      : current;
  const review = event.soundEffectTextReview;
  if (
    !review ||
    current.some((item) => item.review.sessionId === review.sessionId)
  )
    return current;
  return [...current, { jobId: event.id, review }];
}

export function useSoundEffectTextReview() {
  const [queue, setQueue] = useState<Pending[]>([]);
  const pending = queue[0] ?? null;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{
    session: Pending;
    message: string;
  }>();
  const submitting = useRef(false);
  useEffect(() => {
    let active = true;
    let observed: Set<string> | undefined = new Set();
    const update = (event: JobEvent) => {
      if (event.soundEffectTextReview || isTerminalJobStatus(event.status))
        setQueue((current) => updateReviewQueue(current, event));
    };
    const unsubscribe = analysisGateway.onJobEvent((event) => {
      observed?.add(event.id);
      update(event);
    });
    void readActiveJobs()
      .then((jobs) => {
        if (!active) return;
        for (const job of jobs)
          if (!observed?.has(job.id) && job.soundEffectTextReview) update(job);
      })
      .catch((error) =>
        console.error("Could not restore sound effect review", error),
      )
      .finally(() => {
        observed = undefined;
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  const submit = async (
    pages: ConfirmSoundEffectTextReview["pages"] | null,
  ) => {
    const session = pending;
    if (!session || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      if (pages)
        await analysisGateway.confirmSoundEffectTextReview({
          jobId: session.jobId,
          sessionId: session.review.sessionId,
          pages,
        });
      else await analysisGateway.cancelJob({ jobId: session.jobId });
      setQueue((current) => current.filter((item) => item !== session));
    } catch (error) {
      setFailure({
        session,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  return {
    pending,
    busy,
    error: failure?.session === pending ? failure.message : "",
    confirm: (pages: ConfirmSoundEffectTextReview["pages"]) => submit(pages),
    cancel: () => submit(null),
  };
}

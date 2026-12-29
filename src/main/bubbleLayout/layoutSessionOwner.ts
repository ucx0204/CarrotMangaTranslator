import { AsyncLocalStorage } from "node:async_hooks";
import { runLocalInference } from "../runtimeSupport/localInferenceSection";

type Lease = { closed: boolean; requests: Set<Promise<unknown>> };
type Release = () => Promise<boolean>;
const current = new AsyncLocalStorage<Lease>();
const borrowers = new Set<Lease | symbol>();
let sharedOutsideWorkflow = false;
let releasing: Promise<boolean> | undefined;

/** OCR and prepared layout prepasses already release their own workers.
 * Existing borrowers must not later release a replacement session. */
export function detachLayoutSessionBorrowers() {
  borrowers.clear();
  sharedOutsideWorkflow = false;
}

/** Only physical inference borrows the worker. Replaying pixels or saved
 * detections must not transfer ownership of another job's session. */
export async function borrowLayoutSession<T>(
  infer: () => Promise<T>,
): Promise<T> {
  if (releasing) await releasing;
  const lease = current.getStore();
  if (!lease) {
    // An independent prepass owns its own cleanup boundary. Leave a shared
    // worker to it, including when it starts between two workflow pages.
    const guest = Symbol();
    borrowers.add(guest);
    sharedOutsideWorkflow = true;
    try {
      return await infer();
    } finally {
      borrowers.delete(guest);
      if (!borrowers.size) sharedOutsideWorkflow = false;
    }
  }
  if (lease.closed) throw new Error("페이지 검출 작업이 종료되었습니다.");
  borrowers.add(lease);
  const request = infer();
  lease.requests.add(request);
  try {
    return await request;
  } finally {
    lease.requests.delete(request);
  }
}

async function releaseLayoutLease(lease: Lease, dispose: Release) {
  lease.closed = true;
  if (!borrowers.has(lease)) return;
  // Cancellation may request cleanup while the last page is still running.
  // The page owns its inference error. Neither abort nor error cancels cleanup.
  if (lease.requests.size) await Promise.allSettled(lease.requests);
  await runLocalInference(async () => {
    if (!borrowers.delete(lease) || borrowers.size) return;
    if (sharedOutsideWorkflow) {
      sharedOutsideWorkflow = false;
      return;
    }
    releasing = dispose();
    try {
      await releasing;
    } finally {
      releasing = undefined;
    }
  });
}

/** A job can reuse its detector across adjacent stages and chapters. */
export function createLayoutSessionOwner(dispose: Release) {
  let lease: Lease | undefined;
  let closing: Promise<void> | undefined;
  let disposed = false;
  async function release() {
    if (!lease) return closing;
    const previous = lease;
    lease = undefined;
    closing = releaseLayoutLease(previous, dispose).finally(() => {
      closing = undefined;
    });
    return closing;
  }
  return {
    run: <T>(work: () => Promise<T>) => {
      if (disposed || closing)
        throw new Error("페이지 검출 작업이 종료되었습니다.");
      lease ??= { closed: false, requests: new Set() };
      return current.run(lease, work);
    },
    release,
    dispose: () => {
      disposed = true;
      return release();
    },
  };
}

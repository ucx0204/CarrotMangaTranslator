import { createHash } from "node:crypto";
import { logWarn } from "../logger";
import { LayoutDetectionFiles } from "./preparedLayoutDetections";
import { layoutScratchAvailableBytes } from "./layoutScratch";

export type LayoutDetectionPass = {
  capture?: WorkflowLayoutDetections;
  consume?: WorkflowLayoutDetections;
};

/**
 * A workflow owns only keys while the normal native cache has the page.
 * Eviction hands the existing compressed bytes to this job's scratch area.
 * The reverse link is deliberately a set of observers, never the cache entry
 * or bitmap. Concurrent chapters may independently need the same page.
 */
export class WorkflowLayoutDetections {
  private readonly files = new LayoutDetectionFiles();
  private readonly watching = new Map<string, Set<WorkflowLayoutDetections>>();
  private readonly writing = new Map<string, Promise<void>>();
  private readonly digests = new Map<string, string>();

  constructor(
    private readonly signal: AbortSignal,
    private readonly available = layoutScratchAvailableBytes,
  ) {}

  watch(key: string, observers: Set<WorkflowLayoutDetections>) {
    if (this.signal.aborted || this.writing.has(key) || this.files.has(key))
      return;
    this.detach(key);
    observers.add(this);
    this.watching.set(key, observers);
  }

  spill(key: string, bytes: Buffer) {
    this.detach(key);
    if (this.signal.aborted || this.files.has(key)) return;
    const pending = this.writing.get(key);
    if (pending) return pending;
    const saved = this.write(key, bytes).finally(() =>
      this.writing.delete(key),
    );
    this.writing.set(key, saved);
    return saved;
  }

  private async write(key: string, bytes: Buffer) {
    try {
      // The optional transfer must leave room for a mandatory uncompressed
      // prepass page. Under disk pressure, fall back to fresh inference.
      if ((await this.available()) < bytes.byteLength * 2 + 64 * 1024 * 1024)
        return;
      await this.files.write(key, bytes, this.signal);
      this.digests.set(key, digest(bytes));
    } catch (error) {
      // This write may be triggered by another, still active job.
      if (!this.signal.aborted)
        logWarn("Could not save an evicted page layout", { error });
    }
  }

  private detach(key: string) {
    this.watching.get(key)?.delete(this);
    this.watching.delete(key);
  }

  async take(key: string, resident?: Buffer) {
    this.signal.throwIfAborted();
    this.detach(key);
    if (resident) return resident;
    await this.writing.get(key);
    this.signal.throwIfAborted();
    try {
      const bytes = await this.files.take(key, this.signal);
      if (!bytes) return;
      if (this.digests.get(key) !== digest(bytes))
        throw new Error("Temporary layout checksum mismatch");
      return bytes;
    } catch (error) {
      this.signal.throwIfAborted();
      logWarn("Could not reuse a temporary page layout", { error });
      return;
    } finally {
      this.digests.delete(key);
    }
  }

  async dispose() {
    for (const observers of this.watching.values()) observers.delete(this);
    this.watching.clear();
    await Promise.all(this.writing.values());
    this.digests.clear();
    await this.files.dispose();
  }
}

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

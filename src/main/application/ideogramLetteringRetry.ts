import type { IdeogramLetteringCandidate } from "../../shared/ideogramLettering";
import type { PageJobTargetSnapshot } from "../../shared/pageRevision";

type Backgrounds = Map<string, IdeogramLetteringCandidate["erased"]>;
type Snapshot = {
  id: string;
  target: PageJobTargetSnapshot;
  settings: string;
  layers: Backgrounds;
};

/** One editor document can hand its last native background directly to the
 * next seed. No disk files, page rasters or workers survive the preview. */
export class IdeogramLetteringRetry {
  private snapshot?: Snapshot;
  private timer?: NodeJS.Timeout;

  clear() {
    clearTimeout(this.timer);
    this.snapshot = undefined;
  }

  remember(
    id: string,
    target: PageJobTargetSnapshot,
    settings: string,
    items: IdeogramLetteringCandidate[],
  ) {
    this.clear();
    const layers: Backgrounds = new Map();
    for (const item of items)
      if (item.guide) layers.set(item.blockId, item.erased);
    if (layers.size) this.snapshot = { id, target, settings, layers };
  }

  release(id: string, retryId?: string) {
    const previous = this.snapshot;
    if (!previous || previous.id !== id) return;
    this.clear();
    if (!retryId || retryId === id) return;
    this.snapshot = { ...previous, id: retryId };
    // A retry normally follows immediately; bound an interrupted IPC handoff.
    this.timer = setTimeout(() => this.clear(), 15_000);
    this.timer.unref();
  }

  take(
    id: string,
    target: PageJobTargetSnapshot,
    settings: string,
    blockIds: string[],
  ) {
    const previous = this.snapshot;
    this.clear();
    if (
      !previous ||
      previous.id !== id ||
      previous.settings !== settings ||
      previous.target.chapterId !== target.chapterId ||
      previous.target.pageId !== target.pageId ||
      previous.target.revision !== target.revision ||
      !blockIds.every((key) => previous.layers.has(key))
    )
      return;
    return new Map(blockIds.map((key) => [key, previous.layers.get(key)]));
  }
}

import type {
  ApprovedIdeogramLettering,
  CommitIdeogramLetteringRequest,
  IdeogramLetteringCandidate,
} from "../../shared/ideogramLettering";
import type { InpaintingRetouchResult } from "../../shared/inpaintingTypes";
import type { PageJobTargetSnapshot } from "../../shared/pageRevision";

type Picked = {
  patch: ApprovedIdeogramLettering["patches"][number];
  erased: IdeogramLetteringCandidate["erased"];
};
type Held = {
  id: string;
  target: PageJobTargetSnapshot;
  entries: Map<string, Picked>;
};

export type PublishLettering = (
  approved: ApprovedIdeogramLettering,
  backgrounds: NonNullable<Picked["erased"]>[],
  assertCurrent: () => void,
) => Promise<InpaintingRetouchResult>;

function sameTarget(a: PageJobTargetSnapshot, b: PageJobTargetSnapshot) {
  return (
    a.chapterId === b.chapterId &&
    a.pageId === b.pageId &&
    a.revision === b.revision
  );
}

function expired() {
  return new Error("글자 미리보기가 만료되었습니다. 다시 생성해 주세요.");
}

function checkHoldSize(entries: ReadonlyMap<string, Picked>) {
  let chars = 0;
  for (const { patch, erased } of entries.values())
    chars +=
      patch.generatedLettering.dataUrl.length + (erased?.dataUrl.length ?? 0);
  if (chars > 32 * 1024 * 1024)
    throw new Error(
      "한 번에 적용할 글자 그림이 너무 큽니다. 일부 블록부터 적용해 주세요.",
    );
}

/** One private, bounded set of accepted layers per editor document.
 * A retry may keep some picks, but approval alone never changes the page. */
export class IdeogramLetteringHold {
  private held?: Held;
  private timer?: NodeJS.Timeout;
  private publishing = false;

  get busy() {
    return this.publishing;
  }

  clear(id?: string) {
    if (id && this.held?.id !== id) return;
    clearTimeout(this.timer);
    this.held = undefined;
  }

  keep(
    id: string,
    { target, patches }: ApprovedIdeogramLettering,
    items: IdeogramLetteringCandidate[],
  ) {
    if (this.publishing) throw expired();
    const current = this.held?.id === id ? this.held : undefined;
    if (current && !sameTarget(current.target, target)) throw expired();
    const entries = new Map(current?.entries);
    const byId = new Map(items.map((item) => [item.blockId, item]));
    for (const patch of patches) {
      const item = byId.get(patch.blockId);
      if (!item) throw expired();
      entries.set(patch.blockId, { patch, erased: item.erased });
    }
    checkHoldSize(entries);
    this.clear();
    this.held = { id, target, entries };
    this.timer = setTimeout(() => this.clear(id), 60 * 60_000);
    this.timer.unref();
  }

  async commit(
    request: CommitIdeogramLetteringRequest,
    publish: PublishLettering | undefined,
    isCurrent: () => boolean,
  ) {
    const { requestId, target, blockIds } = request;
    const held = this.held;
    if (
      this.publishing ||
      !publish ||
      !held ||
      held.id !== requestId ||
      !sameTarget(held.target, target)
    )
      throw expired();
    const assertCurrent = () => {
      if (this.held !== held || !isCurrent()) throw expired();
    };
    assertCurrent();
    const picks = blockIds.map((id) => {
      const entry = held.entries.get(id);
      if (!entry) throw expired();
      return entry;
    });
    const backgrounds = picks.flatMap(({ erased }) => (erased ? [erased] : []));
    if (!backgrounds.length) throw expired();
    this.publishing = true;
    try {
      const result = await publish(
        { target, patches: picks.map(({ patch }) => patch) },
        backgrounds,
        assertCurrent,
      );
      this.clear(requestId);
      return result;
    } finally {
      this.publishing = false;
    }
  }
}

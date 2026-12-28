import {
  assertIdeogramLetteringTarget,
  withIdeogramLettering,
  type ApproveIdeogramLetteringRequest,
  type ApprovedIdeogramLettering,
  type CancelIdeogramLetteringRequest,
  type IdeogramLetteringCandidate,
  type IdeogramLetteringPreview,
  type IdeogramLetteringRequest,
} from "../../shared/ideogramLettering";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import type {
  createPageRevision,
  PageJobTargetSnapshot,
} from "../../shared/pageRevision";

export type IdeogramLetteringPorts = {
  createPageRevision: typeof createPageRevision;
  openPage(target: PageJobTargetSnapshot): Promise<MangaPage>;
  prepare(
    page: MangaPage,
    request: IdeogramLetteringRequest,
    signal: AbortSignal,
  ): Promise<IdeogramLetteringCandidate[]>;
};

type Session = {
  request: IdeogramLetteringRequest;
  controller: AbortController;
  pending?: Promise<unknown>;
  items?: IdeogramLetteringCandidate[];
};

/** Validate each bitmap against the source block before review or a job checkpoint. */
export function validateIdeogramLetteringCandidate(
  request: IdeogramLetteringRequest,
  block: TranslationBlock,
  item: IdeogramLetteringCandidate,
  occlusionPolygons?: NonNullable<
    TranslationBlock["generatedLettering"]
  >["occlusionPolygons"],
) {
  if (
    block.id !== item.blockId ||
    block.sourceText !== item.sourceText ||
    block.translatedText !== item.translatedText
  )
    throw new Error("선택한 블록과 생성한 글자가 일치하지 않습니다.");
  if (
    item.generated &&
    (request.variant === "guide" || !item.guide || item.issue)
  )
    throw new Error("잘못된 글자 생성 결과입니다.");
  if (item.guide) withIdeogramLettering(block, item.guide);
  if (item.generated)
    return withIdeogramLettering(block, item.generated, occlusionPolygons);
}

function checkCandidates(
  request: IdeogramLetteringRequest,
  page: MangaPage,
  items: IdeogramLetteringCandidate[],
) {
  const byId = new Map(page.blocks.map((block) => [block.id, block]));
  const pending = new Set(request.blockIds);
  for (const item of items) {
    const block = byId.get(item.blockId);
    if (!block || !pending.delete(item.blockId))
      throw new Error("선택한 블록과 생성한 글자가 일치하지 않습니다.");
    validateIdeogramLetteringCandidate(request, block, item);
  }
  if (pending.size) throw new Error("선택한 블록의 결과가 누락되었습니다.");
}

async function open(ports: IdeogramLetteringPorts, session: Session) {
  const { request, controller } = session;
  const page = await ports.openPage(request.target);
  controller.signal.throwIfAborted();
  assertIdeogramLetteringTarget(
    request.target.chapterId,
    page,
    request.target,
    ports.createPageRevision,
  );
  return page;
}

async function generate(
  ports: IdeogramLetteringPorts,
  session: Session,
): Promise<IdeogramLetteringPreview> {
  const { request, controller } = session;
  const page = await open(ports, session);
  controller.signal.throwIfAborted();
  const blockIds = new Set(page.blocks.map((block) => block.id));
  if (
    !request.blockIds.length ||
    new Set(request.blockIds).size !== request.blockIds.length ||
    request.blockIds.some((id) => !blockIds.has(id))
  )
    throw new Error("글자를 생성할 블록을 확인해 주세요.");
  const items = await ports.prepare(page, request, controller.signal);
  controller.signal.throwIfAborted();
  const current = await open(ports, session);
  controller.signal.throwIfAborted();
  checkCandidates(request, current, items);
  session.items = items;
  const { q4LowMemory: _profile, ...preview } = request;
  return structuredClone({ ...preview, items });
}

async function approve(
  ports: IdeogramLetteringPorts,
  session: Session,
  items: IdeogramLetteringCandidate[],
  selections: ApproveIdeogramLetteringRequest["selections"],
): Promise<ApprovedIdeogramLettering> {
  const page = await open(ports, session);
  session.controller.signal.throwIfAborted();
  checkCandidates(session.request, page, items);
  const candidates = new Map(items.map((item) => [item.blockId, item]));
  const byId = new Map(page.blocks.map((block) => [block.id, block]));
  if (!selections.length) throw new Error("적용할 글자를 선택해 주세요.");
  const patches = selections.map(({ blockId, choice }) => {
    const block = byId.get(blockId);
    const item = candidates.get(blockId);
    const url =
      choice === "guide"
        ? item?.guide
        : choice === "generated"
          ? item?.generated
          : undefined;
    if (!block || !url) throw new Error("선택한 글자 그림이 없습니다.");
    candidates.delete(blockId);
    return {
      blockId,
      generatedLettering: withIdeogramLettering(block, url).generatedLettering,
    };
  });
  return { target: session.request.target, patches };
}

/** One owner per editor window. Never accept a replacement image from an approval request. */
export function createIdeogramLetteringPreviewService(
  ports: IdeogramLetteringPorts,
) {
  let active: Session | undefined;
  let disposed = false;

  async function previewIdeogramLettering(
    request: IdeogramLetteringRequest,
  ): Promise<IdeogramLetteringPreview> {
    if (disposed || active)
      throw new Error("이미 진행 중인 글자 생성을 먼저 마쳐 주세요.");
    const session: Session = {
      request: structuredClone(request),
      controller: new AbortController(),
    };
    active = session;
    const task = generate(ports, session);
    session.pending = task;
    try {
      return await task;
    } catch (error) {
      active = undefined;
      throw error;
    } finally {
      session.pending = undefined;
    }
  }

  async function approveIdeogramLettering(
    input: ApproveIdeogramLetteringRequest,
  ): Promise<ApprovedIdeogramLettering> {
    const session = active;
    const target = session?.request.target;
    if (
      disposed ||
      !session ||
      !session.items ||
      session.pending ||
      session.request.requestId !== input.requestId ||
      target?.chapterId !== input.target.chapterId ||
      target.pageId !== input.target.pageId ||
      target.revision !== input.target.revision
    )
      throw new Error("글자 미리보기가 만료되었습니다. 다시 생성해 주세요.");
    const task = approve(
      ports,
      session,
      session.items,
      structuredClone(input.selections),
    );
    session.pending = task;
    try {
      return await task;
    } finally {
      active = undefined;
    }
  }

  async function cancelIdeogramLettering({
    requestId,
  }: CancelIdeogramLetteringRequest): Promise<void> {
    const session = active;
    if (!session || session.request.requestId !== requestId) return;
    session.controller.abort();
    if (session.pending) await Promise.allSettled([session.pending]);
    if (active === session) active = undefined;
  }

  return {
    previewIdeogramLettering,
    approveIdeogramLettering,
    cancelIdeogramLettering,
    async dispose() {
      disposed = true;
      if (active) await cancelIdeogramLettering(active.request);
    },
  };
}

import { randomUUID } from "node:crypto";
import type { OpenRedactionWorkspace } from "../shared/imageRedactionWorkspace";
import { listLibrary, readChapterPageIndex } from "./library/libraryReadFacade";
import {
  prepareImageRedactionPages,
  type RedactionSourcePage,
} from "./imageRedactionPagePreparation";
import { readImageRedactionState } from "./imageRedactionStore";
import { openRedactionWorkspaceSession } from "./imageRedactionWorkspaceSessions";

export async function prepareRedactionWorkspace(
  request: Exclude<OpenRedactionWorkspace, { kind: "job" }>,
  root: string,
) {
  const pages = await resolvePages(request);
  const state = await readImageRedactionState(root);
  const prepared = await prepareImageRedactionPages(pages, state.pages);
  return openRedactionWorkspaceSession(prepared, randomUUID(), root);
}

async function resolvePages(
  request: Exclude<OpenRedactionWorkspace, { kind: "job" }>,
): Promise<RedactionSourcePage[]> {
  if (request.kind === "chapter") {
    const { pages } = await readChapterPageIndex(request.chapterId);
    if (!request.pageIds) return pages;
    // The chapter validator guarantees unique IDs in the stored order.
    const selected = new Set(request.pageIds);
    const requested = pages.filter((page) => selected.has(page.id));
    if (
      selected.size !== request.pageIds.length ||
      requested.length !== selected.size
    )
      throw new Error("선택한 페이지 목록이 변경되었습니다.");
    return requested;
  }
  const work = (await listLibrary()).works.find(
    (item) => item.id === request.workId,
  );
  if (!work) throw new Error("선택한 작품을 찾을 수 없습니다.");
  const chapters = new Set(work.chapters.map((chapter) => chapter.id));
  const ids = [...new Set([...work.chapterOrder, ...chapters])].filter((id) =>
    chapters.has(id),
  );
  const pages: RedactionSourcePage[] = [];
  // Adjacent chapters share the owner lookup. Navigation admits at most two
  // chapter files at once. Report errors in the stored chapter order.
  const chapterBatchSize = 16;
  for (let offset = 0; offset < ids.length; offset += chapterBatchSize) {
    const batch = await Promise.allSettled(
      ids
        .slice(offset, offset + chapterBatchSize)
        .map((id) => readChapterPageIndex(id)),
    );
    for (const result of batch) {
      if (result.status === "rejected") throw result.reason;
      const chapter = result.value;
      if (chapter.workId !== work.id)
        throw new Error("작품의 화 목록이 변경되었습니다.");
      if (pages.length + chapter.pages.length > 10000)
        throw new Error(
          "한 번에 10,000장까지 준비할 수 있습니다. 화를 나누어 선택해 주세요.",
        );
      for (const { id, imagePath, width, height, name } of chapter.pages) {
        pages.push({
          id,
          imagePath,
          width,
          height,
          name: `${chapter.title} · ${name}`,
        });
      }
    }
  }
  return pages;
}

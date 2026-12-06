import { normalizeBboxTo1000 } from "../../shared/bboxNormalization";
import type { MangaPage } from "../../shared/libraryTypes";
import type { FontChapterC18Page } from "./fontChapterC18Types";
import type { OverlayItem } from "./types";

/** A keep-block OCR hint rounds edges to integer pixels. Recover the original sampling box only for that rounding. */
export function editorialFontCrop(
  page: MangaPage,
  options: Pick<
    FontChapterC18Page["pageOptions"],
    "keepBlocksMode" | "previousBlocksForPrompt"
  >,
  item: OverlayItem,
) {
  const previous =
    options.keepBlocksMode &&
    options.previousBlocksForPrompt?.find((b) => b.candidateId === item.id);
  const saved =
    previous && page.blocks.find((b) => b.id === previous.previousId);
  if (!saved || saved.sourceText !== (item.sourceText ?? item.jp))
    return item.bbox;
  const a = normalizeBboxTo1000(saved.bbox, page, saved.bboxSpace);
  const b = item.bbox;
  const dx =
    (Math.max(Math.abs(a.x - b.x), Math.abs(a.x + a.w - (b.x + b.w))) *
      page.width) /
    1000;
  const dy =
    (Math.max(Math.abs(a.y - b.y), Math.abs(a.y + a.h - (b.y + b.h))) *
      page.height) /
    1000;
  return Math.max(dx, dy) <= 1.000001 ? a : b;
}

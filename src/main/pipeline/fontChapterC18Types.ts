import type { FontStyleSelectionV2 } from "../../shared/fontMatchingProfileTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationOptions } from "../appSettings";
import type { OverlayItem } from "./types";

export const editorialFontVersions = [
  "editorial-glyph-v1",
  "editorial-print-v2",
  "editorial-sequence-v3",
  "editorial-vision-v4",
  "editorial-series-v5",
  "editorial-palette-v6",
  "editorial-optical-v7",
  "editorial-impression-v8",
  "editorial-reletter-v9",
  "editorial-confirmed-types-v1",
  "editorial-archived-print-v1",
  "editorial-rehearsed-types-v1",
  "editorial-series-palette-v1",
  "editorial-representative-v1",
  "editorial-reviewed-print-v1",
] as const;

export type FontChapterC18Style = FontStyleSelectionV2 & {
  /** Optional in-process resolver. Never serialized into choices or blocks. */
  registeredFontFor?: (text: string, emphasis: boolean) => string | undefined;
  runtimeVersion: "c23.0" | (typeof editorialFontVersions)[number];
  groupId: string;
};

export type FontChapterC18Resolver = (
  pageId: string,
  item: OverlayItem,
) => FontChapterC18Style | undefined;

export type FontChapterC18Page = Readonly<{
  page: MangaPage;
  items: readonly OverlayItem[];
  pageOptions: TranslationOptions;
}>;

export type FontChapterC18Port = {
  prepare: (
    pages: readonly FontChapterC18Page[],
    signal: AbortSignal,
  ) => Promise<FontChapterC18Resolver | undefined>;
};

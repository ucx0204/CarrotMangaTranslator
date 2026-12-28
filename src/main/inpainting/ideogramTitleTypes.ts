import type { TranslationBlock as Block } from "../../shared/textTypes";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { MangaPage } from "../../shared/libraryTypes";
import type {
  bboxToPixelRect,
  expandRect,
  rectsTouchOrOverlap,
  PixelRect as Rect,
} from "./maskGeometry";
import type {
  trimWindowMask,
  buildKoharuTypographyCompositeMask as measure,
} from "./koharuTypographyMask";

export type TitleCheck = {
  ink: Mask;
  blend?: number;
  protectedOnly?: boolean;
  column?: boolean;
};
export type CoverChecks = {
  foil?: import("./ideogramFoil").Foil;
  reviewedTitle?: number;
  titleRow?: Mask & { paperHalo?: boolean };
  coverChecks?: Map<string, TitleCheck>;
};

export type TitleGeometry = {
  rect: typeof bboxToPixelRect;
  expandRect: typeof expandRect;
  rectsTouchOrOverlap: typeof rectsTouchOrOverlap;
  trimWindowMask: typeof trimWindowMask;
  measure: typeof measure;
};
export type CoverSelection = {
  b: Block;
  p: MangaPage;
  frame: Rect;
  source: Buffer;
  column: boolean;
  unit: number;
  display: boolean;
};

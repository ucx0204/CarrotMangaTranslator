import { finishChapterHeading } from "./ideogramChapterHeading";
import { matchTitleSeam } from "./ideogramTitleSeam";
import { fineTitleCandidate } from "./ideogramFineTitle";
import {
  finishFoil,
  measureTitleRow,
  finishTitleRow,
} from "./ideogramTitleRow";
import { finishPartialColumn } from "./ideogramColumnRemnant";
import {
  twinCandidate,
  measureTwinColumn,
  finishTwinColumn,
} from "./ideogramTwinColumn";
import type {
  CoverChecks,
  CoverSelection,
  TitleGeometry,
} from "./ideogramTitleTypes";
import type { TitleInput, TitlePlan } from "./ideogramReviewedTitle";
import type { TranslationBlock as Block } from "../../shared/textTypes";
function shape(w: number, h: number, unit: number, column: boolean) {
  return unit >= 72 && unit <= 360 && (column || w >= 1.18 * h);
}
function displayType(text: string) {
  return (
    /^[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー]{2,8}$/u.test(
      text,
    ) && /[\p{Script=Han}]/u.test(text)
  );
}

export function isDisplay(
  w: number,
  h: number,
  unit: number,
  column: boolean,
  text: string,
) {
  return shape(w, h, unit, column) && displayType(text);
}
export function canReview(z: CoverSelection) {
  return z.display || twinCandidate(z) || fineTitleCandidate(z);
}
export function measureManualTitle(
  o: TitleInput,
  z: CoverSelection,
  words: Block[],
  plan: TitlePlan,
  context: CoverChecks,
  rect: TitleGeometry["rect"],
  tools?: Omit<TitleGeometry, "rect">,
) {
  if (!tools) return;
  const g = { ...tools, rect };
  if (z.column) {
    const column =
      twinCandidate(z) &&
      measureTwinColumn(o, z, words, plan, g.rect, g.measure);
    if (!column) return;
    (context.coverChecks ??= new Map()).set(z.b.id, {
      ink: column.face,
      column: true,
    });
    return column;
  }
  const row = measureTitleRow(o, z, words, plan, g);
  if (!row) return;
  context.titleRow = row.face;
  return { id: row.id, allowed: plan.compositeMask };
}
export function finishManualTitle(
  ...args: Parameters<typeof finishChapterHeading>
) {
  const [edit, frames, target, context, geometry] = args;
  if (context.foil) return finishFoil(edit, target, context, context.foil);
  if (context.titleRow)
    return finishTitleRow(edit, target, context, context.titleRow);
  if (context.coverChecks?.get(frames[0].block.id)?.column)
    return finishTwinColumn(edit, target, context, frames[0].block, geometry);
  const heading = finishChapterHeading(...args);
  if (heading) return heading;
  matchTitleSeam(...args);
  return finishPartialColumn(...args);
}

import type { PNG } from "pngjs";
import type { LetteringWork } from "./ideogramLetteringTemplate";
import { screenedEffect } from "./ideogramLetteringHalftone";
import { stackedSound } from "./ideogramLetteringSoundInk";
import { soundGuards } from "./ideogramLetteringNeighbors";
import { phrasePen } from "./ideogramLetteringSoundMotion";
import { soundPhrase } from "./ideogramLetteringSoundPhrase";
import { colourTitle } from "./ideogramLetteringColourTitle";
import { titleColumns } from "./ideogramLetteringColumns";

function automaticTitle(
  { block, dimensions }: LetteringWork,
  source: PNG,
  text: string,
  explicit: boolean,
  style: PNG,
) {
  if (source === style && !explicit && block.sourceDirection === "horizontal")
    return colourTitle(source, dimensions.target, text, block.sourceText);
}

export function planSoundComposition(
  work: LetteringWork,
  source: PNG,
  text: string,
  explicit: boolean,
  style: PNG,
  background?: PNG,
  styleClean?: PNG,
  compareRows = false,
) {
  const { page, block, dimensions } = work;
  if (!explicit && text.length < 6) {
    const screen = screenedEffect(style, text, source);
    if (screen) return screen;
  }
  const run =
    !explicit &&
    (soundPhrase(
      block,
      source,
      style,
      text,
      dimensions.target,
      background,
      styleClean,
    ) ??
      stackedSound(
        block,
        text,
        source,
        style,
        dimensions.target,
        background,
        soundGuards(page, block),
      ));
  const adapted =
    run !== false && background
      ? phrasePen(
          run,
          block,
          source,
          style,
          text,
          dimensions.target,
          background,
          styleClean,
        )
      : run;
  if (adapted) return adapted;
  const title = automaticTitle(work, source, text, explicit, style);
  if (title) return title;
  return titleColumns(
    source,
    text,
    block.sourceText,
    dimensions.target,
    style,
    background,
    !explicit,
    styleClean,
    compareRows,
  );
}

import { readRgbaPng } from "../runtimeSupport/rasterPng";
import type { PNG } from "pngjs";
import { isolatedSample } from "./ideogramLetteringEchoInk";
import { measuredSoundRun } from "./ideogramLetteringEcho";
import type { LetteringWork } from "./ideogramLetteringTemplate";
import { printedScreenRun } from "./ideogramLetteringScreenDensity";
import { screenedEffect } from "./ideogramLetteringHalftone";
import { stackedSound } from "./ideogramLetteringSoundInk";
import { speechEdge } from "./ideogramLetteringSpeechEdge";
import { soundGuards } from "./ideogramLetteringNeighbors";
import { phrasePen } from "./ideogramLetteringSoundMotion";
import { soundPhrase } from "./ideogramLetteringSoundPhrase";
import { colourTitle } from "./ideogramLetteringColourTitle";
import { titleColumns } from "./ideogramLetteringColumns";

/** While matching a different block, retain the brush and leave the
 * foreground (a character or a white speech bubble) on its own page. */
export function backdropSample(raw: Buffer, work: LetteringWork) {
  const detect = work.detectBackgroundSound;
  if (!detect || raw.length < 24) return;
  const width = raw.readUInt32BE(16),
    height = raw.readUInt32BE(20);
  if (Math.min(width, height) < 70 || width * height > 2000000) return;
  const src = readRgbaPng(raw);
  const match = detect(src, { x: 0, y: 0, w: width, h: height });
  if (!match) return;
  return isolatedSample(src, match.ink, work.dimensions);
}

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
  const { block, dimensions } = work;
  if (!explicit) {
    const run = shortSound(work, source, text, style, background, styleClean);
    if (run) return run;
  }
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

function shortSound(
  work: LetteringWork,
  source: PNG,
  text: string,
  style: PNG,
  background?: PNG,
  styleClean?: PNG,
) {
  const { page, block, dimensions } = work;
  if (text.length < 6) {
    const screen = screenedEffect(
      style,
      text,
      source,
      style === source ? background : styleClean,
    );
    if (screen) return screen;
  }
  const edge = speechEdge(work, source, background, text);
  const paper = edge?.background ?? background;
  const run =
    soundPhrase(
      block,
      source,
      style,
      text,
      dimensions.target,
      paper,
      styleClean,
    ) ??
    stackedSound(
      block,
      text,
      source,
      style,
      dimensions.target,
      paper,
      soundGuards(page, block),
    );
  const adapted = paper
    ? phrasePen(
        run,
        block,
        source,
        style,
        text,
        dimensions.target,
        paper,
        styleClean,
      )
    : run;
  if (adapted) {
    edge?.place(adapted);
    return adapted;
  }
}

export type SoundSamples = {
  original?: Buffer;
  cleanPixels?: Buffer;
  placement?: PNG;
  background?: PNG;
  styleClean?: PNG;
};
export function planSample(
  work: LetteringWork,
  source: PNG,
  text: string,
  explicit: boolean,
  samples: SoundSamples,
  compareRows: boolean,
) {
  const {
    original,
    cleanPixels,
    placement = source,
    background,
    styleClean,
  } = samples;
  let backdrop: ReturnType<typeof measuredSoundRun>;
  if (!explicit && !compareRows) {
    const print = printedScreenRun(
      source,
      text,
      work.dimensions.target,
      source === placement ? background : styleClean,
      placement,
      background,
    );
    if (print)
      return { backdrop: undefined, style: print, placement, proof: text };
    if (original)
      backdrop = measuredSoundRun(
        work,
        source,
        text,
        original,
        cleanPixels,
        source === placement ? undefined : { paper: styleClean },
      );
  }
  const style =
    backdrop?.style ??
    planSoundComposition(
      work,
      placement,
      text,
      explicit,
      source,
      background,
      styleClean,
      compareRows,
    );
  return { backdrop, style, placement, proof: backdrop?.proof ?? text };
}

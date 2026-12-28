import type { PNG } from "pngjs";
import type { CodexPageReading } from "../../shared/codexTypesettingTypes";
import { chooseTitleFace, shapeTitleFace } from "./ideogramLetteringSerif";
import {
  modelInkDisplay,
  fitLetteringCrop,
  prepareSoundComposition,
  soundSpecimenWork,
  retryFaintCaption,
  invertLetteringReference,
} from "./ideogramLetteringComposition";
import { placeLetteringAroundNeighbors } from "./ideogramLetteringNeighbors";
import type {
  IdeogramLetteringCandidate,
  IdeogramLetteringRequest,
} from "../../shared/ideogramLettering";
import {
  ideogramVariant,
  type IdeogramVariant,
} from "../../shared/ideogramModels";
import type { MangaPage } from "../../shared/libraryTypes";
import type { IdeogramEdit } from "../application/ideogramEdit";
import {
  createIdeogramLetteringGuide,
  letteringLayout,
  soundSpecimen,
  ideogramLetteringPrompt,
  brushComponents,
} from "./ideogramLetteringGuide";
import {
  extractIdeogramLetteringLayer,
  restorePlainLettering,
} from "./ideogramLetteringLayer";
import { rejectSoundLayer } from "./ideogramLetteringSoundCoverage";
import { letteringEdits } from "./ideogramLetteringSoundRetouch";
import {
  finishLetteringLayer,
  prepareLetteringPaint,
} from "./ideogramLetteringPaint";
import {
  requestedColumn,
  suspectHollowLettering,
} from "./ideogramLetteringStroke";
import {
  originalLetteringCrops,
  type LetteringCrop,
  accountForLetteringImages,
  letteringLayerUrl,
  fitSubtitleRows,
  reviewedSubtitle,
} from "./ideogramLetteringRaster";
import {
  createLetteringTemplateRenderer,
  type LetteringGuideRenderer as Renderer,
  type LetteringTemplateOptions,
  selectedCrops,
  type LetteringWork,
  selectedLetteringBlocks,
} from "./ideogramLetteringTemplate";

type Lease = {
  engine: { edit(request: IdeogramEdit): Promise<Buffer> };
  release: () => Promise<void>;
};
export type IdeogramLetteringOptions = LetteringTemplateOptions & {
  readCrops?: typeof originalLetteringCrops;
  reviewedReading?: CodexPageReading;
  onCandidate?: (item: IdeogramLetteringCandidate) => Promise<void>;
  onProgress?: (completed: number, total: number) => void;
  acquire: (variant: IdeogramVariant, signal: AbortSignal) => Promise<Lease>;
};

// The editor, main process and IPC serializer can all retain this preview concurrently.
const MAX_PREVIEW_IMAGE_CHARS = 32 * 1024 * 1024;

async function renderSpecimen(
  work: LetteringWork,
  source: PNG,
  renderer: Renderer,
  guideStyle: IdeogramLetteringRequest["guideStyle"],
) {
  const { block, dimensions } = work;
  const { base, paper, sound } = soundSpecimen(
    work.page,
    block,
    source,
    dimensions.target,
    guideStyle === "myeongjo-bold",
    work.reviewed,
  );
  const face = chooseTitleFace(work.page, base, source, guideStyle);
  const specimen =
    guideStyle === "myeongjo-bold"
      ? { ...base, fontFamily: "nanum-myeongjo", fontWeight: 700, bold: true }
      : (face?.specimen ?? base);
  const { text, template: raw } = await renderer.render(specimen, dimensions);
  const template = shapeTitleFace(raw, text, face);
  // The editor will apply the block's own transforms once to both candidates.
  const follow =
    block.textRole === "sound" || block.fontRole?.startsWith("sfx_") === true;
  const style = follow
    ? letteringLayout(work.page, block, specimen, text)
    : undefined;
  const layout = style && {
    ...style,
    slope: face?.slope,
    subtitle: style.title && !paper && reviewedSubtitle(work, specimen),
  };
  return {
    base,
    specimen,
    text,
    template,
    layout,
    follow,
    exact: text === block.translatedText ? face : undefined,
    paper,
    sound,
  };
}
async function standardGuide(
  fit: ReturnType<typeof fitLetteringCrop>,
  renderer: Renderer,
  guideStyle: IdeogramLetteringRequest["guideStyle"],
) {
  const { work, source, placement } = fit;
  const { block, dimensions } = work;
  const spec = await renderSpecimen(work, source, renderer, guideStyle);
  const { base, specimen, text, template, layout, follow } = spec;
  const { exact, paper, sound } = spec;

  let drawing = createIdeogramLetteringGuide(
    source,
    template,
    follow && !block.rotationDeg,
    layout,
    requestedColumn(base, dimensions.target, work),
    { serif: exact, plain: !specimen.fontFamily, paper, sound, placement },
  );
  drawing = fitSubtitleRows(drawing, dimensions.target, layout);
  const position = placeLetteringAroundNeighbors(
    follow,
    work.page,
    block,
    drawing.layer,
    placement,
    (balloon) => {
      if (
        !drawing.paint ||
        drawing.paint.brush?.vertical ||
        !layout?.brush?.auto
      )
        return;
      const fit = prepareLetteringPaint(source, template, {
        ...layout,
        balloon,
      });
      if (!fit) return;
      return {
        layer: fit.layer,
        apply: () => {
          drawing = fit;
        },
      };
    },
  );
  const { guide, layer, stats, paint } = drawing;
  const decorate = !position && paint ? exact?.decorate : undefined;
  decorate?.(layer, paint);
  const retry = await retryFaintCaption(fit, layer, renderer, guideStyle);
  if (retry) return retry;
  const raster = (image: PNG) => letteringLayerUrl(image, dimensions.target);
  work.item.guide = raster(layer);
  if (stats.invert) invertLetteringReference(source);
  const prompt = ideogramLetteringPrompt(
    text,
    paint?.brush?.vertical ?? specimen.renderDirection === "vertical",
    stats,
    paint,
  );
  const punctuation = /^[\p{P}\s]+$/u.test(text);
  return {
    raster,
    stats,
    prompt,
    guide,
    source,
    soundEffect: follow,
    paint,
    position,
    decorate,
    display: drawing.display,
    punctuation,
    components: brushComponents(paint, punctuation),
    retouch: undefined,
  };
}

async function makeGuide(
  entry: LetteringWork,
  crop: LetteringCrop,
  renderer: Renderer,
  guideStyle: IdeogramLetteringRequest["guideStyle"],
) {
  const fit = fitLetteringCrop(crop, entry, guideStyle);
  const { source, work } = fit;
  const run = await prepareSoundComposition(
    work,
    source,
    renderer,
    guideStyle,
    fit,
  );
  return run ?? standardGuide(fit, renderer, guideStyle);
}

type Prepared = Awaited<ReturnType<typeof makeGuide>>;
function finishLayer(work: LetteringWork, prepared: Prepared, layer: PNG) {
  const { paint } = prepared;
  if (paint) {
    const finished = finishLetteringLayer(layer, paint);
    if (finished !== layer) prepared.decorate?.(finished, paint);
    return finished;
  }
  return restorePlainLettering(work.block, prepared, layer);
}

function displayInk(
  work: LetteringWork,
  prepared: Prepared,
  layer: PNG,
  hollow: boolean,
  display: ReturnType<typeof modelInkDisplay>,
) {
  const ink = hollow ? layer : finishLayer(work, prepared, layer);
  return display ? display(ink) : ink;
}
function extractModelInk(
  work: LetteringWork,
  prepared: Prepared,
  raw: PNG,
  hangul: boolean,
) {
  const { guide, source, stats } = prepared;
  const marksOnly = prepared.soundEffect && prepared.punctuation;
  const reviewed = work.reviewed && hangul;
  const display = modelInkDisplay(prepared, raw);
  const cutout = extractIdeogramLetteringLayer(
    raw,
    stats,
    marksOnly || hangul ? guide : undefined,
    marksOnly,
    prepared.components,
  );
  const hollow =
    !!cutout.layer &&
    suspectHollowLettering(work.block, stats, source, guide, raw);
  const reject = reviewed
    ? rejectSoundLayer(guide, cutout, stats.chroma, hollow)
    : !hollow && cutout.mismatch;
  if (reject)
    return { mismatch: true, layer: undefined, hollow, issue: undefined };
  if (cutout.layer)
    cutout.layer = displayInk(work, prepared, cutout.layer, hollow, display);
  return { ...cutout, hollow, mismatch: false };
}

async function renderModel(
  work: LetteringWork,
  prepared: Prepared,
  engine: Lease["engine"],
  seed: number,
  signal: AbortSignal,
) {
  const hangul = /[가-힣]/u.test(work.block.translatedText);
  const reviewed = work.reviewed && hangul;
  const ask = letteringEdits(engine, prepared, reviewed, signal);
  const draw = async (candidateSeed: number, lock = false) => {
    const raw = await ask(
      candidateSeed,
      undefined,
      prepared.prompt,
      lock ? "letters" : "source",
    );
    if ("print" in prepared && prepared.print) {
      const layer = prepared.print(raw);
      return { layer, mismatch: !layer, hollow: false, issue: undefined };
    }
    return extractModelInk(work, prepared, raw, hangul);
  };
  const output = (layer: PNG, hollow: boolean, retry?: number) => {
    if (prepared.position?.(layer) === false) {
      if (!work.item.generated) work.item.issue = "generation";
      return;
    }
    work.item.generated = prepared.raster(layer);
    if (hollow) work.item.hollow = true;
    if (retry !== undefined) {
      work.item.retrySeed = retry;
      delete work.item.hollow;
      delete work.item.issue;
    }
  };
  const retrySeed = (seed + 1) % 2147483648;
  if (prepared.retouch) {
    const ink = await prepared.retouch(ask, seed, retrySeed, signal);
    if (ink) output(ink.layer, false, ink.retry);
    else work.item.issue = "coverage";
    return;
  }
  const first = await draw(seed);
  if (first.layer) {
    output(first.layer, first.hollow);
    if (!first.hollow) return;
  } else if (!first.mismatch) {
    work.item.issue = first.issue;
    return;
  }
  // Retry with the Hangul silhouette. The prepared display still carries
  // the selected reference ink, outline and screen, without its source text.
  const second = await draw(retrySeed, reviewed);
  if (second.layer && !second.hollow) {
    output(second.layer, false, retrySeed);
  } else if (first.mismatch) {
    work.item.issue =
      second.issue ?? (second.mismatch ? "coverage" : "generation");
  }
}

async function prepareOne(
  entry: LetteringWork,
  crop: LetteringCrop,
  renderer: Renderer,
  request: IdeogramLetteringRequest,
  acquire: (variant: IdeogramVariant) => Promise<Lease>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  let prepared;
  try {
    prepared = await makeGuide(
      soundSpecimenWork(entry, request.guideStyle),
      crop,
      renderer,
      request.guideStyle,
    );
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof Error) || error.name === "AbortError") throw error;
    entry.item.issue = "guide";
    return;
  }
  if (request.variant === "guide") return;
  signal.throwIfAborted();
  const lease = await acquire(ideogramVariant(request.variant));
  signal.throwIfAborted();
  try {
    await renderModel(entry, prepared, lease.engine, request.seed, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof Error) || error.name === "AbortError") throw error;
    if (!entry.item.generated) entry.item.issue = "generation";
  }
}

/** Session and resources are local to a single preview. No calls are made to a translation service. */
export async function prepareIdeogramLetteringPreview(
  page: MangaPage,
  request: IdeogramLetteringRequest,
  signal: AbortSignal,
  options: IdeogramLetteringOptions,
): Promise<IdeogramLetteringCandidate[]> {
  signal.throwIfAborted();
  const work = selectedLetteringBlocks(
    page,
    request.blockIds,
    !!options.reviewedReading,
  );
  const pending = work.filter(({ item }) => !item.issue);
  const items = work.map(({ item }) => item);
  options.onProgress?.(0, pending.length);
  if (!pending.length) return items;
  let lease: Lease | undefined;
  const acquire = async (variant: IdeogramVariant) =>
    (lease ??= await options.acquire(variant, signal));
  let remaining = MAX_PREVIEW_IMAGE_CHARS,
    completed = 0;
  try {
    for await (const { entry, crop, renderer } of selectedCrops(
      page,
      pending,
      signal,
      options,
      options.openRenderer ?? createLetteringTemplateRenderer,
    )) {
      await prepareOne(entry, crop, renderer, request, acquire, signal);
      remaining = accountForLetteringImages(entry.item, remaining);
      signal.throwIfAborted();
      await options.onCandidate?.(entry.item);
      completed++;
      options.onProgress?.(completed, pending.length);
      if (!remaining) break;
    }
    if (completed < pending.length) {
      for (const entry of pending.slice(completed))
        entry.item.issue = "storage";
      options.onProgress?.(pending.length, pending.length);
    }
    signal.throwIfAborted();
    return items;
  } finally {
    await lease?.release();
  }
}

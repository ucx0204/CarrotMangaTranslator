import { finishTitleEnding } from "./ideogramTitleEnding";
import { columnMargin } from "./ideogramColumnMargin";
import { captionPass } from "./ideogramDiamondCaptions";
import { matchColumnGlow } from "./ideogramColumnGlow";
import { isIdeogramModel } from "../../shared/ideogramModels";
import { finishIdeogramPen } from "./ideogramPenGaps";
import {
  usesRegionInpainting,
  usesTypographyInpainting,
} from "../../shared/inpaintingSettingsTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import { matchPatternBackgroundTone } from "./patternBackgroundTone";
import {
  FLUX_INPAINT_CONTEXT_PX,
  FLUX_INPAINT_FEATHER_PX,
  FLUX_INPAINT_MASK_PADDING_PX,
  FLUX_INPAINT_MAX_PIXELS,
} from "./fluxEngineConstants";
import type {
  InpaintingEngine,
  InpaintingWindowMask,
} from "./inpaintingEngine";
import {
  repairCaptionPaper,
  repairWhiteDialogue,
  restoreTitleRules,
  type PatternMaskContext,
} from "./patternMaskContext";
import type { PatternPageInpaintingOptions } from "./inpaintingTypes";
import * as policy from "./patternWindowPolicy";
import { isIllustratedTitleGroup } from "./qwenIllustratedPlate";

type DialogueOwnership = Pick<
  PatternPageInpaintingOptions,
  | "blockId"
  | "blockIds"
  | "workflowDialogueRunId"
  | "excludedBlockIds"
  | "preserveExistingInpainting"
  | "protectedMask"
  | "bubbleLayoutConstraintBlockIds"
  | "sharedInpaintGroupIdsByBlock"
  | "sourceEraseConstraintsByBlock"
  | "typographySegmentation"
>;

export async function runPatternInpaintingEngine(
  options: DialogueOwnership & {
    sourceImagePath?: string;
    inputImagePath?: string;
    toneReference?: { source: Buffer; page: MangaPage };
    decodeFallback?: PatternPageInpaintingOptions["decodeFallback"];
    bitmap: Buffer;
    engine?: InpaintingEngine;
    height: number;
    maskContext: PatternMaskContext;
    signal?: AbortSignal;
    width: number;
  },
): Promise<void> {
  if (options.maskContext.inpaintWindows.length === 0) return;
  if (!options.engine)
    throw new Error("지금은 원문 지우기 엔진을 사용할 수 없습니다.");
  const { context, finish } = captionPass(
    options,
    isIdeogramModel(options.engine.model),
  );
  const constrainedFlux = context.inpaintWindowConstraints.some(Boolean);
  const regionModel = usesRegionInpainting(options.engine.model);
  const codex = options.engine.model === "codex";
  const typographyComposite = context.usesKoharuTypographyComposite;
  const composite = regionModel || typographyComposite;
  const owned = regionModel || codex;
  const constrained = constrainedFlux || typographyComposite;
  const bubbleOptions = regionModel
    ? {
        speechBubbleWindows: context.inpaintSpeechBubbleWindows,
        recordCompositeChanges: true,
      }
    : { bubbleMask: new Uint8Array(options.width * options.height) };
  await options.engine.inpaint(
    options.bitmap,
    options.width,
    options.height,
    context.pageMask,
    policy.resolvePatternInpaintWindows(
      context.inpaintWindows,
      options.engine,
      // Flux composites are indexed one-to-one with their processing windows.
      // Merging only the windows would leave the parallel mask inventories
      // misaligned, even when every optional hard constraint is null.
      { preserveBlockOwnership: owned },
    ),
    {
      signal: options.signal,
      sourceImagePath: options.sourceImagePath,
      inputImagePath: options.inputImagePath,
      decodeFallback: options.decodeFallback,
      codexMaskMode: codex ? "region" : undefined,
      featherPx: FLUX_INPAINT_FEATHER_PX,
      contextPx: FLUX_INPAINT_CONTEXT_PX,
      maskPaddingPx: FLUX_INPAINT_MASK_PADDING_PX,
      maxPixels: FLUX_INPAINT_MAX_PIXELS,
      ...bubbleOptions,
      ...illustratedTitleOptions(options.engine.model, context),
      ...policy.reviewedTitleReference(options, context),
      ...policy.reviewedSoundRetry(options, context),
      windowMasks: owned ? context.inpaintWindowMasks : undefined,
      compositeMasks: composite ? context.inpaintCompositeMasks : undefined,
      compositeFeatherPx: composite
        ? context.inpaintCompositeFeatherPx
        : undefined,
      compositeConstraints: constrained
        ? context.inpaintWindowConstraints
        : undefined,
      // The page owns per-block change accounting and can return incomplete targets.
      requirePixelChange: false,
    },
  );
  finishPatternTone(options);
  finish();
}

type EngineEdit = Parameters<typeof runPatternInpaintingEngine>[0];
function finishPatternTone(options: EngineEdit) {
  const { toneReference, width, height, bitmap, maskContext, engine } = options;
  if (!toneReference || engine?.model === "codex") return;
  const { source, page } = toneReference;
  if (page.width !== width || page.height !== height) return;
  matchPatternBackgroundTone(source, bitmap, maskContext, page);
  if (isIdeogramModel(engine?.model))
    finishIllustration(source, bitmap, maskContext, page, options);
  if (
    usesRegionInpainting(engine?.model) &&
    options.inputImagePath === page.imagePath
  )
    finishWhiteDialogue(source, page, options);
}

function finishIllustration(
  source: Buffer,
  result: Buffer,
  context: PatternMaskContext,
  page: MangaPage,
  options: EngineEdit,
) {
  if (context.penGaps) {
    finishIdeogramPen(context.penGaps, source, result, context.pageMask);
    return;
  }

  if (!freshCover(page, options))
    return finishReviewed(source, result, options);

  const segmentation = options.typographySegmentation;
  const image = { source, result, context, width: page.width, page };
  const panel = segmentation?.detections.some((d) => d.label === "panel");
  const boxes = restoreTitleRules(page, context, panel ? undefined : image);
  // Finish after the last window. A colour adjustment must not condition the next crop.
  if (
    segmentation &&
    boxes.length === page.blocks.length &&
    boxes.length <= 6 &&
    acceptsTitleGlow(page, context, segmentation) &&
    firstPass(page, options) &&
    !Object.keys(options.sourceEraseConstraintsByBlock ?? {}).length
  )
    finishTitleColor(image, boxes, segmentation, options.signal);
}
function finishTitleColor(
  image: Parameters<typeof finishTitleEnding>[0],
  boxes: ReturnType<typeof restoreTitleRules>,
  segmentation: NonNullable<DialogueOwnership["typographySegmentation"]>,
  signal?: AbortSignal,
) {
  const c = image.context;
  finishTitleEnding({ ...image, signal }, boxes, segmentation.detections);

  for (const row of boxes) {
    const { block, box } = row;
    if (block.sourceDirection !== "vertical" || block.rotationDeg) continue;
    const owner =
      c.validationWindowMasks[c.validationBlockIds.indexOf(block.id)];
    const i = c.inpaintCompositeMasks.indexOf(owner),
      hard = c.inpaintWindowConstraints[i];
    if (!hard || c.inpaintWindowGroupIds[i].length) continue;
    const { x, y, w, h } = owner.bounds;
    if (
      x < box.x ||
      y < box.y ||
      x + w > box.x + box.w ||
      y + h > box.y + box.h
    )
      continue;
    const overlaps = (l: number, t: number, r: number, b: number) =>
      l < x + w && t < y + h && r > x && b > y;
    if (
      boxes.some(
        ({ block: b, box: p }) =>
          b !== block && overlaps(p.x, p.y, p.x + p.w, p.y + p.h),
      )
    )
      continue;
    const near = segmentation.detections.filter((d) => overlaps(...d.box));

    if (near.length !== 1) continue;
    const mark = near[0],
      core = c.inpaintWindowMasks[i];
    const column = columnMargin(row, boxes, segmentation.detections, mark);
    matchColumnGlow(image, { owner, hard, core, mark, column }, signal);
  }
}
function originalTitle(b: TranslationBlock, options: DialogueOwnership) {
  const reading = b.sourceText
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]|[ー一二ニ]/gu, "");
  return (
    b.textRole === "sound" &&
    reading.length >= 4 &&
    b.bboxSpace === "normalized_1000" &&
    !b.workflowOrigin &&
    !b.generatedLettering &&
    !b.bubbleLayout &&
    !b.inpaintExcluded &&
    freeTitle(options, b)
  );
}
function freeTitle(options: DialogueOwnership, b: TranslationBlock) {
  return (
    !options.bubbleLayoutConstraintBlockIds?.includes(b.id) &&
    !options.sourceEraseConstraintsByBlock?.[b.id] &&
    !options.sharedInpaintGroupIdsByBlock?.[b.id]?.length
  );
}
export function illustratedTitleOptions(
  model: InpaintingEngine["model"],
  context: Pick<
    PatternMaskContext,
    "inpaintWindowGroupIds" | "windowProcessingOrder"
  >,
) {
  if (!usesTypographyInpainting(model)) return {};
  const { windowProcessingOrder } = context;
  const windows = context.inpaintWindowGroupIds.map(isIllustratedTitleGroup);
  return {
    ...(windows.some(Boolean) ? { illustratedTitleWindows: windows } : {}),
    ...(windowProcessingOrder ? { windowProcessingOrder } : {}),
  };
}

function originalReading(block: TranslationBlock) {
  return (
    block.textRole === "ordinary" &&
    block.bubbleLayout?.origin === "detected" &&
    !block.inpaintExcluded &&
    Boolean(block.sourceText?.trim())
  );
}

function detectedReading(
  block: TranslationBlock,
  context: PatternMaskContext,
  edit: DialogueOwnership,
) {
  const { id } = block;
  if (context.measuredPaper?.some((p) => p.blockId === id)) return;
  const owner = edit.sourceEraseConstraintsByBlock?.[id];
  if (
    !owner ||
    owner.outlinedReading ||
    !edit.bubbleLayoutConstraintBlockIds?.includes(id) ||
    !originalReading(block)
  )
    return;
  return speechWindow(
    context,
    owner,
    id,
    edit.sharedInpaintGroupIdsByBlock?.[id],
  );
}

// The validation mask still belongs to one reading after its model window
// has been merged with the other lobe of a balloon. Keep both boundaries.
function speechWindow(
  context: PatternMaskContext,
  owner: InpaintingWindowMask,
  id: string,
  groups?: readonly string[],
) {
  const core =
    context.validationWindowMasks[context.validationBlockIds.indexOf(id)];
  if (!core) return;
  const i = groups?.length
    ? context.inpaintWindowGroupIds.findIndex((ids) =>
        ids.some((group) => groups.includes(group)),
      )
    : context.inpaintCompositeMasks.indexOf(core);
  const constraint = context.inpaintWindowConstraints[i];
  if (!constraint || !context.inpaintSpeechBubbleWindows[i]) return;
  const model = context.inpaintWindowMasks[i],
    composite = context.inpaintCompositeMasks[i];
  if (model && composite)
    return {
      owner,
      core,
      constraint,
      composite,
      model,
      pageMask: context.pageMask,
    };
}

// Page workflow passes all ids explicitly and asks to preserve prior work,
// even on the initial scan. A retry or partial selection cannot qualify.
function fullPageTarget(page: MangaPage, edit: DialogueOwnership) {
  const ids = edit.blockIds;
  if (!ids) return !edit.preserveExistingInpainting;
  return (
    edit.preserveExistingInpainting === true &&
    ids.length === page.blocks.length &&
    page.blocks.every((block) => ids.includes(block.id))
  );
}

function firstPass(page: MangaPage, edit: DialogueOwnership) {
  return (
    edit.blockId === undefined &&
    fullPageTarget(page, edit) &&
    !edit.excludedBlockIds?.length &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    page.maskProvenance !== "retouch-updated"
  );
}

/** A slight ownership cut can disqualify direct paper restoration. Recheck
 * only changes already made by the model on verified white dialogue paper.
 * Never enlarge the model mask or recover omitted or unselected source ink. */
function finishWhiteDialogue(
  source: Buffer,
  page: MangaPage,
  edit: EngineEdit,
) {
  const {
    maskContext: context,
    bitmap: result,
    typographySegmentation: segmentation,
  } = edit;
  if (
    !firstPass(page, edit) ||
    !context.usesKoharuTypographyComposite ||
    segmentation?.imageWidth !== page.width ||
    segmentation.imageHeight !== page.height ||
    context.validationBlockIds.length !== page.blocks.length
  )
    return;
  if (edit.engine?.model === "qwen-image-2.1")
    repairCaptionPaper(edit, page, source);
  if (!context.inpaintSpeechBubbleWindows.some(Boolean)) return;
  for (const block of page.blocks) {
    const m = detectedReading(block, context, edit);
    if (!m) continue;
    repairWhiteDialogue(source, result, page, block, m, segmentation);
  }
}

function freshCover(page: MangaPage, options: EngineEdit) {
  return (
    options.inputImagePath === page.imagePath &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance &&
    !page.soundEffectReview &&
    !options.typographySegmentation?.detections.some(
      (d) => d.label === "bubble",
    ) &&
    page.blocks.every((b) => originalTitle(b, options))
  );
}
function acceptsTitleGlow(
  page: MangaPage,
  c: PatternMaskContext,
  segmentation: NonNullable<DialogueOwnership["typographySegmentation"]>,
) {
  return (
    c.usesKoharuTypographyComposite &&
    c.validationBlockIds.length === page.blocks.length &&
    c.inpaintWindows.length === page.blocks.length &&
    !c.inpaintSpeechBubbleWindows.some(Boolean) &&
    !c.measuredPaper?.length &&
    !c.supplementalPaper?.length &&
    segmentation.imageWidth === page.width &&
    segmentation.imageHeight === page.height &&
    !segmentation.contextualText?.size
  );
}

function finishReviewed(source: Buffer, result: Buffer, options: EngineEdit) {
  const { maskContext: context, toneReference } = options;
  const index = context.reviewedTitle;
  if (index === undefined) return;
  const page = toneReference?.page;
  if (!page) return;
  const mark = options.typographySegmentation?.detections[index];
  const hard = context.inpaintWindowConstraints[0],
    owner = context.inpaintCompositeMasks[0];
  if (
    mark &&
    hard &&
    context.validationWindowMasks[0] === owner &&
    options.inputImagePath === page.imagePath
  )
    matchColumnGlow(
      { source, result, width: page.width, context },
      {
        owner,
        hard,
        mark,
        core: context.inpaintWindowMasks[0],
        reviewed: true,
      },
      options.signal,
    );
}

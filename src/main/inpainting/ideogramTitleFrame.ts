import type { MangaPage } from "../../shared/libraryTypes";
import {
  matchesMaterializedSource,
  reviewedSoundPixels,
  sameSoundFrame,
} from "../ideogramReviewedSound";
import {
  freshTitleSelection,
  manualTitle,
  support,
  titleText,
} from "./ideogramReviewedTitle";
import type { PatternPageInpaintingOptions } from "./inpaintingTypes";
import type { PatternMaskContext } from "./patternMaskContext";

type Edit = PatternPageInpaintingOptions & {
  inputImagePath?: string;
  toneReference?: { page: MangaPage };
  maskContext: PatternMaskContext;
  width: number;
  height: number;
};
type Block = MangaPage["blocks"][number];

function longTitle(b: Block) {
  return (
    b.textRole === "sound" &&
    !b.workflowOrigin &&
    !b.bubbleLayout &&
    !b.inpaintExcluded &&
    !b.imageGenerationBlocked &&
    !b.generatedLettering &&
    !b.warpTransform &&
    !b.perspectiveTransform &&
    !b.curveLayout &&
    b.rotationDeg === 0 &&
    !!b.translatedText.trim() &&
    titleText(b.sourceText.replace(/\s+/gu, ""))
  );
}

function originalFrame(page: MangaPage, b: Block) {
  const approved = manualTitle(page, b);
  if (
    !approved ||
    b.bboxSpace !== "normalized_1000" ||
    !b.renderBbox ||
    b.renderBboxSpace === "pixels" ||
    !sameSoundFrame(b.bbox, approved) ||
    !sameSoundFrame(b.bbox, b.renderBbox) ||
    !matchesMaterializedSource(page, b, approved)
  )
    return;
  // An exact round trip of the authored box proves integral edges. Fractional
  // selections can own fewer pixel centres in limitSoundEdit, so exclude them.
  const box = reviewedSoundPixels(page, approved);
  const area = box.w * box.h;
  if (
    box.h > 1.35 * box.w &&
    area > 65_536 &&
    area * 8 >= page.width * page.height
  )
    return box;
}

// Only an unconstrained region fallback can include a whole margin of
// unowned art. A measured print, grouped title or balloon keeps its plan.
function regionOwner(c: PatternMaskContext) {
  const owner = c.inpaintCompositeMasks[0];
  if (
    owner &&
    c.inpaintWindows.length === 1 &&
    !c.usesKoharuTypographyComposite &&
    !c.coverChecks &&
    !c.inpaintWindowGroupIds[0].length &&
    !c.inpaintSpeechBubbleWindows[0] &&
    !c.inpaintWindowConstraints[0] &&
    c.inpaintCompositeFeatherPx[0] > 0 &&
    !owner.ideogramPrint &&
    c.inpaintWindowMasks[0] === owner &&
    c.validationWindowMasks[0] === owner
  )
    return owner;
}

function selectedTitle(o: Edit, page: MangaPage) {
  const c = o.maskContext;
  if (
    page.blocks.length !== 1 ||
    c.validationBlockIds.length !== 1 ||
    o.inputImagePath !== page.imagePath ||
    o.width !== page.width ||
    o.height !== page.height ||
    o.workflowDialogueRunId ||
    o.protectedMask
  )
    return;
  const b = page.blocks[0];
  if (
    c.validationBlockIds[0] === b.id &&
    longTitle(b) &&
    freshTitleSelection({ ...o, page }, b)
  )
    return originalFrame(page, b);
}

/** Preserve the model's context. The existing verifier and compositor must
 * both use the exact title frame that survives the final page restoration. */
export function framedTitleContext(o: Edit): PatternMaskContext {
  const c = o.maskContext;
  const page = o.toneReference?.page;
  if (!page) return c;
  const bounds = selectedTitle(o, page);
  if (!bounds) return c;
  const owner = regionOwner(c);
  if (!owner) return c;
  const active = owner.data.reduce((n, v) => n + Number(!!v), 0);
  if (active <= bounds.w * bounds.h) return c;
  const fields = support(
    bounds,
    { modelMask: owner, compositeMask: owner },
    { bounds: { x: 0, y: 0, w: o.width, h: o.height }, data: c.pageMask },
  );
  if (!fields?.owned.every(Boolean)) return c;
  return {
    ...c,
    inpaintWindowMasks: [{ ...owner, ideogramPrint: "framed-title" }],
    inpaintWindowConstraints: [{ bounds, data: fields.owned }],
  };
}

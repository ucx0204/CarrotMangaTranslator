import { isDeepStrictEqual } from "node:util";
import type { TranslationBlock as Block } from "../../shared/textTypes";
import type { ComicPageDetection } from "../bubbleLayout/contracts";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { buildKoharuTypographyCompositeMask as Measure } from "./koharuTypographyMask";
import type { PixelRect as Rect, bboxToPixelRect } from "./maskGeometry";
import type { SoundGeometry, SoundWindows } from "./ideogramSideCaption";
import type { CoverSelection } from "./ideogramTitleTypes";
import { distinctHistory, keepOwnedPixels } from "./ideogramTitleRow";
import {
  contains,
  measuredTitlePage,
  recover,
  separate,
  support,
  titleText,
  unmodifiedTitleBlock,
  validMasks,
  type TitleInput,
  type TitlePlan,
} from "./ideogramReviewedTitle";
import { nativeInkSampler, titleInstance } from "./ideogramSoundTip";
import type { ManualSoundEdit } from "./ideogramManualColumn";
import { gold, magenta, matchColumnGlow, warm } from "./ideogramColumnGlow";
import { MAX_EDGE_TONE_PIXELS } from "./inpaintEdgeTone";

type Project = typeof bboxToPixelRect;
type Seg = NonNullable<TitleInput["typographySegmentation"]>;

export function twinCandidate({
  p,
  column,
  display,
  frame: f,
}: CoverSelection) {
  return (
    column &&
    !display &&
    p.analysisStatus === "idle" &&
    p.soundEffectReview?.manualRegions.length === 2 &&
    p.soundEffectReview.resolvedRegions.length === 2 &&
    f.h >= 3 * f.w &&
    f.w * f.h <= MAX_EDGE_TONE_PIXELS
  );
}

function direct(b: Block) {
  return (
    b.textRole === "sound" &&
    b.sourceDirection === "vertical" &&
    b.confidence === 1 &&
    titleText(b.sourceText) &&
    !!b.translatedText.trim() &&
    unmodifiedTitleBlock(b)
  );
}
function matchingMark(seg: Seg, f: Rect, peer: Block, r: Rect) {
  const marks = seg.detections.filter(
    ({ label, box: [x, y, right, bottom] }) =>
      label !== "panel" && !separate(f, { x, y, w: right - x, h: bottom - y }),
  );
  if (marks.length !== 1) return;
  const [mark] = marks;
  if (
    mark.label !== "text" ||
    !mark.mask ||
    mark.mask.logits.length !== mark.mask.width * mark.mask.height ||
    !(mark.score >= 0.4 && mark.score <= 1) ||
    Math.round(mark.score * 1e6) / 1e6 !== peer.confidence
  )
    return;
  const [x, y, a, b] = mark.box;
  const error = Math.max(
    Math.abs(x - r.x),
    Math.abs(y - r.y),
    Math.abs(a - r.x - r.w),
    Math.abs(b - r.y - r.h),
  );
  if (error <= 0.2 * r.w && contains(f, { x, y, w: a - x, h: b - y }))
    return mark;
}
function original(
  z: CoverSelection,
  b: Block,
  words: Block[],
  rect: Project,
  seg: Seg,
) {
  const { p } = z;
  const f = rect(b.bbox, p, "center");
  const peers = words.filter((w) => !separate(f, rect(w.bbox, p)));
  if (peers.length !== 1) return;
  const [peer] = peers,
    bounds = rect(peer.bbox, p);
  if (
    !contains(f, bounds, 2) ||
    peer.sourceDirection !== "vertical" ||
    peer.sourceText !== b.sourceText ||
    words.some((w) => w !== peer && w.confidence === peer.confidence)
  )
    return;
  const mark = matchingMark(seg, f, peer, bounds);
  if (mark) return { id: peer.id, mark, bounds };
}

function aligned(f: Rect, r: Rect) {
  return (
    r.h >= 3 * r.w &&
    r.w * r.h <= MAX_EDGE_TONE_PIXELS &&
    separate(f, r) &&
    Math.abs(f.y - r.y) <= 0.15 * f.h &&
    Math.abs(f.h - r.h) <= 0.2 * f.h &&
    Math.abs(f.x - r.x) <= 2 * Math.max(f.w, r.w)
  );
}

// Every manual column must resolve to its own unchanged OCR instance.
// Only the current selection may borrow that instance's original ink.
function pair(z: CoverSelection, words: Block[], rect: Project, seg: Seg) {
  const { p, b, frame: f } = z,
    sounds = p.blocks.filter((v) => v.textRole === "sound");
  if (sounds.length !== 2 || !sounds.every(direct)) return;
  if (new Set(p.blocks.map((v) => v.id)).size !== p.blocks.length) return;
  const other = sounds.find((v) => v !== b);
  if (!other) return;
  const r = rect(other.bbox, p, "center");
  if (!aligned(f, r)) return;
  const here = original(z, b, words, rect, seg),
    there = original(z, other, words, rect, seg);
  if (!here || !there || here.id === there.id) return;
  const otherInk = titleInstance(there.mark, p, r);
  if (otherInk && otherInk.count >= 0.1 * r.w * r.h) return here;
}

function bright(s: Buffer, p: number) {
  return gold(s, p) || Math.min(s[p], s[p + 1], s[p + 2]) >= 200;
}
function pagePixel(f: Rect, i: number, width: number) {
  return 4 * ((f.y + Math.floor(i / f.w)) * width + f.x + (i % f.w));
}
function cell(i: number, f: Rect, size: number) {
  return Math.floor((Math.floor(i / f.w) * size) / f.h);
}
type Support = NonNullable<ReturnType<typeof support>>;
function halo(
  { source, frame, p }: CoverSelection,
  { owned, allowed }: Support,
  outline: Float32Array,
) {
  let rim = 0,
    pink = 0;
  for (let i = 0; i < owned.length; i++) {
    const k = pagePixel(frame, i, p.width);
    if (source[k + 3] !== 255) return false;
    if (outline[i] === 1) {
      rim++;
      pink += Number(magenta(source, k));
    }
    if (!owned[i] && warm(source, k)) allowed[i] = 0;
  }
  return rim >= 128 && pink >= 0.65 * rim;
}
function print(
  z: CoverSelection,
  mark: ComicPageDetection,
  model: Mask,
  fields: Support,
) {
  const { source, frame: f, p, b } = z,
    { owned } = fields;
  const field = titleInstance(mark, p, f);
  if (
    !field ||
    field.count < 0.1 * owned.length ||
    field.count > 0.5 * owned.length
  )
    return;
  const active = nativeInkSampler(model);
  const letters = Array.from(b.sourceText, () => ({ light: 0, total: 0 }));
  const face = new Uint8Array(owned.length);
  const outline = field.grid.distance(owned.map((v) => 1 - v));
  if (!halo(z, fields, outline)) return;
  let count = 0,
    yellow = 0;
  for (let i = 0; i < face.length; i++) {
    const k = pagePixel(f, i, p.width);
    const x = f.x + (i % f.w),
      y = f.y + Math.floor(i / f.w);
    if (field.read(x, y)) {
      if (!active(x, y) || !owned[i]) return;
      count++;
      const letter = letters[cell(i, f, letters.length)];
      letter.total++;
      face[i] = Number(bright(source, k));
      letter.light += face[i];
      yellow += Number(gold(source, k));
    }
  }
  if (count !== field.count || yellow < 0.15 * count) return;
  if (letters.every((v) => v.light > 0.2 * v.total))
    return { bounds: f, data: face };
}

function ready(o: TitleInput, z: CoverSelection) {
  const { b, p } = z;
  if (o.blockId !== b.id || o.blockIds || !twinCandidate(z)) return false;
  if (!p.inpaintedImagePath) return !p.inpaintMaskPath && !p.maskProvenance;
  return (
    p.inpaintedImagePath !== p.imagePath &&
    !!p.inpaintMaskPath &&
    p.maskProvenance === "actual-mask"
  );
}
// Recreate the one detector's native stencil, including its interpolated
// edge. A combined model mask or a different composite cannot opt in.
function measuredPlan(
  plan: TitlePlan,
  measure: typeof Measure,
  input: Omit<Parameters<typeof Measure>[0], "featherPx">,
) {
  if (!plan.usesTypographySegmentation) return recover(plan, measure, input);
  if (!plan.featherPx) return;
  const single = measure({ ...input, featherPx: plan.featherPx });
  if (
    single &&
    isDeepStrictEqual(single.instance, plan.modelMask) &&
    isDeepStrictEqual(single.core, plan.compositeMask) &&
    isDeepStrictEqual(single.featherEnvelope, plan.constraint)
  )
    return plan;
}
export function measureTwinColumn(
  o: TitleInput,
  z: CoverSelection,
  words: Block[],
  plan: TitlePlan,
  rect: Project,
  measure: typeof Measure,
) {
  if (!ready(o, z)) return;
  const seg = measuredTitlePage(o, plan);
  if (!seg) return;
  const peer = pair(z, words, rect, seg);
  if (!peer) return;
  const { mark, bounds, id } = peer,
    { b, frame: f, p } = z;
  const rebuilt = measuredPlan(plan, measure, {
    block: b,
    page: p,
    width: p.width,
    height: p.height,
    sourceRect: f,
    segmentation: { ...seg, detections: [mark] },
    requireInkInSourceRect: true,
  });
  if (!rebuilt?.constraint || !validMasks(rebuilt, f, bounds)) return;
  const fields = support(f, rebuilt, rebuilt.constraint);
  if (!fields) return;
  const face = print(z, mark, rebuilt.modelMask, fields);
  if (!face) return;
  const allowed = { bounds: f, data: fields.allowed };
  Object.assign(plan, rebuilt, { constraint: allowed });
  return { id, face, allowed };
}

function removed(edit: ManualSoundEdit, target: Buffer, face: Mask, b: Block) {
  const { width, bitmap } = edit.working,
    { bounds: f, data } = face;
  const letters = Array.from(b.sourceText, () => ({ total: 0, changed: 0 }));
  for (let i = 0; i < data.length; i++)
    if (data[i]) {
      const k = pagePixel(f, i, width),
        letter = letters[cell(i, f, letters.length)];
      letter.total++;
      const delta = Math.max(
        Math.abs(bitmap[k] - target[k]),
        Math.abs(bitmap[k + 1] - target[k + 1]),
        Math.abs(bitmap[k + 2] - target[k + 2]),
      );
      if (delta >= 24 && !gold(target, k)) letter.changed++;
    }
  return letters.every((v) => v.changed > 0.65 * v.total);
}

export async function finishTwinColumn(
  edit: ManualSoundEdit,
  target: Buffer,
  c: SoundWindows,
  b: Block,
  g: SoundGeometry,
) {
  const face = c.coverChecks?.get(b.id)?.ink;
  if (!face) return;
  const { width, bitmap: source } = edit.working,
    { page, options } = edit;
  keepOwnedPixels(edit, c, target, face.bounds);
  if (
    !removed(edit, target, face, b) ||
    !(await distinctHistory(edit, face.bounds))
  ) {
    source.copy(target);
    c.pageMask.fill(0);
    return;
  }
  const seg = options.typographySegmentation;
  const words = page.blocks.filter((v) => v.textRole !== "sound");
  const mark = seg?.detections.find(
    (d) =>
      d.label === "text" &&
      words.some(
        (v) =>
          v.sourceText === b.sourceText &&
          !separate(face.bounds, g.bboxToPixelRect(v.bbox, page)) &&
          v.confidence === Math.round(d.score * 1e6) / 1e6,
      ),
  );
  const hard = c.inpaintWindowConstraints[0];
  if (mark && hard)
    matchColumnGlow(
      { source, result: target, width, context: c },
      {
        owner: c.inpaintCompositeMasks[0],
        hard,
        mark,
        core: c.inpaintWindowMasks[0],
        reviewed: true,
      },
    );
}

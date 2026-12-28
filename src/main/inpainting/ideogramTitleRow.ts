import { matchFineTitleTone } from "./ideogramFineTitleTone";
import {
  measureFineTitle,
  fineReading,
  fineTitleRemoved,
} from "./ideogramFineTitle";
import type { TranslationBlock as Block } from "../../shared/textTypes";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { ManualSoundEdit } from "./ideogramManualColumn";
import type { SoundWindows } from "./ideogramSideCaption";
import {
  measuredTitlePage,
  type TitleInput,
  type TitlePlan,
} from "./ideogramReviewedTitle";
import type { PixelRect as Rect } from "./maskGeometry";
import type { CoverSelection, TitleGeometry } from "./ideogramTitleTypes";
import { nativeInkSampler, titleInstance } from "./ideogramSoundTip";
import { measureDisplayLayer } from "./ideogramDisplayInk";
import { measureSelectedTitle } from "./ideogramSelectedTitle";
import { selectedInkPlan } from "./qwenSelectedPlan";

function directRow(
  o: TitleInput,
  { p, b, column, frame: f, unit, display }: CoverSelection,
) {
  if (
    column ||
    p.analysisStatus !== "idle" ||
    b.sourceDirection !== "horizontal"
  )
    return false;
  return (
    !!b.translatedText.trim() &&
    (!display || (f.h >= 0.8 * unit && f.h <= 1.6 * unit)) &&
    (!o.blockId || o.blockId === b.id) &&
    (!o.blockIds || (o.blockIds.length === 1 && o.blockIds[0] === b.id))
  );
}

function matchedRows(
  z: CoverSelection,
  parent: Block,
  box: Rect,
  { rectsTouchOrOverlap: touches, rect }: TitleGeometry,
) {
  const { p } = z,
    review = p.soundEffectReview;
  if (!review || parent.sourceDirection !== "horizontal") return false;
  const sounds = p.blocks.filter((x) => x.textRole === "sound");
  if (
    sounds.length !== review.manualRegions.length ||
    sounds.length !== review.resolvedRegions.length
  )
    return false;
  const rows = sounds
    .filter((x) => touches(box, rect(x.bbox, p)))
    .sort((a, b) => a.bbox.y - b.bbox.y);
  const reading = (t: string) => (z.display ? t : fineReading(t));
  const text = reading(parent.sourceText);
  let end = 0,
    bottom = -1;
  for (const row of rows) {
    const value = reading(row.sourceText),
      i = text.indexOf(value),
      r = rect(row.bbox, p, z.display ? undefined : "center");
    if (
      !value ||
      i < end ||
      i !== text.lastIndexOf(value) ||
      r.y < bottom ||
      row.sourceDirection !== "horizontal"
    )
      return false;
    end = i + value.length;
    bottom = r.y + r.h + Number(z.display);
  }
  return true;
}

// Only the registered, unedited OCR parent may overlap the selected row.
// A bubble elsewhere on the page is unrelated to this specific witness.
function parentWord(z: CoverSelection, words: Block[], g: TitleGeometry) {
  const { rect, rectsTouchOrOverlap: touches, expandRect } = g;
  const { p, b, frame: f } = z;
  const rim = expandRect(f, p.width, p.height, 2);
  const peers = words.filter((w) => touches(rim, rect(w.bbox, p)));
  if (peers.length !== 1) return;
  const [word] = peers,
    box = rect(word.bbox, p);
  if (
    box.w * box.h > 600000 ||
    box.h < 1.4 * f.h ||
    word.sourceText.length <= b.sourceText.length
  )
    return;
  if (words.some((w) => w !== word && w.confidence === word.confidence)) return;
  if (!matchedRows(z, word, box, g)) return;
  return { word, box, rim };
}
function localInk(
  o: TitleInput,
  z: CoverSelection,
  plan: TitlePlan,
  parent: NonNullable<ReturnType<typeof parentWord>>,
  { rectsTouchOrOverlap: touches }: TitleGeometry,
) {
  const seg = measuredTitlePage(o, plan);
  if (!seg) return;
  const { box, rim, word } = parent;
  const marks = seg.detections.filter(
    ({ label, box: [x, y, r, b] }) =>
      label !== "panel" && touches(rim, { x, y, w: r - x, h: b - y }),
  );
  if (marks.length !== 1) return;
  const [mark] = marks;
  if (
    mark.label !== "text" ||
    Math.round(mark.score * 1e6) / 1e6 !== word.confidence
  )
    return;
  const [x, y, r, b] = mark.box;
  if ((r - x) * (b - y) > 650000) return;
  const { frame: f } = z;
  const native = titleInstance(mark, z.p, f);
  if (!native) return;
  const { read, count } = native;
  let shared = 0;
  for (let j = 0; j < box.h; j++)
    for (let i = 0; i < box.w; i++) shared += read(i + box.x, j + box.y);
  if (shared < 0.94 * count) return;
  const data = Uint8Array.from({ length: f.w * f.h }, (_, j) =>
    read(f.x + (j % f.w), f.y + Math.floor(j / f.w)),
  );
  const selected = data.reduce((a, v) => a + v, 0);
  if (selected < 0.12 * data.length || selected > 0.72 * count) return;
  return { mask: { bounds: f, data }, mark };
}

function spansRow(face: Uint8Array, model: Uint8Array, z: CoverSelection) {
  const { frame: f, b } = z;
  const cells = Array.from(b.sourceText, () => ({ area: 0, shared: 0 }));
  const unit = f.w / cells.length;
  for (let i = 0; i < face.length; i++)
    if (face[i]) {
      const cell = cells[Math.floor((i % f.w) / unit)];
      cell.area++;
      cell.shared += model[i];
    }
  return cells.every(
    (c) => c.area > 0.16 * f.h * unit && c.shared > 0.2 * c.area,
  );
}

function measuredRow(
  z: CoverSelection,
  ink: Mask,
  { trimWindowMask }: TitleGeometry,
) {
  const { b: block, p: page, source: bitmap, frame: sourceRect } = z;
  const { width, height } = page;
  const input = {
    width,
    height,
    page,
    bitmap,
    block,
    sourceRect,
    regionMask: ink,
    fallbackConstraint: null,
  };
  const plan = { ...selectedInkPlan(ink), usesTypographySegmentation: true };
  const layer = measureDisplayLayer(input, plan);
  const row = layer && measureSelectedTitle(input, plan, layer, sourceRect);
  if (
    !layer ||
    !row?.face ||
    !row.modelCore ||
    !spansRow(row.face, row.modelCore, z)
  )
    return;
  const { face, modelCore, data, bounds } = row;
  // Keep neutral tips of a neighbouring character that enter the selection,
  // even when the detector put them into the same instance.
  const dist = layer.grid.distance(face);
  const other = layer.low.map((v, i) =>
    Number(dist[i] > 2 && v < 200 && (layer.selected[i] || edge(i, bounds))),
  );
  const guard = layer.grid.distance(other);
  for (let i = 0; i < data.length; i++)
    if (guard[i] < 1.5) data[i] = modelCore[i] = 0;
  const model = trimWindowMask({ bounds, data: modelCore });
  const owner = trimWindowMask({ bounds, data });
  return { face: { bounds, data: face }, owner, model };
}
function edge(i: number, { w, h }: Rect) {
  const x = i % w,
    y = Math.floor(i / w);
  return Math.min(x, w - x - 1, y, h - y - 1) < 3;
}

// A tall text detection can contain several coloured rows plus an unselected
// subtitle. Re-measure just the approved native subset with the normal
// two-ink and glow checks. Its OCR parent is never itself a target.
export function measureTitleRow(
  o: TitleInput,
  z: CoverSelection,
  words: Block[],
  plan: TitlePlan,
  g: TitleGeometry,
) {
  if (!words.length || !directRow(o, z)) return;
  const parent = parentWord(z, words, g);
  const ink = parent && localInk(o, z, plan, parent, g);
  const row =
    ink &&
    (z.display
      ? measuredRow(z, ink.mask, g)
      : measureFineTitle(z, ink.mark, g));
  if (!parent || !row) return;
  const { model, owner, face } = row;
  Object.assign(
    plan,
    selectedInkPlan(
      z.display ? { ...model, ideogramPrint: "glow" } : model,
      owner,
    ),
    { usesTypographySegmentation: true, measuredCaptionOutline: true },
  );
  return { id: parent.word.id, face };
}

export async function distinctHistory(
  { page: p, working, loadMaskArtifact: read }: ManualSoundEdit,
  frame: Rect,
) {
  const {
    inpaintedImagePath: image,
    inpaintMaskPath: file,
    width,
    height,
    updatedAt,
  } = p;
  if (!image && !file && !p.maskProvenance) return true;
  if (
    !image ||
    working.assetPath !== image ||
    !file ||
    !read ||
    p.maskProvenance !== "actual-mask"
  )
    return false;
  const before = await read(file, width, height);
  if (
    before.length !== width * height ||
    p.updatedAt !== updatedAt ||
    p.inpaintMaskPath !== file
  )
    return false;
  return clearFrame(before, width, frame);
}
function clearFrame(before: Uint8Array, width: number, frame: Rect) {
  for (let y = frame.y; y < frame.y + frame.h; y++) {
    const start = y * width + frame.x;
    if (before.subarray(start, start + frame.w).some(Boolean)) return false;
  }
  return true;
}
function removed(edit: ManualSoundEdit, target: Buffer, face: Mask) {
  const { bitmap: src, width } = edit.working;
  const { bounds: r, data } = face;
  const block = edit.page.blocks.find(
    (b) =>
      b.id === edit.options.blockId || edit.options.blockIds?.includes(b.id),
  );
  if (!block || !fineTitleRemoved(block.sourceText, face, target, width))
    return false;
  const cells = Array.from(block.sourceText, () => ({ total: 0, changed: 0 }));
  for (let i = 0; i < data.length; i++)
    if (data[i]) {
      const x = i % r.w,
        pos = ((Math.floor(i / r.w) + r.y) * width + x + r.x) * 4;
      const c = cells[Math.floor((x * cells.length) / r.w)];
      c.total++;
      const distance = Math.max(
        Math.abs(src[pos] - target[pos]),
        Math.abs(src[pos + 1] - target[pos + 1]),
        Math.abs(src[pos + 2] - target[pos + 2]),
      );
      if (distance >= 48) c.changed++;
    }
  return cells.every((c) => c.changed > 0.85 * c.total);
}

export function keepOwnedPixels(
  edit: ManualSoundEdit,
  c: SoundWindows,
  target: Buffer,
  f: Rect,
  hard?: Mask | null,
) {
  const allowed = hard && nativeInkSampler(hard);
  const { width, bitmap } = edit.working;
  const owned = nativeInkSampler(c.inpaintCompositeMasks[0]);
  for (let i = 0; i < f.w * f.h; i++) {
    const x = f.x + (i % f.w),
      y = f.y + Math.floor(i / f.w),
      k = y * width + x;
    if (!owned(x, y) || !c.pageMask[k] || (allowed && !allowed(x, y))) {
      target.writeUInt32LE(bitmap.readUInt32LE(4 * k), 4 * k);
      c.pageMask[k] = 0;
    } else target[4 * k + 3] = bitmap[4 * k + 3];
  }
}
export async function finishFoil(
  edit: ManualSoundEdit,
  target: Buffer,
  c: SoundWindows,
  foil: NonNullable<SoundWindows["foil"]>,
) {
  const { bitmap: source, width } = edit.working;
  if (!(await distinctHistory(edit, foil.bounds))) {
    source.copy(target);
    c.pageMask.fill(0);
    return;
  }
  const hard = c.inpaintWindowConstraints[0];
  if (!hard || c.inpaintCompositeMasks.length !== 1) return;
  const permits = nativeInkSampler(hard),
    owns = nativeInkSampler(c.inpaintCompositeMasks[0]);
  for (const [k, value] of foil.edges) {
    const x = k % width,
      y = Math.floor(k / width),
      p = k * 4;
    if (
      !c.pageMask[k] ||
      !permits(x, y) ||
      !owns(x, y) ||
      source.readUInt32LE(p) === target.readUInt32LE(p)
    )
      continue;
    target.writeUIntLE(value, p, 3);
  }
}
// Validate every letter against the pre-edit bitmap. A changed background,
// ruby alone, or a previously removed neighbouring row cannot satisfy this.
export async function finishTitleRow(
  edit: ManualSoundEdit,
  target: Buffer,
  c: SoundWindows,
  face: NonNullable<SoundWindows["titleRow"]>,
) {
  keepOwnedPixels(
    edit,
    c,
    target,
    face.bounds,
    face.paperHalo ? c.inpaintWindowConstraints[0] : undefined,
  );
  if (
    removed(edit, target, face) &&
    (await distinctHistory(edit, face.bounds))
  ) {
    if (
      !face.paperHalo ||
      !matchFineTitleTone(edit, c, target) ||
      removed(edit, target, face)
    )
      return;
  }
  edit.working.bitmap.copy(target);
  c.pageMask.fill(0);
}

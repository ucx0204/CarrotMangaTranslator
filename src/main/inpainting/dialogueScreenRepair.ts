import { tryDialogueScreen } from "../runtimeSupport/nativeWorkflowPrint";
import { recoverFadingDots } from "./fadingDialogueScreen";
import { usesTypographyInpainting } from "../../shared/inpaintingSettingsTypes";
import { sameSoundFrame } from "../ideogramReviewedSound";
import type { SoundWindows } from "./ideogramSideCaption";
import type { SoundEdit } from "./ideogramSoundScope";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  bboxToPixelRect,
  expandRect,
  rectsTouchOrOverlap,
  type PixelRect as Rect,
} from "./maskGeometry";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { visitMaskComponents } from "./rasterMasks";
import { neutralCrop } from "./neutralBitmap";
import {
  automaticDialogueSelection,
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import { detection, hasNeighbor } from "./qwenDialoguePaperRetry";
import { recoverBalloonDots } from "./transparentBalloonScreen";

type Block = SoundEdit["page"]["blocks"][number];
type Layer = Parameters<typeof recoverBalloonDots>[0];
function identical(a: Mask, b: Mask) {
  return (
    sameSoundFrame(a.bounds, b.bounds) &&
    a.data.length === b.data.length &&
    Buffer.compare(a.data, b.data) === 0
  );
}
function target(c: SoundWindows, b: Block) {
  const index = c.validationBlockIds.indexOf(b.id);
  if (index < 0) return;
  const checked = c.validationWindowMasks[index];
  const i = c.inpaintCompositeMasks.findIndex((m) => identical(m, checked));
  if (
    i < 0 ||
    !c.inpaintSpeechBubbleWindows[i] ||
    c.inpaintWindowGroupIds[i].length
  )
    return;
  const hard = c.inpaintWindowConstraints[i];
  if (hard) return { checked, hard, model: c.inpaintWindowMasks[i] };
}
function enabled(o: PaperSelection, b: Block) {
  return (
    o.bubbleLayoutConstraintBlockIds?.includes(b.id) &&
    !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length
  );
}
function permit(o: PaperSelection, b: Block) {
  const all = o.sourceEraseConstraintsByBlock ?? {},
    owner = all[b.id];
  if (!owner || owner.splitReading || owner.outlinedReading || !enabled(o, b))
    return;
  const frame = owner.bounds;
  if (frame.w * frame.h > 180000 || Math.min(frame.w, frame.h) < 64) return;
  if (
    hasNeighbor(o, b.id, frame) ||
    Object.values(all).some(
      (v) => v !== owner && rectsTouchOrOverlap(v.bounds, frame),
    )
  )
    return;
  return owner;
}
function valid(
  active: Uint8Array,
  hard: Uint8Array,
  core: Uint8Array,
  text: Uint8Array,
) {
  let n = 0,
    extra = 0;
  for (let i = 0; i < active.length; i++) {
    if (
      (active[i] && !hard[i]) ||
      (core[i] && !active[i]) ||
      (text[i] && !core[i])
    )
      return false;
    n += text[i];
    extra += core[i] - text[i];
  }
  return n >= 400 && extra <= 0.01 * n;
}
function plate(o: PaperSelection, c: SoundWindows, b: Block, result: Buffer) {
  const window = target(c, b);
  if (!window) return;
  const owner = permit(o, b);
  if (!owner) return;
  const frame = owner.bounds,
    word = bboxToPixelRect(b.bbox, o.page);
  const source = detection(o, word, frame);
  if (!source || source.peers.length) return;
  const native = tryDialogueScreen(
    o,
    result,
    frame,
    window,
    source.text,
    owner.data,
  );
  if (native !== undefined) {
    if (!native) return;
    const { gray, current, core, active } = native;
    return { gray, current, frame, word, core, active, owner: owner.data };
  }
  const active = projectWindowMask(window.checked, frame),
    core = projectWindowMask(window.model, frame);
  const hard = projectWindowMask(window.hard, frame),
    text = projectWindowMask(source.text, frame);
  if (!valid(active, hard, core, text)) return;
  const gray = neutralCrop(o, frame),
    current = neutralCrop({ bitmap: result, width: o.width }, frame);
  if (gray && current)
    return { gray, current, frame, word, core, active, owner: owner.data };
}
function fresh({ page, working, options: o }: SoundEdit) {
  return (
    usesTypographyInpainting(o.inpaintingEngine?.model) &&
    !o.protectedMask &&
    !o.blockId &&
    !o.excludedBlockIds?.length &&
    working.width === page.width &&
    working.height === page.height &&
    automaticDialogueSelection(page, o)
  );
}
type Restoration = NonNullable<ReturnType<typeof recoverBalloonDots>>;
function visibleRun(
  t: Layer,
  rect: Rect,
  runs: readonly number[],
  border: Float32Array,
) {
  const across = rect.w >= rect.h,
    span = Math.max(rect.w, rect.h),
    w = t.frame.w,
    jump = across ? w : 1;
  const slices = Array.from({ length: span }, () => [] as number[]);
  let visible = 0,
    exterior = 0,
    edited = 0;
  for (let k = 0; k < runs.length; k += 2)
    for (let i = runs[k]; i < runs[k + 1]; i++) {
      if (border[i] < 4) return;
      const u = across ? i % w : Math.floor(i / w);
      slices[u - (across ? rect.x : rect.y)].push(i);
      if (t.active[i]) {
        edited++;
        visible += Number(t.current[i] < 158);
      } else if (beyond(t, u, across)) exterior++;
    }
  if (edited < 8 || visible < 0.8 * edited) return;
  if (slices.every((row) => thinSlice(row, jump)))
    return { slices, jump, edited, exterior };
}
function thinSlice(row: number[], jump: number) {
  if (!row.length || row.length > 4) return false;
  row.sort((a, b) => a - b);
  return row[row.length - 1] - row[0] === jump * (row.length - 1);
}
function beyond(t: Layer, u: number, across: boolean) {
  const { word, frame } = t;
  const a = across ? word.x - frame.x : word.y - frame.y;
  return u < a || u >= a + (across ? word.w : word.h);
}
// A hair can be inside the text mask, still visible but thickened by the
// model. Trace it from outside the word. Copy only its measured width and
// antialiased sides. Never extend an endpoint through the translated text.
function candidateStroke(frame: Rect, r: Rect, area: number) {
  const span = Math.max(r.w, r.h);
  return (
    span >= 26 &&
    Math.min(r.w, r.h) <= 0.26 * span &&
    area <= 3.2 * span &&
    Math.min(r.x, r.y, frame.w - r.x - r.w, frame.h - r.y - r.h) >= 2
  );
}
function thinLine(
  t: Layer,
  proof: Restoration,
  runs: readonly number[],
  area: number,
  r: Rect,
) {
  if (!candidateStroke(t.frame, r, area)) return;
  const lane = visibleRun(t, r, runs, proof.border);
  if (!lane || lane.exterior < 15) return;
  const { slices, jump, edited } = lane;
  const values: number[] = [];
  let gain = 0;
  for (const row of slices.slice(1, -1)) {
    const end = row[row.length - 1] + 2 * jump;
    for (let i = row[0] - 2 * jump; i <= end; i += jump) {
      if (!t.active[i] || !t.owner[i] || (t.gray[i] < 123 && !row.includes(i)))
        continue;
      values.push(i);
      gain += t.gray[i] - t.current[i];
    }
  }
  if (gain > 38 * edited) for (const i of values) proof.out[i] = t.gray[i];
}
function pen(t: Layer, proof: Restoration) {
  const { w, h } = t.frame;
  visitMaskComponents(
    t.gray.map((v) => Number(v < 123)),
    w,
    h,
    32,
    (runs, area, r) => thinLine(t, proof, runs, area, r),
  );
}
function paste(
  layer: Layer,
  out: Uint8Array,
  c: SoundWindows,
  result: Buffer,
  width: number,
) {
  const { frame: r, current, active, owner } = layer;
  for (let i = 0; i < out.length; i++) {
    if (!active[i] || !owner[i] || current[i] === out[i]) continue;
    const p = (r.y + Math.floor(i / r.w)) * width + r.x + (i % r.w);
    result.fill(out[i], 4 * p, 4 * p + 3);
    c.pageMask[p] = 1;
  }
}

function registeredFade(c: SoundWindows, id: string, word: Rect) {
  if (
    word.w < 70 ||
    word.w > 240 ||
    word.h < 132 ||
    word.h > 480 ||
    word.h < word.w
  )
    return;
  const checked = c.validationWindowMasks[c.validationBlockIds.indexOf(id)];
  if (!checked) return;
  const ix = c.inpaintCompositeMasks
    .map((v, i) => (rectsTouchOrOverlap(v.bounds, word) ? i : -1))
    .filter((i) => i >= 0);
  if (ix.length !== 1) return;
  const i = ix[0],
    composite = c.inpaintCompositeMasks[i],
    model = c.inpaintWindowMasks[i],
    hard = c.inpaintWindowConstraints[i];
  if (hard)
    return {
      checked,
      composite,
      model,
      hard,
      bubble: c.inpaintSpeechBubbleWindows[i],
      groups: c.inpaintWindowGroupIds[i],
    };
}
type FadeWindow = NonNullable<ReturnType<typeof registeredFade>>;
function printedPlate(b: Block, groups: string[]) {
  return (
    !b.bubbleLayout && groups.length === 1 && groups[0] === "qwen-printed-art"
  );
}
function isAssigned(
  o: PaperSelection,
  b: Block,
  v: FadeWindow,
  owner: Mask | undefined,
) {
  if (!v.bubble) return !owner && printedPlate(b, v.groups);
  if (
    !owner ||
    owner.splitReading ||
    owner.outlinedReading ||
    b.bubbleLayout?.origin !== "detected"
  )
    return false;
  const ids = o.sharedInpaintGroupIdsByBlock?.[b.id] ?? [];
  return (
    ids.length === v.groups.length && ids.every((id) => v.groups.includes(id))
  );
}
function allowed(
  o: PaperSelection,
  id: string,
  frame: Rect,
  owner: Mask | undefined,
) {
  const free = owner
    ? projectWindowMask(owner, frame)
    : new Uint8Array(frame.w * frame.h).fill(1);
  for (const [key, peer] of Object.entries(
    o.sourceEraseConstraintsByBlock ?? {},
  )) {
    if (key === id || !rectsTouchOrOverlap(peer.bounds, frame)) continue;
    const protectedInk = projectWindowMask(peer, frame);
    for (let i = 0; i < free.length; i++) if (protectedInk[i]) free[i] = 0;
  }
  return free;
}
function alignedFade(
  v: FadeWindow,
  frame: Rect,
  active: Uint8Array,
  core: Uint8Array,
  owner: Uint8Array,
) {
  const model = projectWindowMask(v.model, frame);
  for (let i = 0; i < active.length; i++) {
    if (active[i] && !owner[i]) return false;
    if (core[i] && (!active[i] || !model[i])) return false;
  }
  return true;
}
function fadeMasks(v: FadeWindow, frame: Rect, text: Mask, free: Uint8Array) {
  const active = projectWindowMask(v.checked, frame),
    owner = projectWindowMask(v.hard, frame),
    comp = projectWindowMask(v.composite, frame),
    core = projectWindowMask(text, frame);
  for (let i = 0; i < active.length; i++) {
    if (!free[i]) owner[i] = 0;
    if (active[i] && !comp[i]) return;
  }
  if (alignedFade(v, frame, active, core, owner))
    return { active, owner, comp, core };
}
function fadingField(
  o: PaperSelection,
  b: Block,
  v: FadeWindow,
  word: Rect,
  result: Buffer,
) {
  const permit = o.sourceEraseConstraintsByBlock?.[b.id];
  if (!isAssigned(o, b, v, permit)) return;
  const frame = expandRect(word, o.width, o.height, 19),
    source = detection(o, word, frame);
  if (!source || source.peers.length) return;
  const free = allowed(o, b.id, frame, permit);
  const native = tryDialogueScreen(o, result, frame, v, source.text, free);
  if (native !== undefined)
    return native ? { frame, word, ...native } : undefined;
  const masks = fadeMasks(v, frame, source.text, free);
  if (!masks) return;
  const { active, owner, comp, core } = masks;
  const gray = neutralCrop(o, frame),
    current = neutralCrop({ bitmap: result, width: o.width }, frame);
  if (!gray || !current) return;
  const bank = free.map((on, i) =>
    Number(on && !comp[i] && gray[i] === current[i]),
  );
  return { frame, word, gray, current, owner, core, active, bank };
}
function fade(o: PaperSelection, c: SoundWindows, b: Block, result: Buffer) {
  if (
    !o.workflowDialogueRunId ||
    b.textRole !== "ordinary" ||
    b.sourceDirection !== "vertical" ||
    o.typographySegmentation?.contextualText?.has(b.id)
  )
    return;
  const word = bboxToPixelRect(b.bbox, o.page),
    v = registeredFade(c, b.id, word);
  if (!v || hasNeighbor(o, b.id, word)) return;
  const field = fadingField(o, b, v, word, result);
  if (!field) return;
  const recovered = recoverFadingDots(field);
  if (!recovered) return;
  paste(field, recovered, c, result, o.width);
  return true;
}

function eligibleFrame(c: SoundWindows) {
  return (
    c.inpaintSpeechBubbleWindows.some(Boolean) ||
    c.inpaintWindowGroupIds.some((ids) => ids.includes("qwen-printed-art"))
  );
}
/** An edited transparent balloon may carry both linework and a fading
 * screen. Limit the repair to the precise first-pass composite that the
 * detector, the layout and the inpainting engine all agreed to edit. */
export function finishBalloonScreen(
  edit: SoundEdit,
  result: Buffer,
  c: SoundWindows,
) {
  if (!eligibleFrame(c) || !fresh(edit)) return;
  const o = { ...edit.options, ...edit.working, page: edit.page };
  if (!translatedQwenPage(o, bboxToPixelRect)) return;
  for (const b of o.page.blocks) {
    if (fade(o, c, b, result)) continue;
    const layer = plate(o, c, b, result);
    if (!layer) continue;
    const proof = recoverBalloonDots(layer);
    if (proof) {
      pen(layer, proof);
      paste(layer, proof.out, c, result, o.width);
    }
  }
}

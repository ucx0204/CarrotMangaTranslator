import { registeredReading } from "./crossingDialogueInk";
import type { SoundEdit } from "./ideogramSoundScope";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { readWindowMaskPixel as read } from "./koharuTypographyMask";
import {
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect as Rect,
} from "./maskGeometry";
import { maskComponents } from "./rasterMasks";

type Block = SoundEdit["page"]["blocks"][number];
type Context = {
  pageMask: Uint8Array;
  validationBlockIds: readonly string[];
  validationWindowMasks?: readonly Mask[];
  measuredPaper?: readonly {
    blockId: string;
    patch: Mask & { sharedContour?: boolean };
  }[];
};
type Stroke = {
  edit: SoundEdit;
  result: Buffer;
  changed: Uint8Array;
  owner: Mask;
  other: Mask;
  print: Mask;
  overlap: Rect;
};
type Part = ReturnType<typeof maskComponents>[number];

export function sharedOverlap(a: Rect, b: Rect) {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x,
    h = Math.min(a.y + a.h, b.y + b.h) - y;
  if (Math.min(w, h) >= 10 && w * h < 16000) return { x, y, w, h };
}

function eligiblePeer(peer: Block, active: readonly string[]) {
  return (
    active.includes(peer.id) &&
    !peer.inpaintExcluded &&
    !peer.imageGenerationBlocked &&
    peer.textRole === "ordinary" &&
    peer.bubbleLayout?.origin === "detected"
  );
}
function joint(edit: SoundEdit, b: Block, active: readonly string[]) {
  const { page, options } = edit,
    word = sourceBox(b, page);
  const peers = page.blocks.filter(
    (k) => k.id !== b.id && rectsTouchOrOverlap(word, sourceBox(k, page)),
  );
  if (peers.length !== 1) return;
  const peer = peers[0];
  if (!eligiblePeer(peer, active)) return;
  const groups = options.sharedInpaintGroupIdsByBlock;
  if (!groups?.[b.id]?.some((id) => groups[peer.id]?.includes(id))) return;
  const other = sourceBox(peer, page),
    box = sharedOverlap(word, other);
  if (box) return { peer, word: other, overlap: box };
}

function eligible(r: Rect, overlap: Rect, em: number) {
  return (
    Math.min(r.x, r.y, overlap.w - r.x - r.w, overlap.h - r.y - r.h) >= 2 &&
    Math.min(r.w, r.h) >= 0.24 * em &&
    Math.max(r.w, r.h) <= 1.2 * em
  );
}

function onPaper(f: Stroke, b: Rect) {
  const width = f.edit.page.width;
  let white = 0,
    total = 0;
  for (let y = -2; y < b.h + 2; y++)
    for (let x = -2; x < b.w + 2; x++) {
      if (x >= 0 && x < b.w && y >= 0 && y < b.h) continue;
      const k = 4 * ((b.y + y) * width + b.x + x);
      const v = Math.min(f.result[k], f.result[k + 1], f.result[k + 2]);
      if (v < 220 || f.edit.working.bitmap[k + 1] < 214) return false;
      if (v >= 240) white++;
      total++;
    }
  return white > 0.92 * total;
}
function unchangedInk(f: Stroke, i: number) {
  const before = f.edit.working.bitmap;
  return (
    !f.changed[i] &&
    before.readUInt32LE(4 * i) === f.result.readUInt32LE(4 * i) &&
    before[4 * i + 3] === 255 &&
    before[4 * i] === before[4 * i + 1] &&
    before[4 * i] === before[4 * i + 2]
  );
}

function verifiedStroke(
  area: number,
  original: number,
  peer: number,
  registered: number,
  erased: number,
) {
  return (
    Math.min(original, peer) >= 0.14 * area &&
    registered >= 0.55 * area &&
    erased >= 0.7 * area
  );
}

// Require a single continuous source component, owned in part by each
// partition. Its erased portion must already be white in the final output.
function clipped(f: Stroke, p: Part) {
  const { overlap: r, edit } = f,
    part = p.rect;
  const bounds = { ...part, x: r.x + part.x, y: r.y + part.y };
  if (!onPaper(f, bounds)) return;
  let original = 0,
    peer = 0,
    registered = 0,
    erased = 0;
  const left = [];
  for (let j = 0; j < p.data.length; j++) {
    if (!p.data[j]) continue;
    const x = bounds.x + (j % part.w),
      y = bounds.y + Math.floor(j / part.w),
      i = y * edit.page.width + x;
    const a = read(f.owner, x, y),
      b = read(f.other, x, y);
    if (!a && !b) return;
    original += Number(!b);
    peer += Number(!a);
    registered += read(f.print, x, y);
    if (unchangedInk(f, i)) left.push(i);
    else if (f.changed[i] && f.result[i * 4 + 1] >= 241) erased++;
    else return;
  }
  if (
    verifiedStroke(p.area, original, peer, registered, erased) &&
    left.length >= 2
  )
    return left;
}

// The clipped side of an antialiased stroke can have a faint JPEG fringe
// just beyond the connected ink. Limit it to unmodified, neutral paper
// touching at least two pixels of the same verified tip.
function fringe(f: Stroke, tip: number[]) {
  const width = f.edit.page.width,
    hits = new Map<number, number>();
  for (const at of tip)
    for (let d = 0; d < 25; d++) {
      const x = (d % 5) - 2,
        y = Math.floor(d / 5) - 2;
      if (x * x + y * y > 5) continue;
      const i = at + y * width + x;
      hits.set(i, (hits.get(i) ?? 0) + 1);
    }
  const more = [];
  for (const [i, count] of hits) {
    const shade = f.result[4 * i + 1];
    if (count < 2 || shade < 225 || shade > 251 || !unchangedInk(f, i))
      continue;
    const x = i % width,
      y = Math.floor(i / width);
    if (!read(f.owner, x, y) && !read(f.other, x, y)) continue;
    more.push(i);
  }
  return more;
}

function finish(f: Stroke, em: number) {
  const { overlap: r, edit } = f;
  const ink = Uint8Array.from({ length: r.w * r.h }, (_, i) => {
    const j = r.x + (i % r.w) + (r.y + Math.floor(i / r.w)) * edit.page.width;
    return Number(edit.working.bitmap[4 * j + 1] < 225);
  });
  for (const p of maskComponents(
    ink,
    r.w,
    r.h,
    Math.max(12, Math.round(0.06 * em * em)),
  )) {
    if (!eligible(p.rect, r, em) || p.area > 0.68 * em * em) continue;
    const tip = clipped(f, p);
    if (!tip) continue;
    for (const i of tip.concat(fringe(f, tip))) {
      f.result.fill(255, 4 * i, 4 * i + 3);
      f.changed[i] = 1;
    }
  }
}

export function selectedPaper(
  options: SoundEdit["options"],
  block: SoundEdit["page"]["blocks"][number],
  ids: readonly string[],
) {
  const owner = options.sourceEraseConstraintsByBlock?.[block.id];
  if (!owner || !ids.includes(block.id)) return;
  if (
    block.textRole === "ordinary" &&
    block.bubbleLayout?.origin === "detected" &&
    block.sourceText.trim() &&
    !block.imageGenerationBlocked &&
    options.bubbleLayoutConstraintBlockIds?.includes(block.id)
  )
    return owner;
}

export function currentDialogueSource({
  page,
  working,
  options,
}: {
  page: SoundEdit["page"];
  working: Pick<SoundEdit["working"], "assetPath">;
  options: Pick<
    SoundEdit["options"],
    "protectedMask" | "workflowDialogueRunId"
  >;
}) {
  return (
    working.assetPath === page.imagePath &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.erasedWorkflowRegions &&
    !page.maskProvenance &&
    !options.protectedMask &&
    !!options.workflowDialogueRunId &&
    options.workflowDialogueRunId === page.pageWorkflow?.runId
  );
}

/** Both sides of a measured join must be selected in the same fresh run.
 * A whole untouched glyph, an added model mark or prior user work cannot
 * be a surviving tip of this selected stroke. */
export function finishSharedTips(
  edit: SoundEdit,
  result: Buffer,
  context: Context,
) {
  const { page, options } = edit;
  const seg = options.typographySegmentation;
  if (!seg || !context.measuredPaper || !currentDialogueSource(edit)) return;
  for (const { blockId, patch } of context.measuredPaper) {
    if (!patch.sharedContour || !context.validationBlockIds.includes(blockId))
      continue;
    const b = page.blocks.find((k) => k.id === blockId);
    if (b && eligiblePeer(b, context.validationBlockIds))
      finishJoin(edit, result, b, context, seg);
  }
}
function finishJoin(
  edit: SoundEdit,
  result: Buffer,
  b: Block,
  context: Context,
  seg: NonNullable<SoundEdit["options"]["typographySegmentation"]>,
) {
  const { page, options, working } = edit;
  const paired = joint(edit, b, context.validationBlockIds);
  if (!paired) return;
  const { peer, word, overlap } = paired;
  const owner = options.sourceEraseConstraintsByBlock?.[b.id],
    other = options.sourceEraseConstraintsByBlock?.[peer.id];
  if (!owner || !other) return;
  const reading = registeredReading(
    {
      word,
      page,
      bitmap: working.bitmap,
      owner: other,
      reading: peer.sourceText,
      peers: [],
    },
    seg,
  );
  if (reading)
    finish(
      {
        edit,
        result,
        owner,
        other,
        print: reading.print,
        changed: context.pageMask,
        overlap,
      },
      peer.sourceFontFacePx ?? 0,
    );
}

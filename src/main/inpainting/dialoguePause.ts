import type { SoundEdit } from "./ideogramSoundScope";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel as read,
} from "./koharuTypographyMask";
import { registeredPrint } from "./crossingDialogueInk";
import {
  bboxToPixelRect,
  expandRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect as Rect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { translatedQwenPage } from "./qwenAutomaticDialogue";
import { isStandaloneEllipsis, regularPausePitch } from "./qwenBalloonEllipsis";
import { maskComponents } from "./rasterMasks";
import { currentDialogueSource } from "./sharedBalloonTips";

type Block = SoundEdit["page"]["blocks"][number];
type Part = ReturnType<typeof maskComponents>[number];
type Input = {
  edit: SoundEdit;
  block: Block;
  result: Buffer;
  validationBlockIds: readonly string[];
  validationWindowMasks?: readonly Mask[];
};
function automaticSource(edit: SoundEdit, id: string) {
  const { options } = edit;
  return (
    currentDialogueSource(edit) &&
    !options.blockId &&
    !options.excludedBlockIds?.length &&
    options.blockIds?.includes(id) &&
    !options.sourceEraseConstraintsByBlock?.[id]
  );
}
function eligible({
  edit,
  block,
  validationBlockIds,
  validationWindowMasks,
}: Input) {
  if (
    block.bubbleLayout ||
    block.textRole !== "ordinary" ||
    !automaticSource(edit, block.id)
  )
    return;
  const i = validationBlockIds.indexOf(block.id);
  return validationWindowMasks?.[i];
}
function readableWord(word: Rect) {
  return word.h >= word.w && word.w >= 18 && word.w * word.h <= 110000;
}
function otherFrames(page: SoundEdit["page"], block: Block) {
  const frames = page.blocks
    .filter((b) => b !== block)
    .map((b) => sourceBox(b, page));
  for (const item of page.soundEffectReview?.regions ?? [])
    frames.push(bboxToPixelRect(item.bbox, page));
  return frames;
}
function registration(input: Input, owner: Mask) {
  const { edit, block } = input,
    { page, working, options } = edit,
    s = options.typographySegmentation;
  const word = sourceBox(block, page);
  if (!s || !readableWord(word)) return;
  const peers = otherFrames(page, block);

  const reading = registeredPrint(
    {
      page,
      bitmap: working.bitmap,
      reading: block.sourceText,
      owner,
      peers,
      word,
    },
    s,
  );
  if (reading && reading.peers.length !== peers.length) return;
  const print = reading?.print ?? longPrint(word, page, s);
  if (!print) return;
  const extended = longBounds(word, print, peers);
  if (!extended) return;
  const bounds = expandRect(extended, page.width, page.height, 4),
    gray = neutralCrop(working, bounds);
  if (gray)
    return { input, owner, word, bounds, gray, print, short: !!reading };
}
type Field = NonNullable<ReturnType<typeof registration>>;
export function registeredDialoguePrint(input: Input) {
  const owner = eligible(input);
  const proof = owner && registration(input, owner);
  if (proof?.short) return proof;
}
function center(p: Part) {
  return p.rect.y + p.rect.h / 2;
}
function roundStop(f: Field, p: Part) {
  const { word, bounds } = f,
    r = p.rect;
  const size = Math.max(r.w, r.h);
  return (
    p.area >= 7 &&
    center(p) + bounds.y > word.y + 0.68 * word.h &&
    Math.abs(bounds.x + r.x + r.w / 2 - word.x - word.w / 2) < 0.26 * word.w &&
    Math.min(r.w, r.h) >= Math.max(3, 0.7 * size) &&
    size <= 0.2 * word.w &&
    p.area >= 0.52 * r.w * r.h
  );
}
function shortPause(f: Field, parts: Part[]) {
  const { bounds, word } = f;
  if (
    !f.short ||
    word.h < 2 * word.w ||
    f.input.block.sourceDirection !== "vertical"
  )
    return;

  const dots = parts
    .filter((p) => roundStop(f, p))
    .sort((a, b) => center(a) - center(b));
  if (dots.length !== 3 || !regularPausePitch(dots)) return;
  const [a, b, c] = dots,
    pitch = (center(c) - center(a)) / 2;
  const heights = dots.map((p) => p.rect.h);
  const end = word.y + word.h - (bounds.y + c.rect.y + c.rect.h);
  if (
    end < 0 ||
    end > 0.66 * pitch ||
    pitch > 0.42 * word.w ||
    Math.max(...heights) > 1.8 * Math.min(...heights) ||
    Math.abs(c.rect.h - b.rect.h) > 2
  )
    return;
  if (clearedBody(f, center(a), pitch)) return dots;
}

// A short OCR box may leave every stop outside the detector. Require
// actual removal of the native strokes immediately preceding the pause.
function clearedBody(
  { input, bounds, gray, owner, print }: Field,
  start: number,
  pitch: number,
  column?: number,
) {
  let visible = 0,
    cleared = 0;
  for (let i = 0; i < gray.length; i++) {
    const dy = start - Math.floor(i / bounds.w);
    if (
      column !== undefined &&
      Math.abs((i % bounds.w) - column) > 1.75 * pitch
    )
      continue;
    if (gray[i] > 96 || dy < 0.7 * pitch || dy > 4 * pitch) continue;
    const x = bounds.x + (i % bounds.w),
      y = bounds.y + Math.floor(i / bounds.w);
    if (!read(print, x, y) || !read(owner, x, y)) continue;
    visible++;
    if (input.result[4 * (y * input.edit.page.width + x) + 1] >= 215) cleared++;
  }
  return (
    visible >= Math.max(32, 0.3 * pitch * pitch) && cleared > 0.72 * visible
  );
}
function insideWord({ word, bounds }: Field, r: Rect) {
  return (
    r.x >= word.x &&
    r.x + r.w <= word.x + word.w &&
    r.y + r.h <= bounds.y + bounds.h - 4
  );
}
function isolated(f: Field, p: Part) {
  const { input, bounds } = f,
    { page, working } = input.edit;
  const r = { ...p.rect, x: bounds.x + p.rect.x, y: bounds.y + p.rect.y };
  if (!insideWord(f, r)) return;
  const margin = expandRect(r, page.width, page.height, 2);
  if (margin.w !== r.w + 4 || margin.h !== r.h + 4) return;
  const before = neutralCrop(working, margin),
    now = neutralCrop({ bitmap: input.result, width: page.width }, margin);
  if (!before || !now) return;
  if (!supportedDot(now, before, margin, p.area)) return;
  const box = p.area <= 9 ? margin : expandRect(r, page.width, page.height, 1);
  return {
    bounds: box,
    data: new Uint8Array(box.w * box.h).fill(1),
    spread: 0,
  };
}
function supportedDot(
  now: Uint8Array,
  before: Uint8Array,
  margin: Rect,
  area: number,
) {
  let remaining = 0;
  for (let i = 0; i < now.length; i++) {
    const x = i % margin.w,
      y = Math.floor(i / margin.w);
    if (!x || !y || x === margin.w - 1 || y === margin.h - 1) {
      if (Math.min(before[i], now[i]) < 230) return;
    } else if (before[i] < 130 && now[i] < 145) remaining++;
  }
  return remaining >= 0.66 * area;
}

// Only a confirmed pause over blank paper can be completed. Model
// redraws (for example a hand outline between the dots) remain untouched.
export function trailingDialoguePause(input: Input) {
  if (
    !/[ぁ-ゖァ-ヺ\p{Script=Han}ー](?:\.\.\.|・・・|⋯)$/u.test(
      input.block.sourceText.normalize("NFKC").trim(),
    )
  )
    return [];

  const owner = eligible(input),
    f = owner && registration(input, owner);
  if (!f) return [];
  const parts = maskComponents(
    f.gray.map((v) => Number(v < 130)),
    f.bounds.w,
    f.bounds.h,
    3,
  );
  const dots = shortPause(f, parts) ?? typesetPause(f, parts);
  if (!dots) return [];
  const { options, page, working } = input.edit;
  if (
    !translatedQwenPage(
      {
        ...options,
        page,
        width: page.width,
        height: page.height,
        bitmap: working.bitmap,
      },
      bboxToPixelRect,
    )
  )
    return [];
  return dots.map((p) => isolated(f, p)).filter((mark) => mark !== undefined);
}
// A tall detector can extend beyond a clipped two-letter reading.
// Keep its measured geometry only for an independently witnessed run
// of six equal dots. This path cannot qualify the short hand-drawn case.
function longPrint(
  word: Rect,
  page: SoundEdit["page"],
  seg: NonNullable<SoundEdit["options"]["typographySegmentation"]>,
) {
  const hits = seg.detections.filter((d) => {
    if (d.label !== "text" && d.label !== "onomatopoeia") return false;
    const [x, y, r, b] = d.box;
    return rectsTouchOrOverlap(word, { x, y, w: r - x, h: b - y });
  });
  if (hits.length !== 1 || hits[0].label !== "text" || hits[0].score < 0.22)
    return;
  const [l, t, r, b] = hits[0].box;
  const gap = b - word.y - word.h;
  if (
    gap <= 0 ||
    gap > 1.2 * word.w ||
    Math.max(
      Math.abs(l - word.x),
      Math.abs(t - word.y),
      Math.abs(r - word.x - word.w),
    ) >
      0.16 * word.w
  )
    return;
  return nativeKoharuTextInstance(hits[0], page);
}
function longBounds(word: Rect, print: Mask, peers: Rect[]) {
  const bottom = Math.max(word.y + word.h, print.bounds.y + print.bounds.h);
  const extended = { ...word, h: bottom - word.y };
  if (!peers.some((q) => rectsTouchOrOverlap(extended, q))) return extended;
}

function firstDot(f: Field, part: Part) {
  const r = part.rect,
    { bounds, input, owner } = f;
  const x = bounds.x + r.x + Math.floor(r.w / 2),
    y = bounds.y + r.y + Math.floor(r.h / 2);
  return (
    read(owner, x, y) &&
    input.result[4 * (y * input.edit.page.width + x) + 1] >= 235
  );
}
function matchesEnd(f: Field, p: Part) {
  const r = p.rect,
    { bounds, word } = f;
  const dx = bounds.x + r.x + r.w / 2 - word.x;
  const vertical = f.input.block.sourceDirection === "vertical";
  const column = vertical
    ? Math.abs(dx - word.w / 2) < 0.2 * word.w
    : dx > 2 && dx < 0.24 * word.w;
  return (
    column &&
    center(p) + bounds.y > word.y + 0.2 * word.h &&
    Math.min(r.w, r.h) >= 2 &&
    Math.max(r.w, r.h) <= 7 &&
    p.area > 0.48 * r.w * r.h
  );
}
function typesetPause(f: Field, parts: Part[]) {
  const dots = parts
    .filter((p) => matchesEnd(f, p))
    .sort((a, b) => center(a) - center(b));
  if (dots.length !== 6 || !isStandaloneEllipsis(dots) || !firstDot(f, dots[0]))
    return;
  const y = center(dots[0]),
    pitch = (center(dots[5]) - y) / 5;
  if (pitch > 4 * dots[0].rect.h || pitch < 1.6 * dots[0].rect.h) return;
  if (clearedBody(f, y, pitch, dots[0].rect.x)) return dots;
}

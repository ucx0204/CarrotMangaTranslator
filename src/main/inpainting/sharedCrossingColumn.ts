import { compactGlyph, registeredReading } from "./crossingDialogueInk";
import { freshAutomaticReading } from "./sharedBalloonPaper";
import {
  automaticIdeogramDialogue,
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import type { PatternMaskContext as Context } from "./patternMaskContext";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  bboxToPixelRect,
  expandRect,
  pointInRect,
  mergeMaskIntoPage,
  resolveBlockSourceBboxInPixels as sourceBox,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { maskComponents } from "./rasterMasks";
import { distanceToMask } from "./pageMaskComposite";
import {
  readWindowMaskPixel as read,
  unionWindowMasks,
} from "./koharuTypographyMask";

type Block = PaperSelection["page"]["blocks"][number];
type Window = { model: Mask; composite: Mask };
type Mark = ReturnType<typeof maskComponents>[number];
function columnGeometry(b: Block, page: PaperSelection["page"]) {
  const word = sourceBox(b, page),
    em = b.sourceFontFacePx ?? 0;
  if (
    b.sourceDirection !== "vertical" ||
    em < 24 ||
    em > 96 ||
    word.w < 0.65 * em ||
    word.w > 2.2 * em ||
    word.h < 3.2 * em ||
    word.h > 12 * em
  )
    return;
  return { word, em };
}
function selected(o: PaperSelection, b: Block) {
  const dims = columnGeometry(b, o.page);
  const owner = o.sourceEraseConstraintsByBlock?.[b.id];
  if (!dims || !owner || owner.captionPaper || !o.typographySegmentation)
    return;
  const { word, em } = dims;
  if (!freshAutomaticReading(o, b, word) || !automaticIdeogramDialogue(o, b))
    return;
  const peers = o.page.blocks
    .filter((p) => p !== b)
    .map((p) => sourceBox(p, o.page));
  const reading = registeredReading(
    {
      page: o.page,
      bitmap: o.bitmap,
      word,
      peers,
      owner,
      reading: b.sourceText,
    },
    o.typographySegmentation,
  );
  if (!reading) return;
  const frame = expandRect(word, o.width, o.height, 12),
    gray = neutralCrop(o, frame);
  if (!gray) return;
  const others = Object.entries(o.sourceEraseConstraintsByBlock ?? {})
    .filter(([id]) => id !== b.id)
    .map(([, m]) => m);
  return { ...reading, em, word, gray, frame, others };
}
type Print = NonNullable<ReturnType<typeof selected>>;
function clipped(m: Mark, p: Print, slot: Window) {
  const { frame, em, word, peers, print, gray } = p,
    r = m.rect;
  if (
    m.area < 0.1 * em * em ||
    Math.min(r.w, r.h) < 0.47 * em ||
    Math.max(r.w, r.h) > 1.38 * em ||
    !compactGlyph(m, frame, word, peers)
  )
    return false;
  let captured = 0,
    dark = 0,
    detected = 0,
    missing = 0;
  for (let i = 0; i < m.data.length; i++)
    if (m.data[i]) {
      const u = r.x + (i % r.w),
        v = r.y + Math.floor(i / r.w),
        x = u + frame.x,
        y = v + frame.y;
      dark += Number(gray[v * frame.w + u] < 76);
      captured += read(slot.model, x, y);
      detected += read(print, x, y);
      if (!read(slot.composite, x, y)) missing++;
    }
  return (
    dark > 0.6 * m.area &&
    detected > 0.92 * m.area &&
    captured > 0.38 * m.area &&
    missing > 0.05 * m.area
  );
}
function inColumn(items: Mark[], em: number) {
  if (items.length < 3 || items.length > 10) return false;
  const rows = items.map((a) => a.rect).sort((a, b) => a.y - b.y);
  return rows.slice(1).every((r, i) => {
    const a = rows[i],
      pitch = (r.y + r.h / 2 - a.y - a.h / 2) / em;
    return (
      pitch >= 0.54 &&
      pitch <= 1.65 &&
      Math.abs(r.x + r.w / 2 - (a.x + a.w / 2)) < 0.54 * em
    );
  });
}
function additions(p: Print, slot: Window) {
  const {
    gray,
    frame: { w, h },
    word,
    frame,
    em,
  } = p;
  const marks = maskComponents(
    gray.map((v) => Number(v < 146)),
    w,
    h,
    Math.max(10, Math.floor(0.1 * em * em)),
  ).filter((m) => clipped(m, p, slot));
  if (!inColumn(marks, em)) return;
  const glyph = new Uint8Array(w * h);
  for (const m of marks) mergeMaskIntoPage(glyph, w, m.rect, m.data);
  const dist = distanceToMask(glyph, w, h),
    radius = Math.min(9, em * 0.135);
  const data = glyph.map((_, i) => {
    if (dist[i] > radius) return 0;
    const x = frame.x + (i % w),
      y = frame.y + Math.floor(i / w);
    if (
      !pointInRect({ x, y }, word) ||
      p.peers.some((r) => pointInRect({ x, y }, r)) ||
      p.others.some((m) => read(m, x, y))
    )
      return 0;
    return 1;
  });
  return { bounds: frame, data };
}
// A large cry crossing a balloon can be selected along with the adjacent
// line. An automatic partition may bisect several characters in that column.
// Admit only their measured ink and rim, preserving the actual model input.
export function completeCrossingColumn(
  o: PaperSelection,
  c: Context,
  i: number,
  blocks: readonly Block[],
  constraint: Mask,
) {
  const model = c.inpaintWindowMasks[i],
    composite = c.inpaintCompositeMasks[i];
  for (const b of blocks) {
    const p = selected(o, b);
    if (!p) continue;
    const patch = additions(p, { model, composite });
    if (!patch || !translatedQwenPage(o, bboxToPixelRect)) continue;
    c.inpaintCompositeMasks[i] = unionWindowMasks(composite, patch);
    c.inpaintWindowConstraints[i] = unionWindowMasks(constraint, patch);
    return true;
  }
}

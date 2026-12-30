import { captionParts } from "./ideogramSoundTip";
import { freeTitleArea, manualTitle } from "./ideogramReviewedTitle";
import { sameSoundFrame } from "../ideogramReviewedSound";
import type { SoundGeometry, SoundWindows } from "./ideogramSideCaption";
import type { RetrySoundEdit } from "./ideogramSoundResidue";
import type { PixelRect } from "./maskGeometry";
type Frame = {
  box: PixelRect;
  block: RetrySoundEdit["page"]["blocks"][number];
};
type Part = ReturnType<typeof captionParts>[number];
type Evidence = { raw: Buffer; prior?: Uint8Array };
type Tile = Evidence & {
  w: number;
  h: number;
  result: Buffer;
  working: Buffer;
  touch: Uint8Array;
  at: (j: number) => number;
  offset: (j: number) => number;
  dim: Uint8Array;
};
function tracked(
  { options: o }: RetrySoundEdit,
  { block: b }: Frame,
  c: SoundWindows,
) {
  if (
    c.validationBlockIds.length !== 1 ||
    o.blockIds?.length !== 1 ||
    o.blockIds[0] !== b.id ||
    !c.coverChecks?.get(b.id)?.protectedOnly ||
    o.excludedBlockIds?.length ||
    o.workflowDialogueRunId ||
    o.sourceEvidenceMode === "required"
  )
    return;
  return true;
}
function sourceFrame(edit: RetrySoundEdit, f: Frame, c: SoundWindows) {
  const { page, options: o } = edit,
    { block: b, box: r } = f,
    seg = o.typographySegmentation;
  if (!tracked(edit, f, c)) return;
  if (
    seg?.imageWidth !== page.width ||
    seg.imageHeight !== page.height ||
    seg.contextualText?.size ||
    !freeTitleArea({ ...o, page, width: page.width, height: page.height })
  )
    return;
  const approved = manualTitle(page, b);
  if (!approved || !sameSoundFrame(approved, b.bbox)) return;
  const hits = seg.detections.filter(
    ({ label, box: [x, y, u, v] }) =>
      label !== "panel" && x < r.x + r.w && y < r.y + r.h && u > r.x && v > r.y,
  );
  if (hits.length === 1 && hits[0].label === "text") return hits[0].box;
}
function eligible(
  edit: RetrySoundEdit,
  { box: r, block: b }: Frame,
  g: SoundGeometry,
) {
  if (
    r.w < 1.6 * r.h ||
    r.w > 5 * r.h ||
    r.h < 100 ||
    b.sourceDirection !== "horizontal" ||
    !b.translatedText?.trim()
  )
    return;
  const text = b.sourceText.normalize("NFKC");
  if (!/[[【(](?:原作|原案|作画|漫画|イラスト|脚本)/u.test(text)) return;
  const digits = text.match(/第\s*(\d{1,3})\s*[話章回]/u)?.[1];
  if (!digits) return;
  const { page } = edit;
  if (
    page.blocks.some(
      (t) =>
        t !== b && g.rectsTouchOrOverlap(r, g.bboxToPixelRect(t.bbox, page)),
    )
  )
    return;
  return digits.length;
}
function span(r: PixelRect, box: readonly number[]) {
  const [x, y, u, v] = box;
  const start = Math.round(x - r.x),
    end = Math.round(u - r.x);
  if (
    start < 0.19 * r.w ||
    start > 0.58 * r.w ||
    end - start < 0.48 * r.w ||
    end > r.w ||
    v - y < 0.55 * r.h
  )
    return;
  return { start, end };
}
function previous({ page: p, working: q, options: o }: RetrySoundEdit) {
  return (
    p.maskProvenance === "actual-mask" &&
    p.inpaintedImagePath === q.assetPath &&
    p.imagePath !== q.assetPath &&
    o.preserveExistingInpainting
  );
}
async function original(
  edit: RetrySoundEdit,
  r: PixelRect,
): Promise<Evidence | undefined> {
  const p = edit.page,
    q = edit.working;
  if (!p.inpaintedImagePath) {
    if (!p.inpaintMaskPath && !p.maskProvenance && q.assetPath === p.imagePath)
      return { raw: q.bitmap };
    return;
  }
  if (!previous(edit)) return;
  edit.options.signal?.throwIfAborted();
  try {
    return await priorEvidence(edit, r);
  } catch (_error) {
    // Losing an optional source comparison must not mask cancellation.
    edit.options.signal?.throwIfAborted();
    return;
  }
}
async function priorEvidence(edit: RetrySoundEdit, r: PixelRect) {
  const {
    page: p,
    working: q,
    options: o,
    loadMaskArtifact,
    loadPageImage,
  } = edit;
  if (!p.inpaintMaskPath || !loadMaskArtifact || !loadPageImage) return;
  const mask = p.inpaintMaskPath,
    stamp = p.updatedAt;
  const prior = await loadMaskArtifact(mask, p.width, p.height);
  o.signal?.throwIfAborted();
  const im = await loadPageImage(p.imagePath, o.decodeFallback);
  o.signal?.throwIfAborted();
  const { width, height } = im.getSize();
  if (
    width !== q.width ||
    height !== q.height ||
    prior.length !== width * height ||
    p.updatedAt !== stamp ||
    mask !== p.inpaintMaskPath
  )
    return;
  const raw = im.crop({ x: r.x, y: r.y, width: r.w, height: r.h }).toBitmap();
  if (raw.length === 4 * r.w * r.h) return { raw, prior };
}
function proof(
  edit: RetrySoundEdit,
  box: PixelRect,
  result: Buffer,
  a: Evidence,
) {
  const { w, h } = box,
    { width, bitmap: working } = edit.working;
  const at = (j: number) =>
    (box.y + Math.floor(j / w)) * width + box.x + (j % w);
  const offset = a.prior ? (j: number) => 4 * j : (j: number) => 4 * at(j);
  const dim = new Uint8Array(w * h);
  for (let j = 0; j < dim.length; j++) {
    const k = offset(j);
    dim[j] = Number(a.raw[k + 1] < 165);
  }
  return {
    ...a,
    w,
    h,
    at,
    offset,
    result,
    working,
    dim,
    touch: new Uint8Array(dim.length),
  };
}
// A large numeral sits between two smaller characters. The one inside
// the detected lines must already have been erased, not just detected.
function leading(a: Tile, parts: Part[], digits: number, left: number) {
  const { h } = a;
  const numerals = parts
    .filter(({ rect: r }) => r.x < left && r.h >= 0.3 * h)
    .sort((a, b) => a.rect.x - b.rect.x);
  if (numerals.length !== digits) return;
  const glyphs = parts.filter(({ rect: r }) => r.x < left && r.h < 0.3 * h);
  const first = glyphs[0];
  if (!first) return;
  const { rect: p, area } = first,
    u = numerals[0].rect;
  if (!balanced(p, u, area, h)) return;
  if (
    Math.abs(p.y + p.h / 2 - u.y - u.h / 2) > 0.5 * p.h ||
    numerals.some(
      ({ rect: r, area }) =>
        r.h < 1.5 * p.h ||
        r.h > 3.4 * p.h ||
        r.x + r.w > left - 2 ||
        area < 0.12 * r.w * r.h ||
        area > 0.83 * r.w * r.h,
    )
  )
    return;
  const cap = Math.max(...numerals.map(({ rect: r }) => r.y + r.h)) + 2;
  if (glyphs.some((z) => z !== first && z.area > 0.08 * area)) return;
  if (suffix(a, left, cap, p, area)) return { cap, unit: p.h };
}
function balanced(p: PixelRect, u: PixelRect, area: number, h: number) {
  return (
    p.w >= 0.65 * p.h &&
    p.w <= 1.35 * p.h &&
    area >= 0.14 * p.w * p.h &&
    area <= 0.65 * p.w * p.h &&
    p.h >= 0.12 * h &&
    p.x + p.w <= u.x &&
    u.x - p.x - p.w <= p.h
  );
}
function suffix(
  a: Tile,
  left: number,
  cap: number,
  p: PixelRect,
  area: number,
) {
  const { dim, w } = a;
  let erased = 0,
    other = 0;
  for (let y = 0; y < cap; y++)
    for (let x = left; x < left + p.h * 1.25; x++) {
      const i = x + y * w;
      if (!dim[i]) continue;
      if (y < p.y - 0.15 * p.h || y > p.y + 1.15 * p.h) other++;
      else if (a.result[4 * a.at(i) + 1] > 230) erased++;
    }
  return other <= area * 0.04 && erased >= area * 0.55 && erased <= area * 1.6;
}
function untouched(a: Tile, i: number, protectedMask?: Uint8Array) {
  const { raw, working, result, at, offset, prior } = a,
    j = at(i),
    k = offset(i),
    v = raw[k + 1];
  return (
    raw[k + 3] === 255 &&
    Math.max(Math.abs(v - raw[k]), Math.abs(v - raw[k + 2])) <= 8 &&
    !prior?.[j] &&
    !protectedMask?.[j] &&
    Math.abs(working[4 * j + 1] - v) <= 3 &&
    Math.abs(result[4 * j + 1] - v) <= 3
  );
}
function markHeading(
  a: Tile,
  cap: number,
  left: number,
  protectedMask?: Uint8Array,
) {
  const { w, raw, dim, offset, touch } = a;
  for (let y = 0; y < cap; y++)
    for (let x = 0; x < left; x++) {
      const i = y * w + x,
        k = offset(i),
        v = raw[k + 1];
      if (v === 255) continue;
      if (!untouched(a, i, protectedMask)) return;
      if (dim[i] && Math.min(x, y, left - 1 - x, cap - 1 - y) < 2) return;
      if (nearMark(dim, x, y, w)) touch[i] = 255;
      else if (v < 230) return;
    }
  return true;
}
function nearMark(d: Uint8Array, x: number, y: number, w: number) {
  for (let v = y - 5; v <= y + 5; v++)
    for (let u = Math.max(0, x - 5); u <= Math.min(x + 5, w - 1); u++)
      if (d[v * w + u]) return true;
  return false;
}
// Recover only the end of a connected printed character whose other
// strokes actually disappeared. Thin rules and separate ornaments stay put.
function residual(a: Tile, part: Part, unit: number, end: number) {
  const { rect: r, area, data } = part;
  if (
    r.x + r.w <= end ||
    r.x > end + 0.1 * unit ||
    r.h < unit * 0.35 ||
    Math.max(r.h / 1.15, r.w) > unit ||
    area < 0.04 * unit * unit
  )
    return;
  const indices = [];
  let gone = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const j = (r.y + Math.floor(i / r.w)) * a.w + r.x + (i % r.w);
    if (a.result[a.at(j) * 4 + 1] < 205) indices.push(j);
    else if (a.result[a.at(j) * 4 + 1] > 227) gone++;
  }
  if (indices.length >= 3 && gone >= area * 0.65) return indices;
}
function exposed(a: Tile, indices: number[], protectedMask?: Uint8Array) {
  const paper: number[] = [];
  const fill = new Set<number>();
  for (const i of indices) {
    if (!sample(a, i, paper, fill, protectedMask)) return;
  }
  if (paper.length < indices.length * 20 || indices.some((i) => !fill.has(i)))
    return;
  paper.sort((a, b) => a - b);
  const v = paper[paper.length >> 1];
  if (v < 232 || v - paper[Math.floor(paper.length * 0.1)] > 18) return;
  for (const i of fill) a.touch[i] = v;
}
function sample(
  a: Tile,
  i: number,
  paper: number[],
  fill: Set<number>,
  protectedMask?: Uint8Array,
) {
  const { w, h, result, offset, at, raw, prior } = a;
  const x = i % w,
    y = Math.floor(i / w);
  if (Math.min(x, y, w - 1 - x, h - 1 - y) < 4) return;
  for (let v = y - 4; v <= y + 4; v++)
    for (let u = x - 4; u <= x + 4; u++) {
      const j = v * w + u,
        k = at(j),
        d = raw[offset(j) + 1],
        tone = result[k * 4 + 1];
      if (Math.min(d, tone) > 218) paper.push(tone);
      if (
        Math.max(Math.abs(v - y), Math.abs(u - x)) > 2 ||
        Math.max(tone, d) >= 244 ||
        prior?.[k] ||
        protectedMask?.[k]
      )
        continue;
      if (Math.abs(d - tone) < 4) fill.add(j);
    }
  return true;
}
async function finish(
  edit: RetrySoundEdit,
  box: PixelRect,
  c: SoundWindows,
  result: Buffer,
  digits: number,
  limits: { start: number; end: number },
) {
  const source = await original(edit, box);
  if (!source) return;
  const a = proof(edit, box, result, source);
  const parts = captionParts(a.dim, a.w, a.h);
  const head = leading(a, parts, digits, limits.start);
  if (
    !head ||
    !markHeading(a, head.cap, limits.start, edit.options.protectedMask)
  )
    return;
  for (const part of parts) {
    const ids = residual(a, part, head.unit, limits.end);
    if (ids) exposed(a, ids, edit.options.protectedMask);
  }
  for (let j = 0; j < a.touch.length; j++) {
    if (!a.touch[j]) continue;
    const k = a.at(j);
    result.fill(a.touch[j], 4 * k, 4 * k + 3);
    c.pageMask[k] = 1;
  }
}
export function finishChapterHeading(
  edit: RetrySoundEdit,
  frames: Frame[],
  result: Buffer,
  c: SoundWindows,
  g: SoundGeometry,
) {
  if (frames.length !== 1) return;
  const f = frames[0],
    digits = eligible(edit, f, g);
  if (!digits) return;
  const box = sourceFrame(edit, f, c),
    limits = box && span(f.box, box);
  if (limits) return finish(edit, f.box, c, result, digits, limits);
}

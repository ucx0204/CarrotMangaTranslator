import { maskComponents } from "./rasterMasks";
import { mergeMaskIntoPage } from "./maskGeometry";
import {
  patchPaper,
  ownedPatch,
  neutralInk,
  type Crop,
} from "./ideogramPatchPaper";
import { restoreEdges } from "./ideogramHollowEdges";
import { extendRules } from "./ideogramHollowCrossing";

function validPixels(c: Crop, owner: Uint8Array) {
  const { width: w, height: h, stencil, original: src } = c;
  let marked = 0,
    ink = 0;
  for (let i = 0; i < stencil.length; i++) {
    if (!stencil[i]) continue;
    const x = i % w,
      y = Math.floor(i / w);
    if (Math.min(x, y, w - 1 - x, h - 1 - y) < 12) return;
    if (!owner[i] || !neutralInk(src, 4 * i)) return;
    marked++;
    if (src[4 * i + 1] < 148) ink++;
  }
  return marked <= 65000 && marked >= 10600 && ink >= 0.5 * marked ? marked : 0;
}

type Part = ReturnType<typeof maskComponents>[number];
type Span = { x: number; y: number };
// A hollow sound has a broad white interior bounded by two dark strokes of
// the same detected component. Do not close spaces between unrelated marks.
function whiteSpan(c: Crop, owner: Uint8Array, a: number, k: number) {
  if (k - a < 2 || k - a > 37) return 0;
  let bright = 0;
  for (let s = a; s < k; s++)
    if (c.original[4 * s + 1] > 219 && owner[s]) bright++;
  return bright > 0.74 * (k - a) ? bright : 0;
}
function pairedRow(
  c: Crop,
  owner: Uint8Array,
  p: Part,
  selected: Uint8Array,
  j: number,
) {
  const { x, y, w } = p.rect,
    z = (y + j) * c.width + x;
  let prev = -1,
    white = 0;
  const centers: number[] = [];
  for (let i = 0; i < w; i++) {
    const k = z + i;
    if (!p.data[j * w + i] || c.original[4 * k + 1] >= 148) continue;
    const count = prev < 0 ? 0 : whiteSpan(c, owner, z + prev + 1, k);
    if (count) {
      selected.fill(1, z + prev + 1, k);
      white += count;
      if (count >= 4) centers.push(0.5 * (prev + i));
    }
    prev = i;
  }
  return { centers, white };
}
// Track either edge of the columns so a mirrored or forked stroke has the
// same evidence. Isolated rectangles and ordinary vertical type do not qualify.
function stem(track: Span[], x: number, y: number) {
  const prev = track[track.length - 1];
  if (prev && (y - prev.y > 2 || Math.abs(x - prev.x) > 2.4 * (y - prev.y)))
    track.length = 0;
  track.push({ x, y });
  const first = track[0];
  return track.length >= 38 && Math.abs(x - first.x) > 0.12 * (y - first.y);
}
function spanPrint(c: Crop, owner: Uint8Array, p: Part, selected: Uint8Array) {
  const left: Span[] = [],
    right: Span[] = [];
  let added = 0,
    slope = false;
  for (let j = 0; j < p.rect.h; j++) {
    const row = pairedRow(c, owner, p, selected, j);
    added += row.white;
    if (row.centers.length === 0 || slope) continue;
    slope =
      stem(left, row.centers[0], j) ||
      stem(right, row.centers[row.centers.length - 1], j);
  }
  return { added, tall: slope && p.rect.h > p.rect.w * 1.18 };
}
function rimMask(c: Crop, owner: Uint8Array) {
  const { width: w, height: h, stencil } = c;
  if (
    w * h > 1024 * 768 ||
    owner.length !== w * h ||
    stencil.length !== w * h ||
    c.original.length !== w * h * 4
  )
    return;
  const marked = validPixels(c, owner);
  if (!marked) return;
  const parts = maskComponents(stencil, w, h, 0.04 * marked);
  if (parts.length < 2 || parts.length > 9) return;
  const selected = new Uint8Array(w * h);
  let added = 0,
    tall = 0;
  for (const p of parts) {
    mergeMaskIntoPage(selected, w, p.rect, p.data);
    const edge = spanPrint(c, owner, p, selected);
    added += edge.added;
    tall += Number(edge.tall);
  }
  if (tall < 2 || added < 0.1 * marked) return;
  return ownedPatch(c, selected, owner);
}

// The model receives this only after a copied edit. Nothing from the
// provisional paper can bypass verification or the final composite mask.
export function prepareHollowReference(c: Crop, owner: Uint8Array) {
  const mask = rimMask(c, owner);
  if (!mask) return;
  const draft = patchPaper(c, mask);
  restoreEdges(c, draft, mask, owner);
  extendRules(c, draft, mask, owner);
  return draft;
}

import type {
  ComicPageDetection,
  ComicPageDetectionResult,
  KoharuInstanceMask,
} from "./contracts";

type Candidate = ComicPageDetection & { mask: KoharuInstanceMask };
function entirelyInside(a: ComicPageDetection, p: ComicPageDetection) {
  const [l, t, r, b] = a.box,
    [x, y, u, v] = p.box;
  return x < l && u > r && y < t && v > b;
}
function aloneInPanel(page: ComicPageDetectionResult, a: Candidate) {
  const [l, t, r, b] = a.box;
  let owner: ComicPageDetection | undefined;
  for (const p of page.detections) {
    if (p === a) continue;
    const [x, y, u, v] = p.box;
    if (x >= r || u <= l || y >= b || v <= t) continue;
    if (p.label !== "panel" || owner || p.score < 0.8) return;
    if (!entirelyInside(a, p)) return;
    owner = p;
  }
  return owner;
}
function matched(a: Candidate, b: Candidate, w: number) {
  const [x, y, r, z] = a.box,
    [p, q, s, t] = b.box;
  const narrow = Math.min(r - x, s - p),
    wide = Math.max(r - x, s - p);
  const len = Math.min(z - y, t - q);
  return (
    narrow > wide * 0.73 &&
    Math.abs(x - p) > w * 0.38 &&
    Math.max(Math.abs(t - z), Math.abs(y - q)) < 0.12 * len
  );
}
// Count support separately at every height. A single dense subtitle cannot
// justify a strip across a drawing. Narrow vertical rules can punctuate an
// otherwise broad run of letters, but cannot account for most of the run.
function bandEvidence(
  d: Candidate,
  page: ComicPageDetectionResult,
  bitmap: Uint8Array,
  y: number,
  b: number,
) {
  const [left, , right] = d.box.map(Math.round);
  const { imageWidth: w, imageHeight: h } = page;
  let ink = 0,
    support = 0,
    outline = 0,
    min = right,
    max = left,
    rows = 0;
  const mask = d.mask,
    step = Math.max(2, Math.round((right - left) * 0.05));
  for (let j = y; j < b; j++) {
    const row = Math.floor(((j + 0.5) * mask.height) / h) * mask.width;
    let printed = false;
    for (let i = left; i < right; i++) {
      if (!(mask.logits[row + Math.floor(((i + 0.5) * mask.width) / w)] > 0))
        continue;
      support++;
      const k = 4 * (j * w + i);
      if (Math.max(bitmap[k], bitmap[k + 1], bitmap[k + 2]) > 122) continue;
      printed = true;
      ink++;
      min = Math.min(min, i);
      max = Math.max(max, i);
      if (Math.max(bitmap[k - 4 * step + 1], bitmap[k + 4 * step + 1]) > 218)
        outline++;
    }
    if (printed) rows++;
  }
  const width = right - left;
  if (
    ink < Math.max(support * 0.23, (b - y) * width * 0.024) ||
    rows < (b - y) * 0.46 ||
    outline < ink * 0.24
  )
    return 0;
  return max - min >= width * 0.39 && max - min < width * 0.92 ? 2 : 1;
}
function repeatedInk(
  d: Candidate,
  page: ComicPageDetectionResult,
  bitmap: Uint8Array,
) {
  const [, y, , b] = d.box,
    step = (b - y) / 12;
  let full = 0;
  for (let i = 0; i < 12; i++) {
    const level = bandEvidence(
      d,
      page,
      bitmap,
      Math.round(y + i * step),
      Math.round(y + (i + 1) * step),
    );
    if (!level) return false;
    if (level === 2) full++;
  }
  return full >= 8;
}
export function pairedPrint(
  page: ComicPageDetectionResult,
  bitmap: Uint8Array,
  columns: Candidate[],
) {
  const pair = columns.filter((d) => d.score >= 0.58);
  if (pair.length !== 2 || !matched(pair[0], pair[1], page.imageWidth))
    return [];
  const panel = aloneInPanel(page, pair[0]);
  if (!panel || panel !== aloneInPanel(page, pair[1])) return [];
  if (!pair.every((d) => repeatedInk(d, page, bitmap))) return [];
  return pair;
}

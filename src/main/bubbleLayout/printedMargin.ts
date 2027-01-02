import { pairedPrint } from "./pairedPanelPrint";
import type {
  ComicPageDetection,
  ComicPageDetectionResult,
  KoharuInstanceMask,
} from "./contracts";

type Size = Pick<ComicPageDetectionResult, "imageWidth" | "imageHeight">;
type Candidate = ComicPageDetection & { mask: KoharuInstanceMask };
export function possibleMarginColumn(
  d: ComicPageDetection,
  page: Size,
): d is Candidate {
  if (d.label !== "text" || !d.mask || d.mask.strip || d.reviewAsDrawing)
    return false;
  return fitsColumn(d, page);
}
function fitsColumn(d: ComicPageDetection, page: Size) {
  const [x, y, r, b] = d.box,
    { imageWidth: w, imageHeight: h } = page;
  const a = r - x,
    long = b - y;
  return (
    a >= 14 &&
    a <= w * 0.067 &&
    a < 196 &&
    long >= 0.385 * h &&
    long <= 0.84 * h &&
    long >= a * 10 &&
    (r < w * 0.24 || x > w * 0.76) &&
    x > 10 &&
    r < w - 10 &&
    y >= 0 &&
    b <= h
  );
}
// Only the corner of a tilted caption may reach into the rectangular box
// around a rounded balloon. Shared ink is always a veto.
function separateMasks(a: Candidate, b: ComicPageDetection) {
  const other = b.mask,
    mask = a.mask;
  if (
    !other ||
    other.strip ||
    mask.width !== other.width ||
    mask.height !== other.height
  )
    return false;
  for (let i = 0; i < mask.logits.length; i++) {
    if (mask.logits[i] > 0 && other.logits[i] > 0) return false;
  }
  return true;
}
function gutter(page: ComicPageDetectionResult, d: Candidate) {
  const [x, y, r, b] = d.box;
  if (Math.min(r, page.imageWidth - x) >= page.imageWidth * 0.14) return;
  let threshold = 3;
  for (const p of page.detections) {
    if (p === d) continue;
    const [l, t, a, z] = p.box;
    const intrusion = Math.min(r, a) - Math.max(l, x);
    if (intrusion <= 0 || y >= z || t >= b) continue;
    if (p.label === "panel" && intrusion <= (r - x) * 0.12) continue;
    if (
      p.label !== "bubble" ||
      intrusion > (r - x) * 0.21 ||
      !separateMasks(d, p)
    )
      return;
    threshold = Math.max(threshold, (b - y) * 0.021);
  }
  return threshold;
}
type Stripe = {
  peaks: number[];
  width: number;
  height: number;
  ink: number;
  dark: number;
  marked: number;
};
function regular(s: Stripe, minimum = 8) {
  const bands: number[] = [];
  let last = 0,
    empty = 0,
    blank = 0,
    occupied = 0;
  for (const n of s.peaks) {
    if (n) {
      last++;
      occupied++;
      empty = 0;
      continue;
    }
    blank = Math.max(blank, ++empty);
    if (last) bands.push(last);
    last = 0;
  }
  if (last) bands.push(last);
  if (blank > 0.9 * s.width || occupied < 0.56 * s.height || bands.length < 10)
    return false;
  // Several vertically stacked panels can look like a single dense rail on
  // the mask grid. Require repeated source-sized glyphs in an open gutter.
  const normal = bands.filter(
    (n) => n >= 0.53 * s.width && n <= 1.45 * s.width,
  );
  return (
    normal.length >= minimum &&
    normal.reduce((a, b) => a + b, 0) > 0.55 * occupied &&
    bands.every(
      (n, i) =>
        n < 2.25 * s.width ||
        (i === bands.length - 1 &&
          n < 2.6 * s.width &&
          s.peaks.slice(-n).every((v) => v < 0.39 * s.width)),
    )
  );
}
function isolatedInk(s: Stripe, counts: Uint16Array, threshold: number) {
  const a = counts.findIndex((n) => n >= threshold);
  let b = counts.length - 1;
  while (b > 0 && counts[b] < threshold) b--;
  if (a < 2 || b >= s.width - 2 || b - a + 1 < 0.51 * s.width) return false;
  if (
    s.ink < 0.08 * s.width * s.height ||
    s.dark < s.ink * 0.48 ||
    s.marked < s.ink * 0.67
  )
    return false;
  if (counts.some((n) => n > s.height * 0.79)) return false;
  return regular({ ...s, width: b - a + 1 });
}
function measureStripe(
  page: ComicPageDetectionResult,
  d: Candidate,
  bitmap: Uint8Array,
) {
  const [x, y, r, b] = d.box.map(Math.round),
    width = r - x,
    height = b - y;
  const mask = d.mask,
    { imageWidth: w, imageHeight: h } = page;
  const s: Stripe = { width, height, peaks: [], ink: 0, dark: 0, marked: 0 };
  const counts = new Uint16Array(width);
  for (let j = y; j < b; j++) {
    let n = 0;
    const offset = Math.floor(((j + 0.5) * mask.height) / h) * mask.width;
    for (let i = x; i < r; i++) {
      const a = (j * w + i) * 4;
      const v = Math.max(bitmap[a], bitmap[a + 1], bitmap[a + 2]);
      if (v >= 145) continue;
      counts[i - x]++;
      n++;
      s.ink++;
      if (v <= 75) s.dark++;
      if (mask.logits[offset + Math.floor(((i + 0.5) * mask.width) / w)] > 0)
        s.marked++;
    }
    s.peaks.push(n);
  }
  return { s, counts };
}

function outsideCaption(page: ComicPageDetectionResult, d: Candidate) {
  const [x, y, r, b] = d.box;
  if (
    Math.min(r, page.imageWidth - x) > 0.085 * page.imageWidth ||
    b - y < 14 * (r - x) ||
    d.score < 0.3
  )
    return false;
  return !page.detections.some((other) => {
    if (other === d || other.label === "panel") return false;
    const [l, t, u, v] = other.box;
    // Matching rails at opposite page edges need the shared panel proof.
    if (possibleMarginColumn(other, page) && Math.abs(t - y) < 0.15 * (b - y))
      return true;
    return l < r && x < u && t < b && y < v;
  });
}

// A panel's bounding box may extend across an outside caption. Thin rules
// beside it can also fill every scanline. Find the printed band between two
// clear paper gaps and remeasure it without the rules. Do not move masks.
function framedPrint(
  page: ComicPageDetectionResult,
  d: Candidate,
  bitmap: Uint8Array,
  counts: Uint16Array,
) {
  const [x, y, r, b] = d.box.map(Math.round);
  const h = b - y;
  const body = (v: number) => v >= 0.095 * h && v < 0.78 * h;
  const a = counts.findIndex(body);
  let z = counts.length - 1;
  while (z > a && !body(counts[z])) z--;
  if (a < 3 || z >= counts.length - 3 || z - a + 1 < 0.6 * (r - x))
    return false;
  const gaps = [counts[a - 3], counts[a - 2], counts[z + 2], counts[z + 3]];
  if (gaps.some((c) => c > 0.018 * h)) return false;
  const { s, counts: band } = measureStripe(
    page,
    { ...d, box: [x + a - 1, y, x + z + 2, b] },
    bitmap,
  );
  return (
    s.ink >= 0.31 * s.width * h &&
    s.dark >= 0.73 * s.ink &&
    s.marked >= 0.78 * s.ink &&
    // Repeated bars can have perfectly regular pitch and large ink area.
    new Set(s.peaks).size >= 8 &&
    band.every((c) => c < 0.79 * h) &&
    regular(s, 14)
  );
}

function printIn(
  page: ComicPageDetectionResult,
  d: Candidate,
  bitmap: Uint8Array,
) {
  const threshold = gutter(page, d);
  const outside = outsideCaption(page, d);
  if (threshold === undefined && !outside) return false;
  const { s, counts } = measureStripe(page, d, bitmap);
  if (threshold !== undefined && isolatedInk(s, counts, threshold)) return true;
  if (threshold !== undefined && !counts.some((c) => c >= 0.94 * s.height))
    return false;
  return outside && framedPrint(page, d, bitmap, counts);
}
// The original bitmap can confirm a caption in the outer gutter or two
// corresponding columns inside one panel. Leave the cached detector intact.
export function reviewMarginColumns(
  page: ComicPageDetectionResult,
  bitmap: Uint8Array,
) {
  const columns = page.detections.filter((d): d is Candidate =>
    possibleMarginColumn(d, page),
  );
  if (!columns.length) return page;
  const pair = pairedPrint(page, bitmap, columns);
  let changed: ComicPageDetection[] | undefined;
  for (const d of columns) {
    const paired = pair.includes(d);
    if (!paired && !printIn(page, d, bitmap)) continue;
    changed ??= page.detections.slice();
    changed[page.detections.indexOf(d)] = {
      ...d,
      verifiedColumn: paired ? "pair" : "margin",
    };
  }
  return changed ? { ...page, detections: changed } : page;
}

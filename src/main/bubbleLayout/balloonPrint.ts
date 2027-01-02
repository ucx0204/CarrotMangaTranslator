import { consumeMaskRuns } from "../maskRowRuns";
import type {
  ComicDetectionBox as Box,
  ComicPageDetection,
  ComicPageDetectionResult as Page,
  KoharuInstanceMask,
} from "./contracts";

type Balloon = ComicPageDetection & { mask: KoharuInstanceMask };
type Source = {
  bitmap: Uint8Array;
  width: number;
  height: number;
  scale: number;
  claimed: Box[];
};

export function possibleBalloonPrint(d: ComicPageDetection): d is Balloon {
  const mask = d.mask;
  return (
    d.label === "bubble" &&
    d.score >= 0.61 &&
    !!mask &&
    !mask.strip &&
    mask.width > 0 &&
    mask.height > 0 &&
    mask.width * mask.height === mask.logits.length
  );
}

function value(bitmap: Uint8Array, pixel: number) {
  const i = 4 * pixel;
  return Math.max(bitmap[i], bitmap[i + 1], bitmap[i + 2]);
}

// Mask logits for a bubble can extend into the frame. Keep the source
// pixels, not the area of its rectangle, as evidence. A detected effect
// or a rejected text instance is never a second chance at dialogue here.
function leftover(s: Source, mask: KoharuInstanceMask, box: Box) {
  const [l, t, r, b] = box;
  const w = r - l;
  const ink = new Uint8Array(w * (b - t));
  const col = new Uint32Array(w);
  for (let x = l; x < r; x++)
    col[x - l] = Math.floor(((x + 0.5) * mask.width) / s.width);
  for (let y = t; y < b; y++) {
    const row = Math.floor(((y + 0.5) * mask.height) / s.height) * mask.width;
    for (let x = l; x < r; x++) {
      if (
        mask.logits[row + col[x - l]] > 0 &&
        value(s.bitmap, y * s.width + x) < 148
      )
        ink[(y - t) * w + x - l] = 1;
    }
  }
  for (const [x, y, u, v] of s.claimed) {
    if (x >= r || u <= l) continue;
    for (let j = Math.max(y, t); j < Math.min(v, b); j++) {
      const row = (j - t) * w - l;
      ink.fill(0, row + Math.max(x, l), row + Math.min(u, r));
    }
  }
  return ink;
}

// Join strokes across small character gaps on a coarse, anisotropic grid.
// Recover each component's actual bounds from its original ink runs.
function strokeGroups(ink: Uint8Array, box: Box, scale: number) {
  const [l, t, r, b] = box;
  const w = r - l;
  const dx = Math.max(2, Math.round(3 * scale));
  const dy = Math.max(4, Math.round(7 * scale));
  const cols = Math.ceil(w / dx) + 1;
  const rows = Math.ceil((b - t) / dy) + 1;
  const grid = new Uint8Array(cols * rows);
  for (let y = 0; y < b - t; y++) {
    const row = Math.floor(y / dy) * cols;
    for (let x = 0; x < w; x++) {
      if (!ink[y * w + x]) continue;
      const i = row + Math.floor(x / dx);
      grid[i] = grid[i + 1] = grid[i + cols] = grid[i + cols + 1] = 1;
    }
  }
  const groups: Box[] = [];
  consumeMaskRuns(grid, cols, rows, 8, 6, (runs, _area, rect) => {
    if ((rect.w - 1) * dx < 7 * scale || (rect.h - 1) * dy < 7 * scale) return;
    let x = w,
      y = b - t,
      u = 0,
      v = 0;
    for (let k = 0; k < runs.length; k += 2) {
      const left = runs[k] % cols;
      const top = Math.floor(runs[k] / cols) * dy;
      const end = Math.min(w, (left + runs[k + 1] - runs[k] - 1) * dx);
      for (let j = top; j < Math.min(b - t, top + dy); j++) {
        const start = j * w;
        const row = ink.subarray(start + left * dx, start + end);
        const first = row.indexOf(1);
        if (first === -1) continue;
        x = Math.min(x, left * dx + first);
        y = Math.min(y, j);
        u = Math.max(u, left * dx + row.lastIndexOf(1) + 1);
        v = Math.max(v, j + 1);
      }
    }
    if (u - x >= 6 * scale && v - y >= 7 * scale)
      groups.push([l + x, t + y, l + u, t + v]);
  });
  return groups;
}

function join(a: Box, b: Box): Box {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ];
}

function adjacent(a: Box, b: Box, columns: boolean) {
  const aw = a[2] - a[0],
    bw = b[2] - b[0];
  const em = Math.max(aw, bw);
  const dx = Math.max(a[0], b[0]) - Math.min(a[2], b[2]);
  const dy = Math.max(a[1], b[1]) - Math.min(a[3], b[3]);
  if (!columns) return -dx >= 0.55 * Math.min(aw, bw) && dy <= 1.05 * em;
  return (
    dx >= 0 &&
    dx <= 0.8 * em &&
    Math.min(aw, bw) >= 0.55 * em &&
    dy < 0 &&
    Math.abs(a[1] - b[1]) <= em
  );
}

function cluster(first: Box, remaining: Set<Box>, columns: boolean) {
  const members = [first];
  for (const member of members)
    for (const other of remaining)
      if (adjacent(member, other, columns)) {
        members.push(other);
        remaining.delete(other);
      }
  return members.reduce(join);
}

function group(boxes: Box[], columns: boolean) {
  const result: Box[] = [];
  const remaining = new Set(boxes);
  for (const first of remaining) {
    remaining.delete(first);
    result.push(cluster(first, remaining, columns));
  }
  return result;
}

// Large type can leave a whole character gap between strokes. Follow a
// confirmed column only through isolated rows on the same white paper.
// Stop at a frame touching either side, or at the balloon boundary.
function extendLargeType(s: Source, box: Box, bounds: Box) {
  const [x, y, u, v] = box;
  const em = u - x;
  if (em < 40 * s.scale || v - y < 1.8 * em) return box;
  const pad = Math.ceil(0.12 * em);
  const l = x - pad,
    r = u + pad;
  if (l < bounds[0] || r > bounds[2]) return box;
  const candidate: Box = [...box];
  followColumn(s, bounds, candidate, -1);
  followColumn(s, bounds, candidate, 1);
  return printed(s, candidate) ? candidate : box;
}

function rowSpan(s: Source, j: number, l: number, r: number) {
  let a = r,
    b = l;
  for (let i = l; i < r; i++) {
    if (value(s.bitmap, j * s.width + i) >= 148) continue;
    a = Math.min(a, i);
    b = i + 1;
  }
  return [a, b];
}

function followColumn(s: Source, bounds: Box, candidate: Box, step: number) {
  const [x, y, u, v] = candidate;
  const em = u - x,
    pad = Math.ceil(0.12 * em);
  const l = Math.max(bounds[0], x - pad),
    r = Math.min(bounds[2], u + pad);

  const start = step < 0 ? y - 1 : v;
  let last = start - step;
  for (let j = start; j >= bounds[1] && j < bounds[3]; j += step) {
    if (Math.abs(j - last) > 0.48 * em || Math.abs(j - start) > 3 * em) break;
    const [a, b] = rowSpan(s, j, l, r);
    if (a < l + 2 || b > r - 2) break;
    if (b <= a) continue;
    last = j;
    candidate[0] = Math.min(candidate[0], a);
    candidate[2] = Math.max(candidate[2], b);
    if (step < 0) candidate[1] = j;
    else candidate[3] = j + 1;
  }
}

function possibleColumn(s: Source, box: Box) {
  const [x, y, u, v] = box,
    w = u - x,
    h = v - y,
    d = s.scale;
  if (
    w < 10 * d ||
    w > 218 * d ||
    h < 26 * d ||
    h > 600 * d ||
    h < 0.8 * w ||
    h > 19 * w
  )
    return false;
  return !s.claimed.some(
    ([l, t, r, b]) =>
      Math.max(0, Math.min(r, u) - Math.max(x, l)) *
        Math.max(0, Math.min(b, v) - Math.max(t, y)) >
      0.045 * w * h,
  );
}

function printed(s: Source, box: Box) {
  if (!possibleColumn(s, box)) return false;
  const [x, y, u, v] = box;
  const w = u - x,
    h = v - y,
    n = w * h;
  const p = Math.max(2, Math.round(4 * s.scale));
  if (x < p || y < p || u + p > s.width || v + p > s.height) return false;
  const { ink, white, dark, count, outside, shaded } = columnContrast(
    s,
    box,
    p,
  );
  const d = s.scale;
  if (
    shaded > 0.1 * ((w + 2 * p) * (h + 2 * p) - n) ||
    count < Math.max(54 * d * d, n * 0.04) ||
    count > n * 0.66 ||
    outside > 0.025 * count ||
    white < 0.25 * n ||
    dark < 0.45 * count
  )
    return false;
  return hasCharacters(ink, w, h, d);
}

function columnContrast(s: Source, [x, y, u, v]: Box, p: number) {
  const w = u - x;
  const ink = new Uint8Array(w * (v - y));
  let white = 0,
    dark = 0,
    count = 0,
    outside = 0,
    shaded = 0;
  for (let j = y - p; j < v + p; j++)
    for (let i = x - p; i < u + p; i++) {
      const c = value(s.bitmap, j * s.width + i);
      if (i < x || i >= u || j < y || j >= v) {
        outside += Number(c < 178);
        shaded += Number(c < 230);
        continue;
      }
      if (c > 230) white++;
      if (c < 75) dark++;
      if (c < 148) {
        ink[(j - y) * w + i - x] = 1;
        count++;
      }
    }
  return { ink, white, dark, count, outside, shaded };
}

function hasCharacters(ink: Uint8Array, w: number, h: number, d: number) {
  let letters = 0,
    parts = 0;
  consumeMaskRuns(ink, w, h, 8, Math.max(2, 3 * d * d), (_, area, r) => {
    parts++;
    if (r.w >= 5 * d && r.h >= 7 * d && area >= 20 * d * d) letters++;
  });
  return letters >= 2 || (letters === 1 && parts >= 3 && h >= 1.6 * w);
}

function readings(s: Source, balloon: Balloon, box: Box) {
  const ink = leftover(s, balloon.mask, box);
  if (!ink.includes(1)) return [];
  const strokes = strokeGroups(ink, box, s.scale);
  if (strokes.length > 64) return [];
  const columns = group(
    strokes.filter((b) => printed(s, b)),
    false,
  );
  return group(
    columns.map((c) => extendLargeType(s, c, box)),
    true,
  );
}

function balloonArea(s: Source, [l, t, r, b]: Box) {
  if (
    l < 0 ||
    t < 0 ||
    r > s.width ||
    b > s.height ||
    Math.min(r - l, b - t) < 28 * s.scale
  )
    return 0;
  const a = (r - l) * (b - t);
  return a <= 0.28 * s.width * s.height ? a : 0;
}

/** Read only the unclaimed ink of opaque, full-page Japanese balloons.
 * Never change the cached detections or grant a filled box an erase mask. */
export function balloonPrint(page: Page, bitmap: Uint8Array): Box[] {
  const { imageWidth: width, imageHeight: height, detections } = page;
  const scale = Math.max(width, height) / 1920;
  if (scale < 0.32 || scale > 4 || bitmap.length !== 4 * width * height)
    return [];
  const claimed = detections
    .filter((d) => d.label === "text" || d.label === "onomatopoeia")
    .map((d) => d.box.map(Math.round) as Box);
  const s = { bitmap, width, height, scale, claimed };
  const boxes: Box[] = [];
  let budget = Math.min(width * height, 8_000_000);
  for (const d of detections) {
    if (!possibleBalloonPrint(d)) continue;
    const box = d.box.map(Math.round) as Box;
    const area = balloonArea(s, box);
    if (!area || area > budget) continue;
    budget -= area;
    boxes.push(...readings(s, d, box));
    if (boxes.length > 8) return [];
  }
  return boxes;
}

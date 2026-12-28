import type { InpaintingWindowMask } from "./inpaintingEngine";
import type { PixelRect } from "./maskGeometry";
import {
  repeatedPaperMarks,
  hasLetterBody,
  detached,
} from "./flatDialoguePaper";
import {
  measureBalloonStrokes,
  type InkPart as Part,
} from "./qwenBalloonStrokes";
type Caption = {
  width: number;
  source: Buffer;
  bitmap: Buffer;
  word: PixelRect;
  frame: PixelRect;
  core: InpaintingWindowMask;
  model: InpaintingWindowMask;
  writable: (x: number, y: number) => boolean;
  balloonCenter: number;
  boundary: (x: number, y: number, side: number) => boolean;
  inWord: (x: number, y: number) => boolean;
};
type Grid = Caption & ReturnType<typeof measureBalloonStrokes>;

function neutral(image: Buffer, p: number) {
  return (
    image[p + 3] === 255 &&
    image[p] === image[p + 1] &&
    image[p] === image[p + 2]
  );
}
// Measure this bounded frame only. Coloured output or transparency makes
// both the contour and the paper estimate ambiguous.
function sourceTone(s: Caption) {
  const {
    source,
    bitmap,
    frame: { x, y, w, h },
    width,
  } = s;
  const tone = new Uint8Array(w * h);
  let white = 0,
    dark = 0;
  for (let j = 0; j < h; j++) {
    let p = 4 * ((y + j) * width + x);
    for (let i = 0; i < w; i++, p += 4) {
      const v = source[p + 1];
      if (!neutral(source, p) || !neutral(bitmap, p)) return;
      white += Number(v > 251);
      dark += Number(v < 150);
      tone[j * w + i] = v;
    }
  }
  if (
    white > 0.68 * tone.length &&
    dark > 0.02 * tone.length &&
    dark < 0.18 * tone.length
  )
    return tone;
}

function arcRow(s: Grid, p: Part, j: number) {
  const { rect: r, data } = p,
    off = j * r.w;
  const row = data.subarray(off, off + r.w),
    a = row.indexOf(1),
    b = row.lastIndexOf(1);
  if (a < 0 || b - a > 4 || row.subarray(a, b + 1).includes(0)) return;
  const x = s.frame.x + r.x,
    y = s.frame.y + r.y + j;
  let dark = 0;
  for (let u = x + a; u <= x + b; u++) {
    if (s.owned[(r.y + j) * s.frame.w + u - s.frame.x]) return;
    dark += Number(s.source[4 * (y * s.width + u) + 1] < 150);
  }
  const mid = x + (a + b) / 2;
  return { x: mid, y, dark, inside: s.writable(Math.round(mid), y) };
}

type Row = NonNullable<ReturnType<typeof arcRow>>;
function arcRows(s: Grid, p: Part, top: boolean) {
  const { rect: r } = p;
  if (r.h < 32 || r.w > r.h || p.area < 1.3 * r.h || p.area > 4 * r.h) return;
  const points: Row[] = [];
  for (let j = 0; j < r.h; j++) {
    const row = arcRow(s, p, top ? j : r.h - 1 - j);
    if (!row || (j > 0 && Math.abs(row.x - points[j - 1].x) > 1.5)) return;
    points.push(row);
  }
  return points;
}
// Each row is an observed slice of the original stroke. The two detached
// ends can never supply samples from the empty interval between them.
function arc(s: Grid, p: Part, top: boolean, side: number) {
  const points = arcRows(s, p, top);
  if (!points) return;
  const h = points.length,
    end = points[h - 1],
    start = points[0];
  if (
    !end.inside ||
    points.findIndex((q) => q.inside) < 12 ||
    points.filter((q) => q.inside).length < 8
  )
    return;
  if (points.filter((q) => q.dark).length < 0.9 * h) return;
  if (points.filter((q) => s.boundary(q.x, q.y, side)).length < 0.8 * h) return;
  if ((start.x - end.x) * side < 4 || Math.abs(start.x - end.x) > 0.75 * h)
    return;
  return end;
}
function paired(s: Grid, edges: Part[]) {
  if (edges.length !== 2) return;
  edges.sort((a, b) => a.rect.y - b.rect.y);
  const { word, balloonCenter } = s,
    offset = balloonCenter - word.x - word.w / 2;
  const side = offset > 0 ? 1 : -1;
  if (Math.abs(offset) < word.w / 2) return;
  const a = arc(s, edges[0], true, side),
    b = arc(s, edges[1], false, side);
  if (!a || !b) return;
  const gap = b.y - a.y;
  if (gap < 12 || gap > 0.7 * word.h || Math.abs(a.x - b.x) > gap * 0.36)
    return;
  if (Math.min(a.y - word.y, word.y + word.h - b.y) < 8) return;
  if (
    Math.min(...[a, b].map((t) => side * (t.x - word.x - word.w / 2))) <
    0.12 * word.w
  )
    return;
  return { a, b };
}

function letterInk(s: Grid, part: Part, ink: Uint8Array) {
  const { frame, word, owned, paper } = s,
    { rect: r, area, data } = part;
  if (!detached(r, frame, word)) return false;
  const left = frame.x + r.x,
    top = frame.y + r.y;
  if (
    left < word.x ||
    top < word.y ||
    left + r.w > word.x + word.w ||
    top + r.h > word.y + word.h
  )
    return false;
  let supported = 0,
    dark = 0;
  for (let t = 0; t < data.length; t++) {
    if (!data[t]) continue;
    const x = left + (t % r.w),
      y = top + Math.floor(t / r.w);
    const k = (y - frame.y) * frame.w + x - frame.x;
    if (!s.writable(x, y) || !paper[k]) return false;
    supported += owned[k];
    dark += Number(s.source[4 * (y * s.width + x) + 1] < 155);
  }
  if (!dark) return area <= 8;
  if (supported < 0.55 * area) return false;
  // Only a component with registered dark ink can support the repair.
  data.forEach((on, i) => {
    if (on) ink[(r.y + Math.floor(i / r.w)) * frame.w + r.x + (i % r.w)] = 1;
  });
  return true;
}

function layers(s: Grid, ink: Uint8Array) {
  const {
    frame: { w, h },
    frame,
    parts,
  } = s;
  const edges = parts.filter(
    ({ rect: r }) => !r.x || !r.y || r.x + r.w === w || r.y + r.h === h,
  );
  const ends = paired(s, edges);
  if (!ends) return;
  const letters = parts.filter((p) => !edges.includes(p));
  if (
    letters.filter(hasLetterBody).length < 4 ||
    repeatedPaperMarks(letters) ||
    !letters.every((p) => letterInk(s, p, ink))
  )
    return;
  // Only the private projection was used for the stroke votes. Reuse its
  // storage here without touching the model mask or the validation mask.
  const border = s.owned.fill(0);
  for (const { rect: r, data } of edges)
    data.forEach((on, i) => {
      if (!on) return;
      const j = (r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w);
      border[j] = 1;
    });
  const near = s.expand(ink, 4);
  const touches = (p: { x: number; y: number }) =>
    near[(p.y - frame.y) * w + Math.round(p.x) - frame.x] > 0;
  if (!touches(ends.a) || !touches(ends.b)) return;
  return { near, ink, border: s.expand(border, 1) };
}
function measuredPaper(s: Caption, layers: Layers) {
  const {
    source,
    frame: { x, y, w },
    width,
  } = s;
  const counts = new Uint32Array(256);
  let blank = 0;
  for (let i = 0; i < layers.near.length; i++) {
    if (layers.near[i] || layers.border[i]) continue;
    const j = (y + Math.floor(i / w)) * width + x + (i % w);
    const g = source[4 * j + 1];
    counts[g]++;
    blank++;
  }
  const mode = counts.indexOf(Math.max(...counts));
  if (
    blank >= layers.near.length * 0.22 &&
    mode >= 252 &&
    counts[mode] > blank * 0.92
  )
    return mode;
}

type Layers = NonNullable<ReturnType<typeof layers>>;
function erased(s: Caption, { ink }: Layers, paper: number) {
  const { frame: f, source, bitmap, width } = s;
  let cleared = 0,
    letters = 0;
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i]) continue;
    const p = 4 * ((f.y + Math.floor(i / f.w)) * width + f.x + (i % f.w));
    if (source[p + 1] >= 150) continue;
    letters++;
    cleared += Number(bitmap[p + 1] >= paper - 6);
  }

  return letters >= 96 && cleared >= letters * 0.95;
}
// Revert only altered contour samples. Residue must also fall inside the
// reading's own validation mask, within four native pixels of its strokes.
function applyReading(s: Grid, { near, border }: Layers, paper: number) {
  const { frame: f, source, bitmap, width } = s;
  for (let i = 0; i < near.length; i++) {
    if (!border[i] && !near[i]) continue;
    const x = f.x + (i % f.w),
      y = f.y + Math.floor(i / f.w),
      p = 4 * (y * width + x);
    if (!s.writable(x, y) || source.readUInt32LE(p) === bitmap.readUInt32LE(p))
      continue;
    if (border[i]) source.copy(bitmap, p, p, p + 3);
    else if (bitmap[p + 1] < paper - 2 && s.paper[i] && s.inWord(x, y))
      bitmap.fill(paper, p, p + 3);
  }
}

export function preserveCaptionBorder(s: Caption) {
  const tone = sourceTone(s);
  if (!tone) return;
  // Project detector and validation coverage on the same native grid as
  // the ink. The tone buffer is scratch space after labelling.
  const grid = {
    ...s,
    ...measureBalloonStrokes(s.model, s.core, s.frame, tone, 235, 1),
  };
  const area = layers(grid, tone.fill(0));
  if (!area) return;
  const paper = measuredPaper(s, area);
  if (paper && erased(s, area, paper)) applyReading(grid, area, paper);
}

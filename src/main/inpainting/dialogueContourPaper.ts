import { registeredReading } from "./crossingDialogueInk";
import {
  contourArc,
  type Endpoint,
  type ContourField as Field,
} from "./dialogueContourTrace";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
} from "./koharuTypographyMask";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  expandRect,
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels,
  type PixelRect as Rect,
} from "./maskGeometry";
import { maskComponents } from "./rasterMasks";

type Detection = Field["segmentation"]["detections"][number];
type Arc = NonNullable<ReturnType<typeof contourArc>>;
type Piece = ReturnType<typeof maskComponents>[number];

function gray(image: Buffer, p: number) {
  return (
    image[p + 3] === 255 &&
    Math.max(image[p], image[p + 1], image[p + 2]) -
      Math.min(image[p], image[p + 1], image[p + 2]) <=
      5
  );
}

// The model may continue an exterior motion line through the white side
// of the balloon. Only a disconnected, newly drawn fragment wholly inside
// the confirmed reading can be replaced. A line reaching unedited art vetoes
// the entire operation, including its faint antialiasing.
function faintInterior(f: Field, outline: Mask, balloon: Mask, i: number) {
  const x = i % f.page.width,
    y = Math.floor(i / f.page.width);
  return (
    !!f.changed[i] &&
    !f.protectedMask?.[i] &&
    readWindowMaskPixel(outline, x, y) &&
    readWindowMaskPixel(balloon, x, y) &&
    gray(f.original, i * 4) &&
    gray(f.result, i * 4)
  );
}

function paperBank(f: Field, box: Rect, balloon: Mask) {
  const { width, height } = f.page;
  const frame = expandRect(box, width, height, 3);
  let n = 0,
    light = 0,
    plain = 0,
    ink = 0;
  for (let y = frame.y; y < frame.y + frame.h; y++)
    for (let x = frame.x; x < frame.x + frame.w; x++) {
      if (pointInRect({ x, y }, box) || !readWindowMaskPixel(balloon, x, y))
        continue;
      const p = 4 * (y * width + x) + 1;
      n++;
      if (f.result[p] < 235) ink++;
      if (f.result[p] >= 251) light++;
      if (f.original[p] >= 248) plain++;
    }
  return n > 25 && ink <= n * 0.02 && light >= n * 0.87 && plain > n * 0.46;
}

function strayLine(
  f: Field,
  frame: Rect,
  piece: Piece,
  outline: Mask,
  balloon: Mask,
) {
  const { rect: r, area, data } = piece;
  if (area > 350 || Math.min(r.w, r.h) > 15 || Math.max(r.w, r.h) > 66) return;
  const box = { ...r, x: frame.x + r.x, y: frame.y + r.y };
  const indices = [];
  let stroke = 0,
    added = 0;
  for (let j = 0; j < data.length; j++) {
    if (!data[j]) continue;
    const i = (box.y + Math.floor(j / r.w)) * f.page.width + box.x + (j % r.w);
    const a = f.original[4 * i + 1],
      b = f.result[4 * i + 1];
    if (b < 148 || !faintInterior(f, outline, balloon, i)) return;
    stroke += Number(a < 154);
    added += Number(a - b >= 8);
    indices.push(i);
  }
  if (
    added < 0.15 * area ||
    added + stroke < 0.56 * area ||
    !paperBank(f, box, balloon)
  )
    return;
  return { indices, box, stroke };
}

export function finishOutlinePaper(
  f: Field,
  outline: Mask,
  bubbles: Detection[],
) {
  if (bubbles.length !== 1 || bubbles[0].score < 0.75 || f.readingBounds)
    return;
  const balloon = nativeKoharuTextInstance(bubbles[0], f.page, "bubble");
  if (!balloon) return;
  const { width, height } = f.page;
  const frame = expandRect(outline.bounds, width, height, 4);
  const map = new Uint8Array(frame.w * frame.h);
  for (let i = 0; i < map.length; i++) {
    const p =
      (Math.floor(i / frame.w) + frame.y) * width + frame.x + (i % frame.w);
    if (f.result[4 * p + 1] < 249) map[i] = 1;
  }
  const reserved = f.page.blocks
    .filter((b) => b.id !== f.block.id)
    .map((b) => resolveBlockSourceBboxInPixels(b, f.page));
  const parts = maskComponents(map, frame.w, frame.h, 6)
    .map((p) => strayLine(f, frame, p, outline, balloon))
    .filter((p) => !!p);
  for (const { indices, box, stroke } of parts) {
    if (reserved.some((b) => rectsTouchOrOverlap(b, box))) continue;
    for (const i of indices) {
      const tone = stroke ? 255 : f.original[i * 4 + 1];
      if (tone > f.result[i * 4 + 1]) f.result.fill(tone, i * 4, i * 4 + 3);
    }
  }
}

function screenedArc(a: Endpoint, b: Endpoint, word: Rect) {
  const length = Math.hypot(a.x - b.x, a.y - b.y);
  if (length < 30 || length > Math.min(175, 1.2 * Math.max(word.w, word.h)))
    return;
  if (
    Math.max(a.shade, b.shade) > 90 ||
    Math.min(a.length, b.length) < 12 ||
    Math.max(a.noise, b.noise) > 0.16 ||
    Math.min(a.width, b.width) <
      Math.max(1.22, 0.55 * Math.max(a.width, b.width))
  )
    return;
  return contourArc(a, b, length);
}

function insidePage(f: Field, x: number, y: number) {
  return x >= 3 && y >= 3 && x < f.page.width - 3 && y < f.page.height - 3;
}

function sampleSide(f: Field, arc: Arc, sign: number, balloon: Mask) {
  let inside = 0,
    bright = 0,
    dark = 0,
    near = 0,
    n = 0;
  for (const p of arc.points)
    for (const d of [15, 18, 21, 24]) {
      const x = Math.round(p.x - sign * arc.dy * d),
        y = Math.round(p.y + sign * arc.dx * d);
      if (!insidePage(f, x, y)) continue;
      const j = (y * f.page.width + x) * 4;
      if (!gray(f.original, j)) return;
      n++;
      inside += readWindowMaskPixel(balloon, x, y);
      bright += Number(f.original[j + 1] >= 237);
      if (f.original[j + 1] < 170) {
        dark++;
        near += Number(Math.max(f.original[j + 9], f.original[j - 7]) > 194);
      }
    }
  if (n < 3.6 * arc.points.length) return;
  return classifyBank(n, inside, bright, dark, near);
}

function classifyBank(
  n: number,
  inside: number,
  bright: number,
  dark: number,
  near: number,
) {
  if (inside > 0.9 * n && bright > 0.81 * n) return "paper";
  if (
    inside < 0.28 * n &&
    dark > 0.11 * n &&
    dark < 0.48 * n &&
    near > 0.5 * dark
  )
    return "screen";
}

// A scan can also end when a turning pen changes its dominant axis.
// Reject that duplicate endpoint if the original line still runs into
// the putative gap. Keep only the pair at the actual interruption.
function openEnds(f: Field, arc: Arc) {
  for (const points of [arc.points.slice(2, 12), arc.points.slice(-12, -2)]) {
    let kept = 0;
    for (const p of points) {
      if (!insidePage(f, p.x, p.y)) return false;
      const i = 4 * (Math.round(p.y) * f.page.width + Math.round(p.x)) + 1;
      if (f.original[i] < 135 && f.result[i] < 135) kept++;
    }
    if (kept >= 5) return false;
  }
  return true;
}

function crossingInk(f: Field, arc: Arc, word: Rect, peers: Rect[]) {
  let inWord = 0,
    visible = 0,
    erased = 0,
    printed = 0,
    owned = 0;
  for (const p of arc.points) {
    const x = Math.round(p.x),
      y = Math.round(p.y);
    if (!insidePage(f, x, y)) return false;
    const i = y * f.page.width + x;
    if (f.protectedMask?.[i] || peers.some((r) => pointInRect({ x, y }, r)))
      return false;
    inWord += Number(pointInRect({ x, y }, word));
    owned += readWindowMaskPixel(f.owner, x, y);
    printed += Number(!!f.changed[i]);
    const a = f.original[4 * i + 1],
      b = f.result[4 * i + 1];
    erased += Number(a < 165 && b - a > 55);
    visible += Number(b > 228);
  }
  const n = arc.points.length;
  return (
    inWord > 0.82 * n &&
    owned > 0.67 * n &&
    printed > 0.4 * n &&
    erased > 0.28 * n &&
    visible > 0.46 * n
  );
}

type Screen = { balloon: Mask; print: Mask; peers: Rect[] };
function onPrintEdge(print: Mask, x: number, y: number) {
  for (let dy = -2; dy <= 2; dy++)
    for (let dx = -2; dx <= 2; dx++)
      if (readWindowMaskPixel(print, x + dx, y + dy)) return true;
  return false;
}

function restoreInteriorInk(
  f: Field,
  index: number,
  x: number,
  y: number,
  print: Mask,
) {
  const p = index * 4,
    a = f.original[p + 1],
    b = f.result[p + 1];
  if (
    (f.changed[index] && readWindowMaskPixel(print, x, y)) ||
    (b < 253 && Math.abs(a - b) >= 3 && onPrintEdge(print, x, y))
  ) {
    f.result.fill(255, p, p + 3);
    f.changed[index] = 1;
  } else if (a >= 240 && b < a) f.original.copy(f.result, p, p, p + 3);
}

function restoreSide(f: Field, index: number, screen: Screen) {
  const x = index % f.page.width,
    y = Math.floor(index / f.page.width);
  if (
    f.protectedMask?.[index] ||
    screen.peers.some((b) => pointInRect({ x, y }, b))
  )
    return;
  if (
    !readWindowMaskPixel(screen.balloon, x, y) ||
    !readWindowMaskPixel(f.owner, x, y)
  )
    return;
  const p = index * 4;
  if (!gray(f.original, p) || !gray(f.result, p)) return;
  restoreInteriorInk(f, index, x, y, screen.print);
}

function clearInnerScreen(
  f: Field,
  arc: Arc,
  sign: number,
  word: Rect,
  screen: Screen,
) {
  const { points } = arc;
  // Follow local normals at half-pixel intervals so a steep arc does not
  // produce gaps between samples. Outside the registered ink only give
  // back previously white source paper where a model darkened it.
  const interior = expandRect(word, f.page.width, f.page.height, 4);
  for (let at = 0; at <= 2 * (points.length - 1); at++) {
    const i = Math.floor(at / 2),
      t = (at % 2) / 2;
    const u = points[Math.max(0, i - 1)],
      v = points[Math.min(points.length - 1, i + 1)];
    const scale = sign / Math.hypot(u.x - v.x, u.y - v.y);
    for (let d = 0.5; d <= 22; d += 0.5) {
      const x = Math.round(
        points[i].x * (1 - t) + v.x * t + (u.y - v.y) * scale * d,
      );
      const y = Math.round(
        points[i].y * (1 - t) + v.y * t + (v.x - u.x) * scale * d,
      );
      if (pointInRect({ x, y }, interior))
        restoreSide(f, y * f.page.width + x, screen);
    }
  }
}

// A patterned exterior fails the plain-paper checks. Independently verify
// the two banks, a span of registered erased ink and a unique tangent pair.
export function recoverScreenedContour(
  f: Field,
  word: Rect,
  ends: Endpoint[],
  bubbles: Detection[],
  peers: Rect[],
) {
  if (bubbles.length !== 1 || f.readingBounds || ends.length > 10) return;
  const candidates = ends
    .flatMap((p, i) => ends.slice(i + 1).map((q) => screenedArc(p, q, word)))
    .filter((arc): arc is Arc => !!arc && openEnds(f, arc));
  if (!candidates.length) return;
  const reading = registeredReading(
    {
      page: f.page,
      bitmap: f.original,
      owner: f.owner,
      word,
      peers,
      reading: f.block.sourceText,
    },
    f.segmentation,
  );
  if (!reading) return;
  const balloon = nativeKoharuTextInstance(bubbles[0], f.page, "bubble");
  if (!balloon) return;
  const verified = candidates.filter((arc) =>
    crossingInk(f, arc, word, reading.peers),
  );
  const best = screenEdge(f, verified, balloon);
  if (!best) return;
  clearInnerScreen(f, best.arc, best.sign, word, { ...reading, balloon });
  return { arc: best.arc, peers: reading.peers };
}

function screenEdge(f: Field, candidates: Arc[], balloon: Mask) {
  let best;
  for (const arc of candidates) {
    const a = sampleSide(f, arc, 1, balloon),
      b = sampleSide(f, arc, -1, balloon);
    if (!a || !b || a === b) continue;
    if (best) return;
    best = { arc, sign: a === "paper" ? 1 : -1 };
  }
  return best;
}

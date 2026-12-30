import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { nativeKoharuTextInstance } from "./koharuTypographyMask";
import { mergeMaskIntoPage, type PixelRect } from "./maskGeometry";
import { distanceToMask } from "./pageMaskComposite";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import type { MeasuredPaperPatch } from "./qwenPaperGradient";
import { shapeAgreement } from "./qwenRepeatedGlyphs";
import { maskComponents } from "./rasterMasks";
import { neutralCrop } from "./neutralBitmap";
import { selectMaskPixels } from "./selectMaskPixels";

type Piece = ReturnType<typeof maskComponents>[number];
type Field = {
  gray: Uint8Array;
  detected: Uint8Array;
  w: number;
  h: number;
  radius: number;
};

function brushExtent([x, y, right, bottom]: readonly number[], r: PixelRect) {
  const w = Math.min(r.x + r.w, right) - Math.max(r.x, x);
  const h = Math.min(r.y + r.h, bottom) - Math.max(r.y, y);
  const area = (right - x) * (bottom - y);
  if (w > 0.9 * r.w && h > 0.9 * r.h && area < 4 * r.w * r.h) return "covering";
  if (w > 0.4 * r.w && h > 0.4 * r.h && w * h > 0.74 * area) return "partial";
}

function detectedBrush(o: PaperSelection, r: PixelRect) {
  const s = o.typographySegmentation;
  if (!s || s.imageWidth !== o.width || s.imageHeight !== o.height) return;
  const instances = s.detections.filter(
    (d) =>
      d.label === "onomatopoeia" && d.score >= 0.5 && brushExtent(d.box, r),
  );
  if (instances.length !== 1) return;
  const stroke = nativeKoharuTextInstance(instances[0], o.page, "onomatopoeia");
  if (stroke)
    return {
      detected: projectWindowMask(stroke, r),
      partial: brushExtent(instances[0].box, r) === "partial",
    };
}

function each(p: Piece, w: number, visit: (i: number) => void) {
  const r = p.rect;
  for (let i = 0; i < p.data.length; i++)
    if (p.data[i]) visit((r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w));
}

// A swept brush has dark ink and fine bright gaps along its length. A solid
// border or a light screen is not enough, even under a detector's instance.
function textured(f: Field, p: Piece) {
  let supported = 0,
    light = 0,
    squared = 0;
  each(p, f.w, (i) => {
    supported += f.detected[i];
    light += f.gray[i];
    squared += f.gray[i] ** 2;
  });
  const mean = light / p.area;
  return (
    supported > 0.9 * p.area &&
    mean < 105 &&
    squared / p.area - mean * mean > 24 ** 2
  );
}

// Thin contacts disappear on erosion. The outside of a panel edge is still
// shaded or striped, while both sides of a printed stroke have white paper.
function whiteBank(f: Field, p: Piece) {
  const { gray, w, h, radius: r } = f;
  const core = new Uint8Array(gray.length);
  mergeMaskIntoPage(core, w, p.rect, p.data);
  const d = distanceToMask(core, w, h);
  let samples = 0,
    white = 0;
  for (let i = 0; i < gray.length; i++) {
    if (d[i] < 2 * r || d[i] > 4 * r) continue;
    samples++;
    if (gray[i] >= 250) white++;
  }
  return white > 0.68 * samples;
}

function pairedAccent(a: Piece, b: Piece) {
  const u = a.rect,
    v = b.rect;
  const length = Math.max(u.w, u.h);
  if (Math.min(u.w, u.h) > 0.34 * length || Math.min(v.w, v.h) > 0.34 * length)
    return false;
  if (Math.abs(u.x - v.x) + Math.abs(u.y - v.y) > 0.62 * length) return false;
  return (
    shapeAgreement({ bounds: u, data: a.data }, { bounds: v, data: b.data }) >
    0.64
  );
}

function separate(f: Field) {
  const { w, h, gray, radius: r } = f;
  const width = distanceToMask(
    gray.map((v) => Number(v > 220)),
    w,
    h,
  );
  const pieces = maskComponents(
    selectMaskPixels(width, (v) => v >= r),
    w,
    h,
    6 * r * r,
  );
  if (pieces.length < 4 || pieces.length > 24) return;
  const marked = pieces.filter((p) => textured(f, p));
  const selected = marked.filter((p) => whiteBank(f, p));
  if (selected.length < 3 || pieces.length - selected.length < 2) return;
  const ink = new Uint8Array(gray.length),
    art = new Uint8Array(gray.length);
  for (const p of pieces) {
    const type =
      selected.includes(p) ||
      (marked.includes(p) && selected.some((q) => pairedAccent(p, q)));
    mergeMaskIntoPage(type ? ink : art, w, p.rect, p.data);
  }
  return { ink, art };
}

function isolatedStroke(f: Field, p: Piece) {
  const { w, h } = f,
    r = p.rect;
  return (
    p.area > 0.004 * f.gray.length &&
    r.x > 0 &&
    r.y > 0 &&
    r.x + r.w < w &&
    r.y + r.h < h &&
    textured(f, p) &&
    whiteBank(f, p)
  );
}

// A translated or rotated editor box need not coincide with the original
// sound. If only part of the detector is inside it, never extrapolate from
// that detector. Require two detached strokes already surrounded by paper.
function detachedBrush(f: Field) {
  const { w, h, gray } = f;
  const pieces = maskComponents(
    gray.map((v) => Number(v < 118)),
    w,
    h,
    6,
  );
  const ink = new Uint8Array(gray.length),
    art = new Uint8Array(gray.length);
  let selected = 0;
  for (const p of pieces) {
    const match = isolatedStroke(f, p);
    if (match) selected++;
    mergeMaskIntoPage(match ? ink : art, w, p.rect, p.data);
  }
  if (selected < 2 || selected > 18) return;
  let supported = 0,
    missing = 0;
  for (let i = 0; i < ink.length; i++) {
    if (!f.detected[i] || gray[i] >= 118) continue;
    if (ink[i]) supported++;
    else missing++;
  }
  if (missing < 0.025 * supported) return { ink, art };
}

function recoverTips(f: Field, data: Uint8Array, distance: Float32Array) {
  const { w, h, gray, radius: r } = f;
  const rest = gray.map((v, i) => Number(!data[i] && v < 118));
  for (const p of maskComponents(rest, w, h, 1)) {
    let min = Infinity,
      max = 0;
    each(p, w, (i) => {
      min = Math.min(min, distance[i]);
      max = Math.max(max, distance[i]);
    });
    if (min > 1.65 * r || max >= 4 * r) continue;
    mergeMaskIntoPage(data, w, p.rect, p.data);
    each(p, w, (i) => {
      rest[i] = 0;
    });
  }
  const paper = distanceToMask(data, w, h),
    pen = distanceToMask(rest, w, h);
  for (let i = 0; i < data.length; i++)
    if (!rest[i] && paper[i] <= 1.3 * r && pen[i] >= 1.6) data[i] = 1;
}

function restoreBrush(f: Field, ink: Uint8Array, art: Uint8Array) {
  const { gray, w, h, radius: r } = f;
  const d = distanceToMask(ink, w, h);
  // Restore the narrow spike to its own side of the boundary even where
  // its tip touched a letter before the two pigments were separated.
  for (let i = 0; i < gray.length; i++)
    if (gray[i] < 200 && d[i] > 1.5 * r) art[i] = 1;
  const toArt = distanceToMask(art, w, h);
  const data = gray.map((v, i) =>
    Number(
      v < 255 &&
        ((d[i] <= 0.9 * r && d[i] < toArt[i]) ||
          (d[i] <= 1.45 * r && d[i] + 1 < toArt[i])),
    ),
  );
  recoverTips(f, data, d);
  let changed = 0;
  for (let i = 0; i < data.length; i++) {
    if (gray[i] === 255) data[i] = 0;
    changed += data[i];
  }
  if (changed >= 0.07 * data.length && changed <= 0.4 * data.length)
    return data;
}

/** A jagged panel outline and the lettering next to it can be a single
 * detected object. Recover only measured, separated dry-brush strokes. */
export function measureBurstPaper(
  o: PaperSelection,
  bounds: PixelRect,
): MeasuredPaperPatch | undefined {
  const { w, h } = bounds,
    side = Math.min(w, h);
  if (side < 104 || Math.max(w, h) < 1.65 * side || w * h > 500_000) return;
  const evidence = detectedBrush(o, bounds);
  if (!evidence) return;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const f = {
    w,
    h,
    gray,
    detected: evidence.detected,
    radius: Math.max(3, Math.round(0.022 * side)),
  };
  const layers = evidence.partial ? detachedBrush(f) : separate(f);
  if (!layers) return;
  const data = restoreBrush(f, layers.ink, layers.art);
  if (data) return { bounds, data, pixels: Uint8Array.of(255, 255, 255) };
}

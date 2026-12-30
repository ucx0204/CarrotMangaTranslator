import type { PNG } from "pngjs";

import { reviewedSoundPixels } from "../ideogramReviewedSound";
import { resolveBlockDisplayText } from "../../shared/blockDisplayText";
import { getActiveGeneratedLettering } from "../../shared/generatedLettering";
import { resolveTransformedBlockBounds } from "../../shared/editableRenderGeometry";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock, BBox } from "../../shared/textTypes";
import {
  measureLetteringPalette,
  type LetteringPalette,
} from "./ideogramLetteringPalette";
import { usesReviewedSoundFrame } from "./ideogramLetteringFrame";
import { punctuationPanel } from "./ideogramLetteringPanel";
import { punctuationPlacement } from "./ideogramLetteringPunctuation";
import { occlusion } from "./ideogramLetteringPlacement";

type Span = { left: number; right: number; top: number; bottom: number };
type Shift = { dx: number; dy: number };
type Move = Shift & { line: Span };
type Limit = { min: number; max: number };
type Evidence = { source: PNG; palette?: LetteringPalette | null };

export function sourceBox(page: MangaPage, block: TranslationBlock) {
  if (block.bboxSpace === "pixels") return block.bbox;
  return reviewedSoundPixels(page, block.bbox);
}

function visibleFrame(page: MangaPage, block: TranslationBlock, source: BBox) {
  if (block.textOpacity === 0) return;
  if (
    !getActiveGeneratedLettering(block) &&
    !resolveBlockDisplayText(block).trim()
  )
    return;
  const box = block.renderBbox ?? source;
  const rect =
    !block.renderBbox || block.renderBboxSpace === "pixels"
      ? box
      : reviewedSoundPixels(page, box);
  if (!block.rotationDeg && !block.warpTransform && !block.perspectiveTransform)
    return rect;
  return resolveTransformedBlockBounds(block, rect);
}

// A prepared OCR block can display no translation while its original speech
// is still visible. An empty detection and a duplicate covering most of the
// selected title must not become obstacles.
function protection(page: MangaPage, block: TranslationBlock, frame: BBox) {
  const regions: BBox[] = [];
  function reserve(rect: BBox) {
    const cx = rect.x + rect.w / 2 - frame.x,
      cy = rect.y + rect.h / 2 - frame.y;
    if (cx <= 0 || cy <= 0 || cx >= frame.w || cy >= frame.h) return;
    if (rect.w * rect.h > frame.w * frame.h * 0.35) return;
    regions.push(rect);
  }
  for (const other of page.blocks) {
    if (other.id === block.id) continue;
    const source = sourceBox(page, other);
    const visible = visibleFrame(page, other, source);
    if (visible) reserve(visible);
    if (visible === source) continue;
    const keep = other.inpaintExcluded || other.imageGenerationBlocked;
    const original =
      other.sourceText.trim() &&
      !other.translatedText.trim() &&
      other.textOpacity !== 0;
    if (keep || original) reserve(source);
  }
  return regions;
}

// Allow a balloon shoulder around the OCR box, then relax to an ink guard
// if that larger margin cannot fit. Keep a few page pixels for resampling.
function protectedAreas(
  regions: BBox[],
  frame: BBox,
  layer: Pick<PNG, "width" | "height">,
  factor: number,
) {
  const sx = layer.width / frame.w,
    sy = layer.height / frame.h;
  return regions.map((r) => {
    const gap = Math.max(5, Math.min(r.w, r.h) * factor);
    const x = (r.x - frame.x) * sx,
      y = (r.y - frame.y) * sy;
    return {
      left: Math.floor(x - gap * sx),
      right: Math.ceil(x + (r.w + gap) * sx),
      top: Math.floor(y - gap * sy * 0.72),
      bottom: Math.ceil(y + (r.h + gap * 0.72) * sy),
    };
  });
}

export function soundGuards(
  page: MangaPage,
  block: TranslationBlock,
  gap = 0.2,
) {
  const original = sourceBox(page, block);
  const frame = visibleFrame(page, block, original) ?? original;
  const layer = { width: frame.w, height: frame.h };
  const areas = protection(page, block, frame);
  return { boxes: protectedAreas(areas, frame, layer, gap), frame };
}

function touches(layer: PNG, box: Span) {
  const { width: w, height: h, data } = layer;
  for (let y = Math.max(0, box.top); y < Math.min(h, box.bottom); y++) {
    for (let x = Math.max(0, box.left); x < Math.min(w, box.right); x++) {
      if (data[(y * w + x) * 4 + 3]) return true;
    }
  }
  return false;
}

function row(layer: PNG, y: number) {
  const { width: w, data } = layer;
  let left = w,
    right = 0;
  for (let x = 0; x < w; x++) {
    if (!data[(y * w + x) * 4 + 3]) continue;
    left = Math.min(x, left);
    right = x + 1;
  }
  return { left, right };
}

// Only separate explicitly broken lines across fully transparent gaps.
// Keep a single sloping word, uncertain segmentation and vertical text intact.
function lines(layer: PNG, count: number) {
  const { width: w, height: h } = layer;
  const parts: Span[] = [];
  for (let y = 0; y < h; y++) {
    const { left, right } = row(layer, y);
    if (left >= right) continue;
    let part = parts.at(-1);
    if (!part || y - part.bottom > 3) {
      part = { left: w, right: 0, top: y, bottom: y };
      parts.push(part);
    }
    part.left = Math.min(part.left, left);
    part.right = Math.max(part.right, right);
    part.bottom = y + 1;
  }

  if (
    count === parts.length &&
    parts.every((p) => p.bottom - p.top > h / (count * 3))
  )
    return parts;
  return [joined(parts)];
}

function joined(parts: Span[]) {
  const left = Math.min(...parts.map((p) => p.left)),
    right = Math.max(...parts.map((p) => p.right));
  return {
    left,
    right,
    top: parts[0].top,
    bottom: parts[parts.length - 1].bottom,
  };
}

// Prefer the original lettering footprint over unrelated artwork. Keep
// only the selected offsets for the model, never the source pixel samples.
function texture(evidence: Evidence, line: Span, layer: PNG) {
  return (dx: number, dy: number) => {
    // Measure the source only once a legal shift actually needs scoring.
    const { source } = evidence;
    if (evidence.palette === undefined)
      evidence.palette = measureLetteringPalette(source) ?? null;
    const p = evidence.palette;
    if (!p) return 0;
    const f = p.frame;
    const sx = f.w / layer.width,
      sy = f.h / layer.height;
    const ex = sx * (line.right - line.left) * 0.5,
      ey = sy * (line.bottom - line.top) * 0.5;
    const x = (line.left + dx) * sx + ex - f.w * 0.5,
      y = (line.top + dy) * sy + ey - f.h * 0.5;
    const pen = occlusion(source, p, { x, y, ex, ey });
    let total = 0,
      ink = 0,
      direct = 0;
    for (const sample of p.samples) {
      if (Math.abs(sample.y - f.y - y - f.h / 2) > ey) continue;
      total += sample.weight;
      if (Math.abs(sample.x - f.x - x - f.w / 2) >= ex) continue;
      ink += sample.weight;
      const k = Math.floor((sample.x - f.x) / sx) - dx;
      const v = Math.floor((sample.y - f.y) / sy) - dy;
      if (layer.data[(v * layer.width + k) * 4 + 3] > 127)
        direct += sample.weight;
    }
    return pen / 100 - (ink * 0.15 + direct * 0.15) / (total + 2);
  };
}

// For a given horizontal offset, project the outermost ink in the affected
// columns. A diagonal can pass naturally above or below a small balloon.
function columns(line: Span, layer: PNG) {
  const { width: w, height: h, data } = layer;
  const lo = new Int16Array(w).fill(h),
    hi = new Int16Array(w);
  for (let y = line.top; y < line.bottom; y++)
    for (let x = line.left; x < line.right; x++) {
      if (!data[(y * w + x) * 4 + 3]) continue;
      lo[x] = Math.min(lo[x], y);
      hi[x] = y + 1;
    }
  return (b: Span, dx: number) => {
    let top = h,
      bottom = 0;
    for (
      let x = Math.max(line.left, b.left - dx);
      x < Math.min(line.right, b.right - dx);
      x++
    ) {
      top = Math.min(top, lo[x]);
      bottom = Math.max(bottom, hi[x]);
    }
    return { min: b.top - bottom, max: b.bottom - top };
  };
}

function verticalOffsets(spans: Limit[], wanted: number, range: Limit) {
  const ys: number[] = [];
  let first = range.min;
  for (const { min, max } of spans.sort((a, b) => a.min - b.min)) {
    if (min >= max || max <= first) continue;
    if (min >= first)
      ys.push(Math.max(first, Math.min(min, range.max, wanted)));
    first = max;
    if (first > range.max) return ys;
  }
  ys.push(Math.max(first, Math.min(range.max, wanted)));
  return ys;
}

function horizontalOffsets(
  line: Span,
  area: Span[],
  w: number,
  min: number,
  max: number,
  base: Shift,
) {
  const xs = [base.dx, min, max];
  // Supplement the bounded scan with exact edge contacts on sparse pages.
  if (area.length <= 8)
    for (const b of area) xs.push(b.left - line.right, b.right - line.left);
  const step = Math.ceil(w / 32);
  for (let x = min; x < max; x += step) xs.push(x);
  return xs;
}

function nearest(
  line: Span,
  layer: PNG,
  area: Span[],
  range: Limit,
  evidence?: Evidence,
  prior?: Shift,
) {
  const { width: w, height: h } = layer;
  const min = 3 - line.left,
    max = w - 3 - line.right;
  if (min > max || range.min > range.max) return;
  const hits = columns(line, layer);
  const base = prior ?? { dx: 0, dy: 0 };
  const xs = horizontalOffsets(line, area, w, min, max, base);
  let best = Infinity,
    shift: Shift | undefined;
  const score = evidence && texture(evidence, line, layer);
  for (const dx of xs) {
    if (dx < min || dx > max) continue;
    const spans = area.map((b) => hits(b, dx));
    for (const dy of verticalOffsets(spans, base.dy, range)) {
      const travel = ((dx - base.dx) / w) ** 2 + ((dy - base.dy) / h) ** 2;
      const cost = travel + (score?.(dx, dy) ?? 0);
      if (cost >= best) continue;
      shift = { dx, dy };
      best = cost;
    }
  }
  return shift;
}

function plan(
  parts: Span[],
  area: Span[],
  layer: PNG,
  evidence?: Evidence,
  prior?: Move[],
) {
  let prev = 0;
  const moves: Move[] = [];
  for (const [i, line] of parts.entries()) {
    const next = parts[i + 1];
    const range = {
      min: prev + 3 - line.top,
      max: (next?.top ?? layer.height) - 3 - line.bottom,
    };
    const preferred = prior?.length === parts.length ? prior[i] : undefined;
    const shift = nearest(line, layer, area, range, evidence, preferred);
    if (!shift) return;
    moves.push({ ...shift, line });
    prev = line.bottom + Math.max(0, shift.dy);
  }
  return moves;
}

// Integer translation in place. All lines are validated before the first
// write. This preserves the pixels of each line and their reading order.
function translate(layer: PNG, { line, dx, dy }: Move) {
  if (!dx && !dy) return;
  const { data, width: w } = layer;
  const start = dy > 0 ? line.bottom - 1 : line.top;
  const step = dy > 0 ? -1 : 1;
  for (let y = start; y >= line.top && y < line.bottom; y += step) {
    const src = (y * w + line.left) * 4,
      dst = src + (dy * w + dx) * 4;
    const end = src + (line.right - line.left) * 4;
    data.copyWithin(dst, src, end);
    if (dy) data.fill(0, src, end);
    else if (dx > 0) data.fill(0, src, dst);
    else data.fill(0, end + 4 * dx, end);
  }
}

function placement(
  layer: PNG,
  count: number,
  frame: BBox,
  regions: BBox[],
  evidence?: Evidence,
  prior?: Move[],
) {
  const parts = lines(layer, count);

  for (const padding of [1.05, 0.2]) {
    const area = protectedAreas(regions, frame, layer, padding);
    const moves = plan(parts, area, layer, evidence, prior);
    if (moves) return moves;
    if (parts.length === 1) continue;
    const rigid = plan([joined(parts)], area, layer, evidence, prior);
    if (rigid) return rigid;
  }
}

export function fixedPosition(page: MangaPage, block: TranslationBlock) {
  return Boolean(
    (block.renderBbox && !usesReviewedSoundFrame(page, block)) ||
    block.rotationDeg ||
    block.warpTransform ||
    block.perspectiveTransform ||
    block.curveLayout,
  );
}

type Refit = (
  guard: Span & { panelBottom?: number },
) => { layer: PNG; apply: () => void } | undefined;

function insidePage(page: MangaPage, block: TranslationBlock) {
  const { x, y, w, h } = block.bbox;
  const { width, height } =
    block.bboxSpace === "pixels" ? page : { width: 1000, height: 1000 };
  return x >= 0 && y >= 0 && x + w <= width && y + h <= height;
}

// Keep the original guide unless the new one clears the full shoulder.
function aroundBalloon(
  layer: PNG,
  regions: BBox[],
  frame: BBox,
  scene: Evidence & { block: TranslationBlock; obstructed: boolean },
  refit?: Refit,
) {
  if (regions.length === 1 && Math.min(frame.w, frame.h) >= 160 && refit) {
    const [guard] = protectedAreas(regions, frame, layer, 1.05);
    const panelBottom = punctuationPanel(scene, guard.top);
    const marks = punctuationPlacement(scene.block, scene.obstructed);
    if (marks === "keep") return;
    if (!panelBottom && marks !== "refit" && !touches(layer, guard)) return;
    const { width, height } = layer;
    const reserved = panelBottom
      ? { left: 0, right: width, top: panelBottom, bottom: height }
      : { ...guard, top: 0, right: width };
    const clear = (image: PNG) =>
      image.width === width &&
      image.height === height &&
      !touches(image, reserved);
    const adjusted = refit({ ...guard, panelBottom });
    if (adjusted && clear(adjusted.layer)) {
      adjusted.apply();
      return clear;
    }
  }
}
export function placeLetteringAroundNeighbors(
  soundEffect: boolean,
  page: MangaPage,
  block: TranslationBlock,
  layer: PNG,
  source: PNG,
  refit?: Refit,
) {
  if (!soundEffect || fixedPosition(page, block)) return;
  const frame = sourceBox(page, block);
  const regions = protection(page, block, frame);
  if (!regions.length) return;
  const count =
    block.renderDirection === "vertical"
      ? 1
      : block.translatedText.split("\n").filter((s) => s.trim()).length;
  const conflict = (image: PNG) =>
    protectedAreas(regions, frame, image, 0.2).some((b) => touches(image, b));
  const obstructed = conflict(layer);
  const scene = { source, block, obstructed };
  const prior = obstructed
    ? placement(layer, count, frame, regions, scene)
    : [];
  for (const move of prior ?? []) translate(layer, move);
  const fit = insidePage(page, block) ? refit : undefined;
  const clear = aroundBalloon(layer, regions, frame, scene, fit);
  if (clear) return clear;
  if (!prior)
    throw new Error("이웃 대사를 가리지 않는 위치에 배치할 수 없습니다.");
  return (model: PNG) => {
    if (!conflict(model)) return true;
    const moves = placement(model, count, frame, regions, undefined, prior);
    if (!moves) return false;
    for (const move of moves) translate(model, move);
    return true;
  };
}

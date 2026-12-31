import { PNG } from "pngjs";
import { trySpeechSpace } from "../runtimeSupport/nativeLetterArt";
import type { BBox } from "../../shared/textTypes";
import type { LetteringWork } from "./ideogramLetteringTemplate";
import { sourceBox } from "./ideogramLetteringNeighbors";
import { letteringReferenceFrame } from "./ideogramLetteringTitleEvidence";
import {
  titleIslands,
  type TitleIsland,
} from "./ideogramLetteringNumeralShape";
import type {
  SoundCell,
  SoundComposition,
} from "./ideogramLetteringSoundLayout";

// A selected effect can graze a speech balloon whose center is outside the
// selection. Its dialogue was erased on the same page, so a plain pixel
// difference would count that dialogue as another stroke of the effect.
function nearbySpeech({ page, block }: LetteringWork, frame: BBox) {
  const r = sourceBox(page, block);
  const areas: BBox[] = [];
  for (const other of page.blocks) {
    if (
      other.id === block.id ||
      other.textRole !== "ordinary" ||
      !other.sourceText.trim()
    )
      continue;
    const b = sourceBox(page, other);
    const x = b.x - r.x,
      y = b.y - r.y;
    const left = Math.max(0, x),
      top = Math.max(0, y);
    const w = Math.min(r.w, x + b.w) - left,
      h = Math.min(r.h, y + b.h) - top;
    if (w <= 0 || h <= 0 || w * h > r.w * r.h * 0.3) continue;
    if (Math.abs(2 * x + b.w - r.w) < r.w && Math.abs(2 * y + b.h - r.h) < r.h)
      continue;
    areas.push({
      x: frame.x + (left * frame.w) / r.w,
      y: frame.y + (top * frame.h) / r.h,
      w: (w * frame.w) / r.w,
      h: (h * frame.h) / r.h,
    });
  }
  return areas;
}

function separatedPaper(src: PNG, clean: PNG, f: BBox, areas: BBox[]) {
  const { width: w, height: h } = src;
  const paper = new Uint8Array(w * h);
  let ink = 0;
  for (let y = Math.max(1, f.y); y < Math.min(h - 1, f.y + f.h); y++)
    for (let x = Math.max(1, f.x); x < Math.min(w - 1, f.x + f.w); x++) {
      const i = y * w + x;
      if (clean.data[4 * i + 1] < 180) continue;
      paper[i] = 255;
      if (src.data[4 * i + 1] < 105) ink++;
    }
  const speech = { sourceInk: 0, area: 0, erased: 0 };
  for (const b of areas) markSpeechInk(src, paper, b, speech);
  const remaining = ink - speech.erased;
  if (
    speech.sourceInk < Math.max(12, ink * 0.018) ||
    remaining < f.w * f.h * 0.02 ||
    !speech.area
  )
    return;
  return separateInk(src, paper, remaining, speech.area, f);
}

// The editor can erase only the effect, leaving the rest of the speech
// intact. The white space between the original letters identifies its
// own side of the contour in either case. Never bridge a dark divider.
function markSpeechInk(
  src: PNG,
  paper: Uint8Array,
  b: BBox,
  speech: { sourceInk: number; area: number; erased: number },
) {
  const w = src.width;
  for (let y = Math.floor(b.y); y < b.y + b.h; y++)
    for (let x = Math.floor(b.x); x < b.x + b.w; x++) {
      const i = y * w + x;
      const dark = src.data[4 * i + 1] < 105;
      if (dark) speech.sourceInk++;
      if (paper[i] !== 255) continue;
      paper[i] = 128;
      speech.area++;
      if (dark) speech.erased++;
    }
}

function separateInk(
  src: PNG,
  paper: Uint8Array,
  ink: number,
  spoken: number,
  f: BBox,
) {
  const w = src.width;
  let body: TitleIsland | undefined, speech: TitleIsland | undefined;
  for (const part of titleIslands(paper, w, 0.045 * f.w * f.h)) {
    let inside = 0,
      outside = 0;
    for (const i of part.indices) {
      if (paper[i] === 128) inside++;
      else if (src.data[i * 4 + 1] < 105) outside++;
    }
    if (outside >= ink * 0.87 && inside < spoken * 0.1) body = part;
    if (inside >= spoken * 0.86 && outside < inside * 0.045) speech = part;
  }
  if (body && speech) return { body, speech };
}

type Space = {
  low: Float64Array;
  high: Float64Array;
  pad: number;
  start: number;
  end: number;
  scale: number;
  offset: number;
};
function bounds(body: TitleIsland, f: BBox, src: PNG, vertical: boolean) {
  const { width: w, height: h } = src;
  const along = vertical ? h : w,
    across = vertical ? w : h;
  const low = new Float64Array(along).fill(across),
    high = new Float64Array(along);
  let start = along,
    end = 0;
  for (const i of body.indices) {
    const x = (((i % w) - f.x) * w) / f.w,
      y = ((Math.floor(i / w) - f.y) * h) / f.h;
    const k = vertical ? Math.floor(i / w) : i % w,
      v = vertical ? x : y;
    low[k] = Math.min(low[k], v);
    high[k] = Math.max(high[k], v + 1);
    start = Math.min(start, k);
    end = Math.max(end, k + 1);
  }
  return { low, high, start, end };
}

function measuredSpace(
  { low, high, start, end }: ReturnType<typeof bounds>,
  f: BBox,
  src: PNG,
  vertical: boolean,
): Space {
  const scale = low.length / (vertical ? f.h : f.w),
    offset = vertical ? f.y : f.x;
  const pad = Math.min(src.width, src.height) * 0.025;
  return {
    low,
    high,
    pad,
    scale,
    offset,
    start: (start - offset) * scale + pad,
    end: (end - offset) * scale - pad,
  };
}

// Find room for a whole syllable, including the extra ink of its keyline.
// Clipping the rendered layer here would remove the final consonant.
function room(c: BBox, s: Space) {
  const { low, high, start, end, pad, offset, scale } = s;
  const left = Math.max(start, c.x);
  for (let j = 20; j >= 10; j--) {
    const w = (c.w * j) / 20,
      x = Math.min(left, end - w);
    if (x < start || x < c.x - c.w * 0.2) continue;
    const a = Math.floor(offset + x / scale),
      b = Math.ceil(offset + (x + w) / scale);
    const top = Math.max(...low.subarray(a, b)) + pad,
      bottom = Math.min(...high.subarray(a, b)) - pad;
    const h = Math.min(bottom - top, c.h);
    if (h < c.h * 0.45 || w * c.h > 1.38 * h * c.w) continue;
    return {
      x,
      y: Math.max(top, Math.min(bottom - h, c.y + (c.h - h) / 2)),
      w,
      h,
    };
  }
}

function fit(cells: SoundCell[], s: Space, vertical: boolean) {
  const local = { ...s };
  const placements: BBox[] = [];
  for (const c of cells) {
    const box = vertical ? { x: c.y, y: c.x, w: c.h, h: c.w } : c;
    const p = room(box, local);
    if (!p) return;
    local.start = p.x + p.w + s.pad * 0.33;
    placements.push(vertical ? { x: p.y, y: p.x, w: p.h, h: p.w } : p);
  }
  for (let j = 0; j < cells.length; j++) Object.assign(cells[j], placements[j]);
}

function speechReference(
  src: PNG,
  clean: PNG,
  frame: BBox,
  areas: BBox[],
  vertical: boolean,
) {
  const native = trySpeechSpace(src, clean, frame, areas, vertical);
  if (native !== undefined) return native;
  const parts = separatedPaper(src, clean, frame, areas);
  if (!parts) return;
  const background = new PNG({ width: src.width, height: src.height });
  clean.data.copy(background.data);
  // Only the layout evidence changes. Preserve the erased page and
  // the reference that the user picked for style matching.
  for (const i of parts.speech.indices) {
    const k = 4 * i;
    for (let c = k; c < k + 4; c++) background.data[c] = src.data[c];
  }
  return { background, ...bounds(parts.body, frame, src, vertical) };
}

export function speechEdge(
  work: LetteringWork,
  src: PNG,
  clean: PNG | undefined,
  text: string,
) {
  if (
    !clean ||
    !/^[가-힣]{1,6}$/u.test(text) ||
    src.width !== clean.width ||
    src.height !== clean.height
  )
    return;
  const target = work.dimensions.target;
  const frame = letteringReferenceFrame(src, target);
  const areas = nearbySpeech(work, frame);
  if (!areas.length) return;
  const vertical = target.height > target.width;
  const reference = speechReference(src, clean, frame, areas, vertical);
  if (!reference) return;
  return {
    background: reference.background,
    place(style: SoundComposition) {
      if (!style.hand || style.cells.length !== text.length) return;
      const space = measuredSpace(reference, frame, src, vertical);
      fit(style.cells, space, vertical);
      if (style.alternate) fit(style.alternate, space, vertical);
    },
  };
}

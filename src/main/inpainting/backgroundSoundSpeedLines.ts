import { tryBrushRow } from "../runtimeSupport/nativeSound";
import type {
  BackgroundSound,
  BackgroundGlyph,
} from "../application/backgroundSoundEvidence";
import { median } from "./qwenSoundRim";
import { type SoundStroke, speedStrokes } from "./backgroundSoundStrokes";
import {
  spread,
  shrink,
  visit,
  type Field,
  type Part,
} from "./backgroundSoundGrid";
import { clipBackgroundCells } from "./backgroundSoundCells";

type RowStrokes = NonNullable<ReturnType<typeof speedStrokes>>;
type Cell = { cx: number; cy: number; part: Part };

// Reconnect white paper through a narrow ruled line only if that line
// stays vertical. This keeps a foreground face enclosed by its own outline.
function thinLines(f: Field, nib: number) {
  const { gray, w, h } = f;
  const width = Math.max(2, Math.round(0.33 * nib));
  const paper = gray.map((v) => Number(v >= 172));
  const thin = new Uint8Array(gray.length);
  for (let y = 0; y < h; y++) {
    let previous = -1;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!paper[i]) continue;
      if (previous >= 0 && x - previous <= width + 1)
        thin.fill(1, y * w + previous + 1, i);
      previous = x;
    }
  }
  for (let x = 0; x < w; x++) {
    let top = h;
    for (let y = 0; y <= h; y++) {
      const i = y * w + x;
      if (y < h && thin[i]) {
        top = Math.min(top, y);
        continue;
      }
      if (top === h) continue;
      const value = Number(y - top >= 1.4 * nib);
      for (let k = top; k < y; k++) {
        thin[k * w + x] = value;
        paper[k * w + x] = value;
      }
      top = h;
    }
  }
  return { paper, thin };
}

function stripedPaper(f: Field, n: number) {
  const { paper, thin } = thinLines(f, n);
  const r = Math.max(1.5, n * 0.28);
  const pieces = f.grid.components(shrink(f, paper, r), Math.round(2 * n * n));
  const air = new Uint8Array(thin.length),
    front = new Uint8Array(thin.length);
  let total = 0,
    count = 0;
  for (const p of pieces) {
    let traces = 0;
    visit(p, f.w, (i) => {
      traces += thin[i];
    });
    const layer = traces > p.area * 0.022 ? air : front;
    if (layer === front && p.area < 11 * n * n) continue;
    if (layer === air) {
      total += p.area;
      count += traces;
    }
    visit(p, f.w, (i) => {
      layer[i] = 1;
    });
  }
  if (total < 0.33 * thin.length || count < 0.015 * thin.length) return;
  return {
    sky: spread(f, air, r),
    border: spread(f, front, r + 0.6 * n),
    thin,
  };
}

// A broad white area on its own is insufficient. Require several
// equally spaced ink clusters with diagonals on the same slanted baseline.
function glyphRow(pieces: Part[], s: RowStrokes, f: Field) {
  const n = s.nib;
  const cells = pieces
    .filter(
      ({ rect: b, area }) =>
        area > 12 * n * n &&
        b.w >= 5 * n &&
        b.h >= 8 * n &&
        b.w <= 17 * n &&
        b.h <= 23 * n &&
        b.w <= 1.25 * b.h,
    )
    .map((p) => ({
      cx: p.rect.x + p.rect.w / 2,
      cy: p.rect.y + p.rect.h * 0.4,
      part: p,
    }))
    .sort((a, b) => a.cx - b.cx);
  if (cells.length < 4 || cells.length > 22) return;
  const first = cells[0],
    last = cells[cells.length - 1];
  const span = last.cx - first.cx;
  if (span < f.w * 0.52 || Math.abs(last.cy - first.cy) > span * 0.32) return;
  const pitch = span / (cells.length - 1);
  if (pitch < n * 5 || pitch > n * 17) return;
  const slope = (last.cy - first.cy) / span;
  if (!aligned(cells, pitch, slope, s)) return;
  return { cells, pitch };
}

function aligned(cells: Cell[], pitch: number, slope: number, s: RowStrokes) {
  const first = cells[0],
    n = s.nib;
  let known = 0;
  for (let j = 0; j < cells.length; j++) {
    const { cx, cy } = cells[j];
    if (Math.abs(cy - first.cy - (cx - first.cx) * slope) > n * 3.2) return;
    if (j && Math.abs(cx - cells[j - 1].cx - pitch) > pitch * 0.66) return;
    if (
      s.diagonal.some(
        (a) => Math.abs(a.x - cx) < pitch * 0.5 && Math.abs(a.y - cy) < n * 7,
      )
    )
      known++;
  }
  return known >= Math.max(3, cells.length * 0.5);
}

function rowParts(pieces: Part[], cells: Cell[], n: number, f: Field) {
  const result = new Uint8Array(f.gray.length);
  for (const p of pieces) {
    const { x, y, w, h } = p.rect,
      side = Math.max(w, h);
    const close = cells.some(
      (c) =>
        Math.abs(c.cx - x - w / 2) < n * 8 &&
        Math.abs(c.cy - y - h / 2) < n * 8,
    );
    if (
      !cells.some((c) => c.part === p) &&
      !(side > 1.8 * n && side < 5.4 * n && close)
    )
      continue;
    visit(p, f.w, (i) => {
      result[i] = 1;
    });
  }
  return result;
}

// At a crossing the outer side of a pen can be thinner than the core.
function traceArm(f: Field, arm: SoundStroke, ink: Uint8Array) {
  for (
    let i = Math.max(0, Math.floor(arm.x - arm.length / 2));
    i < Math.min(f.w, arm.x + arm.length / 2);
    i++
  ) {
    const mid = arm.y + (i - arm.x) * arm.slope;
    const r = 0.57 * arm.width;
    for (
      let y = Math.max(0, Math.ceil(mid - r));
      y < Math.min(f.h, mid + r);
      y++
    ) {
      const j = y * f.w + i;
      if (f.gray[j] < 143) ink[j] = 1;
    }
  }
}
type Paper = NonNullable<ReturnType<typeof stripedPaper>>;
function masks(
  f: Field,
  s: RowStrokes,
  cells: Cell[],
  parts: Part[],
  { sky, border, thin }: Paper,
) {
  const n = s.nib,
    letter = rowParts(parts, cells, n, f);
  for (const b of s.bars) {
    if (
      cells.some(
        (g) => Math.abs(g.cx - b.x) < n * 6.4 && Math.abs(g.cy - b.y) < n * 2.2,
      )
    )
      traceArm(f, b, letter);
  }
  const d = f.grid.distance(letter);
  const core = letter.map((a, i) =>
    Number(
      !border[i] && (a || (!thin[i] && d[i] <= 0.32 * n && f.gray[i] < 155)),
    ),
  );
  const ink = spread(f, core, 1.5).map((a, i) =>
    Number(!!a && !border[i] && !f.protected[i]),
  );
  const open = ink.map((a, i) =>
    Number(a || (!border[i] && sky[i] && !f.protected[i])),
  );
  return { ink, open };
}

function pose(
  c: Omit<Cell, "part"> & { part: Pick<Part, "rect"> },
  pitch: number,
  s: RowStrokes,
): BackgroundGlyph {
  const near = (a: SoundStroke) =>
    Math.abs(a.x - c.cx) < pitch * 0.53 && Math.abs(a.y - c.cy) < 9 * s.nib;
  const arms = s.bars.filter(near);
  const stems = s.stems.filter(near);
  const w = Math.min(c.part.rect.w + s.nib * 1.6, pitch * 1.08);
  const h = c.part.rect.h;
  return {
    x: c.cx - w / 2,
    y: c.part.rect.y,
    w,
    h,
    angle: Math.atan(median((arms.length ? arms : s.bars).map((a) => a.slope))),
    slant: median((stems.length ? stems : s.stems).map((a) => a.slope)),
    stroke: s.nib,
    paper: 255,
    visible: 0,
  };
}

export function speedLineSound(f: Field): BackgroundSound | undefined {
  if (f.w < f.h * 2 || f.w < 248) return;
  let white = 0;
  for (const v of f.gray) if (v >= 244) white++;
  if (white < f.gray.length * 0.58) return;
  const s = speedStrokes(f.gray, f.w, f.h);
  if (!s) return;
  const rowScan = tryBrushRow(f, s);
  if (rowScan === null) return;
  if (rowScan) {
    const { ink, open, cells, pitch } = rowScan;
    const glyphs = cells.map((c) => ({
      ...pose(c, pitch, s),
      visible: c.visible,
      paper: c.paper,
    }));
    return { ink, open, glyphs, speedLines: true };
  }
  return portableRow(f, s);
}
function portableRow(f: Field, s: RowStrokes): BackgroundSound | undefined {
  // Keep the erosion just below the next whole-pixel distance. A thin
  // arm can be only two thirds of the median stroke width.
  const n = s.nib,
    r = Math.round(n / 3) - 0.1;
  const paper = stripedPaper(f, n);
  if (!paper) return;
  const dark = f.gray.map((v) => Number(v < 130));
  const thick = spread(f, shrink(f, dark, r), r);
  const parts = f.grid.components(thick, Math.floor(0.65 * n * n));
  const row = glyphRow(parts, s, f);
  if (!row) return;
  const { ink, open } = masks(f, s, row.cells, parts, paper);
  const glyphs = clipBackgroundCells(
    row.cells.map((c) => pose(c, row.pitch, s)),
    open,
    f,
  );
  if (
    glyphs.length !== row.cells.length ||
    glyphs.some((g) => g.visible < 0.36)
  )
    return;
  return { ink, open, glyphs, speedLines: true };
}

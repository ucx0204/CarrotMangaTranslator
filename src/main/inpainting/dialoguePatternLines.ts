import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { expandRect, type PixelRect as Rect } from "./maskGeometry";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { visitMaskComponents } from "./rasterMasks";

type Image = {
  source: Buffer;
  result: Buffer;
  width: number;
  height: number;
  em: number;
  selected: Mask;
  boundary: Mask;
  changed: Uint8Array;
  clear: (area: Rect) => boolean;
};

function plate(image: Image) {
  const { source, result, width, height, em, selected, boundary } = image;
  const frame = expandRect(boundary.bounds, width, height, Math.ceil(em * 5.5));
  const { w, h } = frame;
  if (w * h > 540000 || !image.clear(boundary.bounds)) return;
  const glyph = projectWindowMask(selected, frame),
    active = projectWindowMask(boundary, frame);
  const at = (i: number) =>
    (frame.y + Math.floor(i / w)) * width + frame.x + (i % w);
  const tone = new Uint8Array(w * h),
    ink = new Uint8Array(tone.length);
  let printed = 0,
    lost = 0;
  for (let i = 0; i < tone.length; i++) {
    const p = 4 * at(i),
      g = source[p + 1];
    if (source[p] !== g || source[p + 2] !== g || source[p + 3] !== 255) return;
    tone[i] = g;
    ink[i] = Number(g < 165);
    if (glyph[i] && g < 142) {
      printed++;
      lost += Number(active[i] && result[p + 1] >= 145);
    }
  }
  if (printed >= 100 && lost >= 0.95 * printed)
    return { image, w, h, tone, ink, at, active, glyph };
}
type Plate = NonNullable<ReturnType<typeof plate>>;
type Beam = {
  r: Rect;
  points: number[];
  dark: number;
  inside: number;
  axis: number;
};
type Shift = { x: number; y: number; step: number };

// Require a continuous thin pen on both sides of the boundary. Compare
// darkness and apparent thickness in the same three-pixel cross section.
function chord(f: Plate, i: number, x: number, y: number) {
  const { w, tone, active, ink } = f;
  const span = Math.abs(x) === 6 ? w : 1;
  let inside = 0,
    outside = 0,
    a = 0,
    b = 0,
    t = 0,
    u = 0;
  for (let d = -6; d <= 6; d++) {
    const j = i + Math.round((d * x) / 6) + Math.round((d * y) / 6) * w;
    if (Boolean(active[j]) !== d >= 0) continue;
    const g = Math.min(tone[j - span], tone[j], tone[j + span]);
    if (g >= 165) continue;
    const width = ink[j - span] + ink[j] + ink[j + span];
    if (d < 0) {
      outside++;
      a += g;
      t += width;
    } else {
      inside++;
      b += g;
      u += width;
    }
  }
  return (
    outside >= 5 &&
    inside >= 6 &&
    Math.abs(a / outside - b / inside) <= 46 &&
    Math.abs(t / outside - u / inside) <= 0.8
  );
}

function crossing(f: Plate, i: number) {
  const { w, h, active, ink } = f,
    x = i % w,
    y = Math.floor(i / w);
  if (Math.min(x, y, w - 1 - x, h - 1 - y) < 7) return 0;
  if (
    ![1, -1, w, -w, w + 1, w - 1, 1 - w, -1 - w].some(
      (d) => ink[i + d] && !active[i + d],
    )
  )
    return 0;
  for (let r = -6; r <= 6; r++) {
    if (Math.abs(r) < 2) continue;
    if (chord(f, i, r, 6) || chord(f, i, 6, r)) return Math.sign(r);
    if (chord(f, i, r, -6) || chord(f, i, -6, r)) return -Math.sign(r);
  }
  return 0;
}

function broad(ink: Uint8Array, w: number, i: number) {
  return ink[i - 1] && ink[i + 1] && ink[i - w] && ink[i + w];
}
function candidate(r: Rect, area: number, em: number) {
  const span = Math.max(r.w, r.h);
  return area <= 6 * span && area <= 0.36 * r.w * r.h && span >= 0.44 * em;
}
function collect(f: Plate, runs: readonly number[], area: number, r: Rect) {
  const {
    w,
    ink,
    active,
    glyph,
    tone,
    image: { em },
  } = f;
  if (!candidate(r, area, em)) return;
  let dark = 0,
    inside = 0,
    thick = 0,
    axis = 0;
  const points: number[] = [];
  for (let z = 0; z < runs.length; z += 2)
    for (let i = runs[z]; i < runs[z + 1]; i++) {
      if (glyph[i]) return;
      points.push(i);
      if (broad(ink, w, i)) thick++;
      if (tone[i] < 115) dark++;
      if (active[i]) {
        inside++;
        axis ||= crossing(f, i);
      }
    }
  if (thick > 0.12 * area || dark < 0.42 * area) return;
  if (Math.min(inside, area - inside) < 0.24 * em) axis = 0;
  return { r, points, axis, dark, inside };
}

function shifts(f: Plate, a: Beam, b: Beam, seen: Map<number, Shift>) {
  const {
      w,
      image: { em },
    } = f,
    p = a.r,
    q = b.r;
  if (Math.max(Math.abs(q.w - p.w), Math.abs(q.h - p.h)) > 0.45 * em) return;
  for (const x of [q.x - p.x, q.x + q.w - p.x - p.w])
    for (const y of [q.y - p.y, q.y + q.h - p.y - p.h]) {
      const d = Math.hypot(x, y);
      if (d >= 1.5 * em && d <= 8 * em)
        seen.set(y * w + x, { x, y, step: y * w + x });
    }
}

// Each crossing gets one vote. A repeated grid, a regular hatch or
// parallel bars cannot choose a unique replica in opposing directions.
function register(f: Plate, anchors: Beam[], others: Beam[]) {
  const votes = new Map<number, { move: Shift; count: number }>();
  for (const a of anchors) {
    const seen = new Map<number, Shift>();
    for (const b of others) shifts(f, a, b, seen);
    for (const [step, move] of seen) {
      const v = votes.get(step);
      if (v) v.count++;
      else votes.set(step, { move, count: 1 });
    }
  }
  const [v, other] = [...votes.values()].filter((v) => v.count >= 3);
  if (v && !other) return v.move;
}

function aligned(f: Plate, i: number, d: Shift) {
  const { w, h } = f,
    x = (i % w) + d.x,
    y = Math.floor(i / w) + d.y;
  return x > 1 && x < w - 2 && y > 1 && y < h - 2;
}
function match(f: Plate, line: Beam, labels: Uint8Array, d: Shift) {
  const votes = new Map<number, number>();
  for (const i of line.points) {
    if (!aligned(f, i, d)) return;
    const id = labels[i + d.step];
    if (id) votes.set(id, (votes.get(id) ?? 0) + 1);
  }
  for (const [id, n] of votes) {
    if (n < 0.7 * line.points.length) continue;
    let strong = 0;
    for (const i of line.points)
      if (f.tone[i] < 115 && labels[i + d.step] === id) strong++;
    if (strong >= 0.92 * line.dark) return id - 1;
  }
}

// Check the replica in reverse as well. A longer, unrelated drawing can
// share one short side with the visible line and bring in extra ink.
function backed(f: Plate, line: Beam, d: Shift) {
  let visible = 0,
    solid = 0,
    alignedInk = 0;
  for (const donor of line.points) {
    const i = donor - d.step;
    if (!aligned(f, i, d) || i < 0 || i >= f.ink.length || f.glyph[i]) continue;
    visible++;
    if (f.tone[donor] >= 115) continue;
    solid++;
    alignedInk += Number(f.tone[i] < 200);
  }
  return (
    visible >= 0.4 * line.points.length &&
    solid >= 12 &&
    alignedInk >= 0.9 * solid
  );
}

function verified(f: Plate, lines: Beam[], donors: Beam[], d: Shift) {
  const labels = new Uint8Array(f.ink.length);
  donors.forEach(({ points }, j) => {
    for (const i of points) labels[i] = j + 1;
  });
  const pairs: { a: Beam; b: Beam }[] = [];
  const used = new Set<number>();
  let left = 0,
    right = 0;
  for (const a of lines) {
    if (a.inside < 8) continue;
    const j = match(f, a, labels, d);
    if (j === undefined || !backed(f, donors[j], d)) continue;
    if (used.has(j)) return;
    used.add(j);
    pairs.push({ a, b: donors[j] });
    if (a.axis < 0) left++;
    if (a.axis > 0) right++;
  }
  if (left && right && left + right >= 3) return pairs;
}

// Small detached tips need direct support from BOTH originals. They can
// retain a visible dot but cannot extend behind any selected glyph.
function dashes(f: Plate, d: Shift, runs: readonly number[], keep: Uint8Array) {
  let hits = 0,
    miss = 0,
    n = 0;
  for (let k = 0; k < runs.length; k += 2)
    for (let i = runs[k]; i < runs[k + 1]; i++) {
      if (f.glyph[i] || !f.active[i] || !aligned(f, i, d)) return;
      if (f.tone[i + d.step] < 195) hits++;
      else if (f.tone[i] < 140) miss++;
      n++;
    }
  if (hits < 0.5 * n || miss > 1) return;
  for (let k = 0; k < runs.length; k += 2) keep.fill(1, runs[k], runs[k + 1]);
}

function adjacent(bits: Uint8Array, i: number, w: number) {
  for (let j = i - w; j <= i + w; j += w)
    if (bits[j - 1] || bits[j] || bits[j + 1]) return true;
  return false;
}

function outside(f: Plate, i: number, d: Shift) {
  return aligned(f, i, d) && !f.active[i + d.step];
}
function paper(result: Buffer, p: number) {
  const g = result[p + 1];
  return (
    g >= 180 &&
    result[p + 3] === 255 &&
    Math.abs(result[p] - g) < 12 &&
    Math.abs(result[p + 2] - g) < 12
  );
}
// Inspect the entire destination before writing. The composite already
// changed these pixels. A dark reconstruction or an unregistered source
// is not permission to overwrite any part of the result.
function touch(f: Plate, keep: Uint8Array, copy: Uint8Array, d: Shift) {
  const {
    w,
    active,
    glyph,
    tone,
    at,
    image: { source, result, changed },
  } = f;
  const samples: number[] = [];
  for (let i = 0; i < active.length; i++) {
    if (!active[i]) continue;
    if (!adjacent(glyph[i] ? copy : keep, i, w)) continue;
    const src = glyph[i] ? i + d.step : i;
    if (tone[src] >= 241) continue;
    if (glyph[i] && !outside(f, i, d)) return;
    const j = at(i),
      p = 4 * j;
    if (!changed[j]) continue;
    if (!paper(result, p)) return;
    samples.push(j, at(src));
  }
  for (let k = 0; k < samples.length; k += 2) {
    const j = samples[k],
      i = samples[k + 1];
    result.writeUInt32LE(source.readUInt32LE(4 * i), 4 * j);
    changed[j] = Number(
      source.readUInt32LE(4 * j) !== result.readUInt32LE(4 * j),
    );
  }
}

function recover(f: Plate, lines: Beam[], donors: Beam[], d: Shift) {
  const pairs = verified(f, lines, donors, d);
  if (!pairs) return;
  const keep = new Uint8Array(f.ink.length),
    copy = new Uint8Array(f.ink.length);
  for (const { a, b } of pairs) {
    for (const i of a.points) keep[i] = 1;
    for (const j of b.points) if (f.glyph[j - d.step]) copy[j - d.step] = 1;
  }
  visitMaskComponents(f.ink, f.w, f.h, 3, (runs, n, r) => {
    const span = Math.max(r.w, r.h);
    if (n <= 2 * span && span <= 8 && Math.min(r.w, r.h) >= 2)
      dashes(f, d, runs, keep);
  });
  touch(f, keep, copy, d);
}

/** Retain the original pen in a caption's composite margin. Transfer a
 * missing segment only from the unique verified copy on the same page. */
export function restorePatternLines(image: Image) {
  const f = plate(image);
  if (!f) return;
  const lines: Beam[] = [];
  visitMaskComponents(
    f.ink,
    f.w,
    f.h,
    Math.max(12, Math.round(0.5 * image.em)),
    (runs, n, r) => {
      if (lines.length > 128) return;
      const line = collect(f, runs, n, r);
      if (line) lines.push(line);
    },
  );
  if (lines.length > 128) return;
  const anchors = lines.filter((p) => p.axis);
  if (anchors.length < 3 || anchors.length > 24) return;
  const donors = lines.filter(
    (q) => !q.axis && q.inside < 0.1 * q.points.length,
  );
  const move = register(f, anchors, donors);
  if (!move) return;
  const r = image.boundary.bounds;
  if (image.clear({ ...r, x: r.x + move.x, y: r.y + move.y }))
    recover(f, lines, donors, move);
}

import { PNG } from "pngjs";
import type { TranslationBlock } from "../../shared/textTypes";
import { inkBands } from "./ideogramLetteringColors";
import { visitLetteringCounters } from "./ideogramLetteringStroke";

type Rect = { x: number; y: number; w: number; h: number };
type Body = Rect & { area: number; dense: boolean };
type Move = { from: Rect; to: Rect; scale: number };

function body(
  q: Uint32Array,
  n: number,
  mask: Uint8Array,
  w: number,
  h: number,
  step: number,
): Body | undefined {
  let l = w,
    r = 0,
    t = h,
    b = 0,
    core = 0,
    dark = 0;
  for (let k = 0; k < n; k++) {
    const i = q[k],
      x = i % w,
      y = Math.floor(i / w);
    l = Math.min(l, x);
    r = Math.max(r, x + 1);
    t = Math.min(t, y);
    b = Math.max(b, y + 1);
    let neighbors = 0;
    for (let j = i - w; j <= i + w; j += w)
      neighbors += mask[j - 1] + mask[j] + mask[j + 1];
    core += Number(neighbors === 9);
    dark += Number(neighbors >= 7);
  }
  // The source crop has a 6% matte. Long rules and art entering across
  // that edge are poor evidence for a letter center.
  if (Math.min(l / w, 1 - r / w, t / h, 1 - b / h) < 0.07) return;
  const dx = r - l,
    dy = b - t;
  if (
    dx < w * 0.08 ||
    dy < h * 0.064 ||
    Math.max(dx, dy) > Math.min(dx, dy) * 6
  )
    return;
  if (dark < n * 0.2 || core < n * 0.025 || n > dx * dy * 0.8) return;
  // Thick rectangular window frames can survive all the density checks.
  if ([l, r - 1].every((x) => mask[t * w + x] && mask[(b - 1) * w + x])) return;
  return {
    x: ((l + r) * step) / 2,
    y: ((t + b) * step) / 2,
    w: dx * step,
    h: dy * step,
    area: n,
    dense: dark >= 0.36 * n && core >= 0.12 * n,
  };
}

function bodies({ width, height, data }: PNG) {
  const step = Math.max(2, Math.round(Math.min(width, height) / 96));
  const w = Math.floor(width / step),
    h = Math.floor(height / step);
  const sums = new Uint32Array(w * h);
  for (let y = 0; y < h * step; y++) {
    const row = Math.floor(y / step) * w;
    for (let x = 0; x < w * step; x++)
      sums[row + Math.floor(x / step)] += data[4 * (y * width + x) + 1];
  }
  const mask = Uint8Array.from(sums, (v) => Number(v < step * step * 103));
  const list: Body[] = [];
  visitLetteringCounters(
    mask.map((v) => 1 - v),
    w,
    (q, n) => {
      if (n < w * h * 0.003) return;
      const candidate = body(q, n, mask, w, h, step);
      if (candidate) list.push(candidate);
    },
  );
  return list;
}

// A repeated sound can follow the action diagonally, or occupy several
// independent columns. Only trust isolated strokes that agree on the order.
function wordCenters(src: PNG, count: number, length: number) {
  const { width: w, height: h } = src;
  const list = bodies(src)
    .filter((b) => b.dense)
    .sort((a, b) => a.y - b.y);
  const pitch = h / (length * count);
  if (
    list.length === count * length &&
    list.every((p, i) => !i || p.y - list[i - 1].y > pitch * 0.51)
  )
    return list;
  const step = h / count;
  const groups = Array.from({ length: count }, (_, i) =>
    list.filter(
      (p) => Math.min(count - 1, Math.floor((p.y + pitch * 0.13) / step)) === i,
    ),
  );
  const centers = groups.map((chunk) => {
    const mass = chunk.reduce((v, p) => v + p.area, 0);
    return mass ? chunk.reduce((v, p) => v + p.x * p.area, 0) / mass : w / 2;
  });
  return Array.from({ length: length * count }, (_, i) => {
    const j = Math.floor(i / length);
    return { x: centers[j], y: (i + 0.5) * pitch };
  });
}

export function soundGuideCells(src: PNG, words: string[], parallel: boolean) {
  const { width: w, height: h } = src;
  const count = words.length,
    length = words[0].length;
  const centers = parallel ? [] : wordCenters(src, count, length);
  const spread =
    centers.length &&
    Math.max(...centers.map((p) => p.x)) - Math.min(...centers.map((p) => p.x));
  const diagonal = count > 1 && spread > w * 0.3;
  const lane = w / (parallel ? count : 1),
    pitch = h / (parallel ? length : length * count);
  return words.flatMap((word, index) =>
    Array.from(word, (char, j) => {
      const point = centers[index * length + j];
      const x = point?.x ?? w - (index + 0.5) * lane;
      const y = point?.y ?? (j + 0.5) * pitch;
      const dot = char === "…";
      const px = Math.min(pitch * 0.81, lane * 0.77);
      const size = dot ? px * 0.64 : px;
      const a = dot ? Math.PI / 2 : 0;
      const shift = (j - (length - 1) / 2) * px * 0.11;
      const width = diagonal ? Math.min(lane * 0.78, size * 1.28) : size;
      const cx = Math.max(width * 0.59, Math.min(w - width * 0.59, x + shift));
      const cy = Math.max(size * 0.61, Math.min(h - size * 0.61, y));
      return {
        x: cx - width / 2,
        y: cy - size / 2,
        w: width,
        h: size,
        angle: a,
      };
    }),
  );
}

function envelope(rects: Rect[]): Rect {
  const l = Math.min(...rects.map((p) => p.x - p.w / 2)),
    r = Math.max(...rects.map((p) => p.x + p.w / 2));
  const t = Math.min(...rects.map((p) => p.y - p.h / 2)),
    b = Math.max(...rects.map((p) => p.y + p.h / 2));
  return { x: (l + r) / 2, y: (t + b) / 2, w: r - l, h: b - t };
}

// Split at whole empty rows. Leave a guide intact when an internal gap
// in a syllable could be confused with a break between syllables.
function guideRows(guide: PNG, count: number, ellipsis: boolean) {
  const { width: w, height: h, data } = guide;
  const projection = new Uint32Array(h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) projection[y] += 255 - data[4 * (y * w + x)];
  const bands = inkBands(projection, count + Number(ellipsis));
  if (!bands) return;
  let inside = 0,
    between = h;
  const rows = bands.map(({ start, end }, i) => {
    if (i) between = Math.min(between, start - bands[i - 1].end);
    let l = w,
      r = 0,
      gap = 0;
    for (let y = start; y < end; y++) {
      gap = projection[y] ? 0 : gap + 1;
      inside = Math.max(inside, gap);
      for (let x = 0; x < w; x++) {
        if (data[4 * (y * w + x)] === 255) continue;
        l = Math.min(l, x);
        r = Math.max(r, x + 1);
      }
    }
    return { x: (l + r) / 2, y: (start + end) / 2, w: r - l, h: end - start };
  });
  const letters = rows.slice(0, count),
    tallest = Math.max(...letters.map((p) => p.h));
  if (rows.some((p) => p.w > w * 0.91)) return;
  if (between < Math.max(tallest * 0.13, inside * 1.4)) return;
  if (Math.min(...letters.map((p) => p.h)) < tallest * 0.58) return;
  if (ellipsis && rows[count].w > Math.max(...letters.map((p) => p.w)) * 0.52)
    return;
  return rows;
}

function move(
  guide: PNG,
  from: Rect,
  x: number,
  y: number,
  scale: number,
): Move {
  const w = from.w * scale,
    h = from.h * scale;
  const mx = guide.width * 0.045 + w / 2,
    my = guide.height * 0.04 + h / 2;
  return {
    from,
    to: {
      x: Math.max(mx, Math.min(guide.width - mx, x)),
      y: Math.max(my, Math.min(guide.height - my, y)),
      w,
      h,
    },
    scale,
  };
}

function groups(list: Body[], p: PNG) {
  let gap = 0,
    split = 0,
    last = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i],
      distance = c.y - c.h / 2 - last;
    if (i && distance > gap) {
      gap = distance;
      split = i;
    }
    last = Math.max(last, c.y + c.h / 2);
  }
  if (gap < p.height * 0.16) return;
  const pair = [list.slice(0, split), list.slice(split)];
  const targets = pair.map(envelope);
  if (targets.some((r) => r.w < p.width * 0.22 || r.h < p.height * 0.135))
    return;
  if (targets[0].y > p.height * 0.39 || targets[1].y < p.height * 0.61) return;
  const sizes = pair.map((cluster) =>
    cluster.reduce((sum, c) => sum + c.area, 0),
  );
  if (Math.min(...sizes) < 0.3 * Math.max(...sizes)) return;
  return targets;
}

function separated(guide: PNG, rows: Rect[], targets: Rect[]) {
  const half = rows.length / 2;
  const sets = [rows.slice(0, half), rows.slice(half)];
  return sets.flatMap((set, i) => {
    const box = envelope(set),
      target = targets[i];
    const scale = Math.min(
      1,
      Math.max(0.78, Math.sqrt((target.w * target.h) / (box.w * box.h))),
    );
    // Tighten the pair within each cluster, keeping each syllable rigid.
    const pitch = half === 1 ? 0 : (set[0].h + set[1].h) * 0.58 * scale;
    return set.map((r, k) =>
      move(
        guide,
        r,
        target.x + (r.x - box.x) * scale,
        target.y + (k - 0.5) * pitch,
        scale,
      ),
    );
  });
}

// A diagonal needs at least three broad stroke bodies with consistent
// horizontal travel. A rail or one slanted glyph cannot define its slope.
function diagonal(guide: PNG, rows: Rect[], list: Body[], n: number) {
  const { width: w, height: h } = guide;
  const line = list.filter((c) => c.dense && c.w > w * 0.16 && c.h > h * 0.08);
  if (line.length < 3 || line.length > 5) return;
  const a = line[0],
    b = line[line.length - 1];
  const dx = b.x - a.x,
    dy = b.y - a.y,
    slope = dx / dy;
  if (
    Math.abs(dx) < w * 0.23 ||
    dy < h * 0.4 ||
    Math.abs(slope) < 0.14 ||
    Math.abs(slope) > 0.66
  )
    return;
  for (let i = 1; i < line.length; i++) {
    const c = line[i],
      before = line[i - 1];
    if (
      c.y - before.y < h * 0.1 ||
      (c.x - before.x) * Math.sign(dx) < w * 0.05 ||
      Math.abs(c.x - a.x - slope * (c.y - a.y)) > w * 0.1
    )
      return;
  }
  const height = Math.max(...rows.slice(0, n).map((r) => r.h));
  const top = a.y - Math.max(0, a.h - height) * 0.32,
    bottom = b.y + Math.max(0, b.h - height) * 0.32;
  const pitch = (bottom - top) / (n - 1),
    scale = Math.min(1, pitch / (height * 1.13));
  if (scale < 0.8) return;
  return rows.map((r, i) =>
    move(guide, r, a.x + (dx * i) / (n - 1), top + i * pitch, scale),
  );
}

function plan(src: PNG, guide: PNG, rows: Rect[], n: number) {
  const list = bodies(src);
  const pair = rows.length === n && n % 2 === 0 && groups(list, guide);
  if (pair) return separated(guide, rows, pair);
  if (n > 2) return diagonal(guide, rows, list, n);
}

function paint(p: PNG, out: PNG, { from, to, scale }: Move) {
  const left = from.x - from.w / 2,
    top = from.y - from.h / 2;
  const at = (x: number, y: number) =>
    x < left || y < top || x >= left + from.w || y >= top + from.h
      ? 255
      : p.data[4 * (y * p.width + x)];
  const bottom = Math.ceil(to.y + to.h / 2),
    right = Math.ceil(to.x + to.w / 2);
  for (let y = Math.floor(to.y - to.h / 2); y < bottom; y++)
    for (let x = Math.floor(to.x - to.w / 2); x < right; x++) {
      const px = from.x + (x + 0.5 - to.x) / scale - 0.5,
        py = from.y + (y + 0.5 - to.y) / scale - 0.5;
      const i = Math.floor(px),
        j = Math.floor(py),
        a = px - i,
        b = py - j;
      const value =
        (1 - b) * ((1 - a) * at(i, j) + a * at(i + 1, j)) +
        b * ((1 - a) * at(i, j + 1) + a * at(i + 1, j + 1));
      const k = 4 * (y * p.width + x);
      out.data[k] = out.data[k + 1] = out.data[k + 2] = Math.round(value);
    }
}

/** Automatic monochrome SFX only. Never copy original pixels to a guide. */
export function placeSoundGuide(
  src: PNG,
  guide: PNG,
  specimen: TranslationBlock,
): PNG {
  const { width, height } = guide;
  if (
    specimen.textRole !== "sound" ||
    specimen.renderDirection !== "vertical" ||
    width !== src.width ||
    height !== src.height
  )
    return guide;
  const match = /^([가-힣]{2,4})(…?)$/u.exec(
    specimen.translatedText.normalize("NFC"),
  );
  if (!match) return guide;
  const n = match[1].length,
    marks = !!match[2];
  const rows = guideRows(guide, n, marks);
  if (!rows) return guide;
  const moves = plan(src, guide, rows, n);
  if (!moves) return guide;
  for (let i = 1; i < moves.length; i++) {
    const a = moves[i - 1].to,
      b = moves[i].to;
    if (b.y - a.y - (a.h + b.h) / 2 < Math.min(width, height) * 0.025)
      return guide;
  }
  const output = new PNG({ width, height });
  output.data.fill(255);
  for (const m of moves) paint(guide, output, m);
  return output;
}

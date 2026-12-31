import { tryBrushStrokes } from "../runtimeSupport/nativeSound";
import { median } from "./qwenSoundRim";

// A hand-drawn roar can run behind several balloons. The visible portions
// still carry parallel brush edges even when no complete glyph survives.
type Run = { t: number; c: number; span: number };
type Strip = { runs: Run[]; tip: Run };
type Axis = {
  gray: Uint8Array;
  w: number;
  h: number;
  min: number;
  vertical: boolean;
};
export type SoundStroke = {
  x: number;
  y: number;
  length: number;
  width: number;
  slope: number;
  vertical: boolean;
  scuffed: number;
};

function readLine(a: Axis, t: number, accept: (run: Run) => void) {
  const start = a.vertical ? t * a.w : t,
    step = a.vertical ? 1 : a.w;
  const limit = a.vertical ? a.w : a.h;
  let x = 0;
  while (x < limit) {
    if (a.gray[start + x * step] > 133) {
      x++;
      continue;
    }
    const left = x++;
    const tolerance = Math.max(1, Math.round(a.min * 0.25));
    let last = left;
    while (x < limit && x - last <= tolerance + 1) {
      if (a.gray[start + x * step] <= 133) last = x;
      x++;
    }
    x = last + 1;
    const span = x - left;
    if (span >= a.min && span <= Math.min(a.w, a.h) * 0.35)
      accept({ t, c: left + (span - 1) / 2, span });
  }
}
function continuation(s: Strip, r: Run) {
  const prev = s.tip;
  if (prev.t === r.t || Math.abs(prev.c - r.c) > 2.5 * (r.t - prev.t))
    return false;
  return (
    Math.abs(prev.span - r.span) <=
      Math.max(3, Math.min(prev.span, r.span) * 0.34) &&
    Math.abs(s.runs[0].span - r.span) <=
      Math.max(4, Math.min(s.runs[0].span, r.span) * 0.4)
  );
}

// Dark cores with lighter scratches are characteristic of dry brushwork.
// A halftone, ribbon or a band of hair rarely has two sustained pale flanks.
function surface(a: Axis, runs: Run[]) {
  let dark = 0,
    count = 0,
    pale = 0,
    tracks = 0;
  const step = a.vertical ? 1 : a.w,
    limit = a.vertical ? a.w : a.h;
  for (const { t, c, span } of runs) {
    const first = a.vertical ? t * a.w : t,
      left = c - (span - 1) / 2;
    const pad = Math.max(1, Math.floor(0.15 * span));
    let low = 255,
      high = 0;
    for (let i = pad; i < span - pad; i++) {
      const v = a.gray[first + (left + i) * step];
      dark += Number(v < 48);
      low = Math.min(low, v);
      high = Math.max(high, v);
      count++;
    }
    const flank = Math.max(2, Math.round(a.min * 0.4));
    if (left >= flank && a.gray[first + (left - flank) * step] >= 168) pale++;
    if (
      left + span + flank - 1 < limit &&
      a.gray[first + (left + span + flank - 1) * step] >= 168
    )
      pale++;
    tracks += Number(high - low > 40);
  }
  if (dark >= count * 0.44 && pale >= runs.length * 1.36)
    return tracks / runs.length;
}

function fit(a: Axis, runs: Run[]): SoundStroke | undefined {
  const n = runs.length;
  if (n < Math.max(10, a.min * 1.6)) return;
  let x = 0,
    y = 0,
    t = 0;
  for (const r of runs) {
    x += r.t;
    y += r.c;
    t += r.span;
  }
  x /= n;
  y /= n;
  t /= n;
  let cov = 0,
    varX = 0;
  for (const r of runs) {
    cov += (r.t - x) * (r.c - y);
    varX += (r.t - x) ** 2;
  }
  const slope = cov / varX,
    width = t / Math.hypot(1, slope);
  if (Math.abs(slope) > 1.25 || n < 1.17 * width) return;
  let error = 0;
  for (const r of runs) error += Math.abs(r.c - y - (r.t - x) * slope);
  if (error > n * Math.max(0.9, t * 0.07)) return;
  const scuffed = surface(a, runs);
  if (scuffed === undefined) return;
  return {
    x: a.vertical ? y : x,
    y: a.vertical ? x : y,
    length: n,
    width,
    slope,
    vertical: a.vertical,
    scuffed,
  };
}

function scan(a: Axis) {
  const native = tryBrushStrokes(a);
  if (native) return native;
  const strokes: SoundStroke[] = [];
  let active: Strip[] = [];
  const size = a.vertical ? a.h : a.w;
  for (let t = 0; t < size + 2; t++) {
    if (t < size)
      readLine(a, t, (r) => {
        const strip = active.find((s) => continuation(s, r));
        if (strip) {
          strip.runs.push(r);
          strip.tip = r;
        } else active.push({ runs: [r], tip: r });
      });
    active = active.filter((s) => {
      if (t - s.tip.t < 2) return true;
      const hit = fit(a, s.runs);
      if (hit) strokes.push(hit);
      return false;
    });
    if (strokes.length > 140) return [];
  }
  return strokes;
}

function sameBand(a: SoundStroke, b: SoundStroke) {
  const unit = (a.width + b.width) / 2;
  const dx = b.x - a.x;
  return (
    Math.abs(dx) < unit * 6.5 &&
    Math.abs(b.y - a.y - (dx * (a.slope + b.slope)) / 2) < unit * 0.65
  );
}
function repeatedBars(lines: SoundStroke[]) {
  const bars = lines
    .filter((s) => Math.abs(s.slope) <= 0.36 && s.length >= 1.22 * s.width)
    .sort((a, b) => b.length - a.length);
  if (bars.length < 2) return;
  const slope = median(bars.map((s) => s.slope));
  const unique: SoundStroke[] = [];
  for (const s of bars) {
    if (Math.abs(s.slope - slope) > 0.18 || unique.some((a) => sameBand(a, s)))
      continue;
    unique.push(s);
  }
  return unique.length >= 2 ? unique : undefined;
}

export function backgroundStrokes(gray: Uint8Array, w: number, h: number) {
  const size = Math.min(w, h);
  const a = { gray, w, h, min: Math.max(4, Math.round(size * 0.014)) };
  const horizontal = scan({ ...a, vertical: false });
  const rows = repeatedBars(horizontal);
  if (!rows || rows.length > 24) return;
  const nib = median(rows.map((s) => s.width));
  const related = (s: SoundStroke) =>
    s.width >= nib * 0.45 && s.width <= nib * 1.96 && s.length < nib * 12;
  const bars = rows.filter(related);
  const diagonal = horizontal.filter(
    (s) => related(s) && Math.abs(s.slope) > 0.42,
  );
  const stems = scan({ ...a, vertical: true }).filter(
    (s) => related(s) && Math.abs(s.slope) <= 0.82,
  );
  if (
    bars.length < 2 ||
    stems.length < 2 ||
    !diagonal.length ||
    nib < Math.max(9, size * 0.021)
  )
    return;
  const direction = median(stems.map((s) => s.slope));
  const local = (s: SoundStroke) =>
    bars.some(
      (b) => Math.hypot(s.x - b.x, s.y - b.y) <= 7 * Math.max(nib, b.width),
    );
  const nearby = diagonal.filter(local);
  const vertical = stems.filter(
    (s) => Math.abs(s.slope - direction) < 0.41 && local(s),
  );
  const all = [...bars, ...nearby, ...vertical];
  // A few rough contours in an otherwise plain word can be hair or
  // foreground hatching. Require scuffing throughout the repeated lettering.
  if (all.filter((s) => s.scuffed >= 0.38).length < Math.max(4, all.length / 2))
    return;
  return { bars, diagonal: nearby, stems: vertical, all, nib, direction };
}
export type SoundStrokes = NonNullable<ReturnType<typeof backgroundStrokes>>;

export function speedStrokes(gray: Uint8Array, w: number, h: number) {
  const axis = { gray, w, h, min: Math.max(4, Math.round(h * 0.016)) };
  const vertical = scan({ ...axis, vertical: true }).filter(
    (a) => a.length > 2.2 * a.width && a.scuffed < 0.55,
  );
  const leaning = vertical.filter(
    (a) => Math.abs(a.slope) > 0.36 && Math.abs(a.slope) < 0.98,
  );
  if (leaning.length < 3) return;
  const dir = Math.sign(median(leaning.map((a) => a.slope)));
  const diagonal = leaning.filter((a) => Math.sign(a.slope) === dir);
  if (diagonal.length < 3) return;
  const nib = median(diagonal.map((a) => a.width));
  if (nib < Math.max(6, h * 0.018) || nib > h * 0.12) return;
  const fits = (a: SoundStroke) => a.width >= 0.48 * nib && a.width < 1.8 * nib;
  const stems = vertical.filter((a) => Math.abs(a.slope) < 0.33 && fits(a));
  const bars = scan({ ...axis, vertical: false }).filter(
    (a) => Math.abs(a.slope) < 0.37 && a.length >= a.width * 1.8 && fits(a),
  );
  if (stems.length >= 4 && bars.length >= 4)
    return { bars, stems, diagonal, nib };
}

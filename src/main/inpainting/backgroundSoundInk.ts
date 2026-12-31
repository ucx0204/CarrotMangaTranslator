import {
  tryBrushSample,
  tryBrushRules,
  tryBrushLayers,
} from "../runtimeSupport/nativeSound";
import type { PixelRect } from "./maskGeometry";
import {
  spread,
  shrink,
  visit,
  type Field,
  type Part,
  soundField,
} from "./backgroundSoundGrid";
import { speedLineSound } from "./backgroundSoundSpeedLines";
import { backgroundStrokes, type SoundStrokes } from "./backgroundSoundStrokes";
import { backgroundCells, clipBackgroundCells } from "./backgroundSoundCells";
import type { BackgroundSound } from "../application/backgroundSoundEvidence";

type Raster = { width: number; height: number; data: Uint8Array };
function usable(src: Raster, frame: PixelRect) {
  const { x, y, w, h } = frame;
  return (
    [x, y, w, h, src.width, src.height].every(Number.isSafeInteger) &&
    x >= 0 &&
    y >= 0 &&
    w >= 70 &&
    h >= 70 &&
    x + w <= src.width &&
    y + h <= src.height &&
    w * h <= 2000000 &&
    src.data.length === src.width * src.height * 4
  );
}
function barriers(
  f: Field,
  frame: PixelRect,
  protectedRects: readonly PixelRect[],
) {
  for (const rect of protectedRects) {
    const x0 = Math.max(0, Math.floor(rect.x - frame.x));
    const y0 = Math.max(0, Math.floor(rect.y - frame.y));
    const x1 = Math.min(f.w, Math.ceil(rect.x + rect.w - frame.x));
    const y1 = Math.min(f.h, Math.ceil(rect.y + rect.h - frame.y));
    if (x1 <= x0 || y1 <= y0) continue;
    for (let y = y0; y < y1; y++)
      f.protected.fill(1, y * f.w + x0, y * f.w + x1);
  }
}
function panelRules(f: Field) {
  if (tryBrushRules(f.w, f.gray, f.protected)) return;
  const rows = new Uint32Array(f.h),
    columns = new Uint32Array(f.w);
  for (let i = 0; i < f.gray.length; i++)
    if (f.gray[i] < 100) {
      rows[Math.floor(i / f.w)]++;
      columns[i % f.w]++;
    }
  for (let i = 0; i < f.gray.length; i++) {
    if (
      rows[Math.floor(i / f.w)] >= 0.77 * f.w ||
      columns[i % f.w] >= 0.77 * f.h
    )
      f.protected[i] = 1;
    if (f.protected[i]) f.gray[i] = 255;
  }
}

function sample(src: Raster, frame: PixelRect, guards: readonly PixelRect[]) {
  const { w, h } = frame,
    gray = new Uint8Array(w * h);
  const status = tryBrushSample(src.width, src.data, frame, gray);
  if (status === 0) return;
  if (status !== 1) {
    let light = 0,
      dark = 0,
      colored = 0;
    for (let i = 0; i < gray.length; i++) {
      const k =
        4 * ((frame.y + Math.floor(i / w)) * src.width + frame.x + (i % w));
      const r = src.data[k],
        g = src.data[k + 1],
        b = src.data[k + 2];
      if (src.data[k + 3] !== 255) return;
      const v = (r + 2 * g + b) >> 2;
      gray[i] = v;
      dark += Number(v < 70);
      light += Number(v >= 183);
      colored += Number(Math.max(r, g, b) - Math.min(r, g, b) > 24);
    }
    if (
      dark < 0.026 * gray.length ||
      light < 0.44 * gray.length ||
      colored > 0.035 * gray.length
    )
      return;
  }
  const f = soundField(w, h, gray);
  barriers(f, frame, guards);
  return f;
}

function nearPart(part: Part, x: number, y: number) {
  const { rect: r } = part;
  const i = Math.round(x) - r.x,
    j = Math.round(y) - r.y;
  return i >= 0 && i < r.w && j >= 0 && j < r.h && part.data[j * r.w + i];
}
// A small tip may be detached from the main stroke by a ribbon or a
// balloon. Require matching ink *and* surrounding tint to distinguish it
// from small dark dialogue on white paper.
function tintedEdge(f: Field, p: Part, n: number) {
  const { x, y, w, h } = p.rect,
    r = Math.ceil(n * 0.33);
  let light = 0,
    tint = 0;
  const right = Math.min(f.w, x + w + r),
    bottom = Math.min(f.h, y + h + r);
  for (let j = Math.max(0, y - r); j < bottom; j++) {
    for (let i = Math.max(0, x - r); i < right; i++) {
      if (i >= x && i < x + w && j >= y && j < y + h) continue;
      const g = f.gray[j * f.w + i];
      light += Number(g >= 170);
      tint += Number(g >= 170 && g <= 244);
    }
  }
  return tint > n && tint > light * 0.25;
}
function supported(f: Field, p: Part, s: SoundStrokes) {
  const { w, h } = p.rect,
    n = s.nib;
  if (Math.max(w, h) > n * 15 || p.area > n * n * 44) return false;
  let fibers = 0,
    black = 0;
  visit(p, f.w, (i) => {
    fibers += Number(f.gray[i] > 41 && f.gray[i] <= 132);
    black += Number(f.gray[i] < 55);
  });
  if (black < p.area * 0.57) return false;
  if (s.all.some((a) => nearPart(p, a.x, a.y))) return true;
  if (fibers < p.area * 0.04 || black < p.area * 0.63 || p.area > n * n * 1.38)
    return false;
  const cx = p.rect.x + w / 2,
    cy = p.rect.y + h / 2;
  return (
    s.all.some((a) => Math.hypot(a.x - cx, a.y - cy) < 3.25 * n) &&
    tintedEdge(f, p, n)
  );
}

// First bridge the narrow scratches inside a stroke. Removing thin lines
// then detaches a broad brushstroke from an adjoining balloon or panel edge.
function marks(f: Field, s: SoundStrokes, border: Uint8Array) {
  const r = Math.max(2, Math.round(s.nib * 0.2)),
    gap = Math.max(1, Math.round(s.nib * 0.07));
  const dark = f.gray.map((v) => Number(v <= 119));
  const solid = shrink(f, spread(f, dark, gap), r + gap);
  const pieces = f.grid.components(
    spread(f, solid, r),
    Math.max(10, Math.floor(s.nib * s.nib * 0.13)),
  );
  const core = new Uint8Array(dark.length);
  for (const part of pieces) {
    if (supported(f, part, s))
      visit(part, f.w, (i) => {
        core[i] = 1;
      });
  }
  // Grow through connected dark edges only. A panel rule a few pixels away
  // from the lettering should survive even when it nearly touches the brush.
  const distance = f.grid.distance(core),
    fill = new Uint8Array(core.length);
  const edges = f.gray.map((v, i) =>
    Number(!border[i] && distance[i] <= r + 2 && v < 143),
  );
  for (const p of f.grid.components(edges, 2)) {
    let support = 0;
    visit(p, f.w, (i) => {
      support += core[i] && solid[i];
    });
    if (support)
      visit(p, f.w, (i) => {
        fill[i] = 1;
      });
  }
  return spread(f, fill, 1.5).map((v, i) =>
    Number(!f.protected[i] && !border[i] && !!v),
  );
}

// Keep the usual outline guard for detection. Only its outer band (2) may
// contain a removable remnant of a stroke touching a thin balloon contour.
function outlineGuard(f: Field, front: Uint8Array, r: number, guard: number) {
  const d = f.grid.distance(front);
  const border = new Uint8Array(d.length);
  for (let i = 0; i < d.length; i++) {
    if (d[i] <= r + guard) border[i] = d[i] > r + 0.71 * guard ? 2 : 1;
  }
  return border;
}

type Outline = {
  f: Field;
  foreground: Uint8Array;
  border: Uint8Array;
  ink: Uint8Array;
  dist: Float32Array;
  guard: number;
  pad: number;
};

function contourRun({ f, ink, pad }: Outline, i: number, step: number) {
  let j = 1;
  while (j <= pad && f.gray[i + j * step] >= 169) j++;
  if (j > pad) return;
  let darkest = 255,
    mass = 0;
  while (j <= pad + 2 && f.gray[i + j * step] < 169 && !ink[i + j * step]) {
    const tone = f.gray[i + j * step];
    darkest = Math.min(darkest, tone);
    mass += 1 - tone / 230;
    j++;
  }
  if (darkest > 114 || j > pad + 2) return;
  return { end: i + (j - 1) * step, next: i + j * step, mass };
}

function exposedContour(
  { f, border, dist }: Outline,
  end: number,
  next: number,
  step: number,
) {
  // A short foreground word can also sit on the balloon's rim. Only learn
  // line weight where the outside opens onto actual shaded background.
  const outside = f.gray[next + step];
  return (
    border[end] &&
    dist[end] > 2 &&
    !f.protected[next] &&
    f.gray[next] >= 181 &&
    outside >= 181 &&
    outside < 248
  );
}

function attachedFringe(p: Part, outline: Outline) {
  const { f, foreground, border, ink, guard, pad } = outline;
  const candidates: number[] = [];
  const steps = [1, -1, f.w, -f.w];
  let seen = 0,
    thin = 0;
  visit(p, f.w, (i) => {
    const x = i % f.w,
      y = Math.floor(i / f.w);
    if (Math.min(x, y, f.w - x - 1, f.h - y - 1) < pad + 3) return;
    for (const step of steps) {
      if (foreground[i + step]) continue;
      const run = contourRun(outline, i, step);
      if (!run) continue;
      const { end, next, mass } = run;
      if (ink[next]) {
        if (!f.protected[end] && border[end] === 2 && f.gray[end] < 143)
          candidates.push(end);
      } else if (exposedContour(outline, end, next, step)) {
        seen++;
        thin += Number(mass < guard * 0.58);
      }
    }
  });
  return seen > (p.rect.w + p.rect.h) * 0.4 && thin > seen * 0.85
    ? candidates
    : [];
}

function paper(f: Field, s: SoundStrokes) {
  const r = Math.max(2, Math.round(s.nib * 0.16));
  const outer = shrink(
    f,
    f.gray.map((v, i) => Number(v >= 169 && !f.protected[i])),
    r,
  );
  const white = f.grid.components(outer, Math.ceil(0.5 * s.nib * s.nib));
  const foreground = new Uint8Array(f.gray.length),
    sky: Part[] = [],
    compact: Part[] = [];
  for (const p of white) {
    let tint = 0;
    visit(p, f.w, (i) => {
      tint += Number(f.gray[i] < 248);
    });
    if (tint < p.area * 0.13) {
      visit(p, f.w, (i) => {
        foreground[i] = 1;
      });
      const { w, h } = p.rect;
      if (p.area >= 0.68 * w * h && Math.min(w, h) >= 4 * s.nib)
        compact.push(p);
    } else sky.push(p);
  }
  const guard = Math.max(3, s.nib * 0.21);
  const border = outlineGuard(f, foreground, r, guard);
  const ink = marks(f, s, border);
  const open = new Uint8Array(ink.length),
    dist = f.grid.distance(ink);
  for (const p of sky) {
    let contacts = 0;
    visit(p, f.w, (i) => {
      contacts += Number(dist[i] < r + 1.6);
    });
    if (contacts > Math.sqrt(p.area) * 0.42)
      visit(p, f.w, (i) => {
        open[i] = 1;
      });
  }
  const visible = spread(f, open, r).map((a, i) =>
    Number(
      !border[i] && (!!ink[i] || (!!a && !f.protected[i] && f.gray[i] >= 150)),
    ),
  );
  const outline = {
    f,
    foreground,
    border,
    ink,
    dist,
    guard,
    pad: Math.ceil(r + guard),
  };
  const fringe = compact.flatMap((p) => attachedFringe(p, outline));
  return { ink, open: visible, dist, fringe };
}

function convincing(
  ink: Uint8Array,
  open: Uint8Array,
  d: Float32Array,
  gray: Uint8Array,
) {
  let marks = 0,
    sky = 0,
    shaded = 0,
    edges = 0,
    touching = 0;
  for (let i = 0; i < ink.length; i++) {
    marks += ink[i];
    sky += open[i] - ink[i];
    shaded += Number(!ink[i] && open[i] && gray[i] < 242);
    if (!ink[i] && d[i] < 1.5) {
      edges++;
      touching += open[i];
    }
  }
  return (
    marks > ink.length * 0.05 &&
    marks < ink.length * 0.34 &&
    sky > 0.73 * marks &&
    shaded > 0.35 * sky &&
    touching > edges * 0.43
  );
}

/** Identify repeated background lettering within one approved source rectangle. */
export function backgroundSoundInk(
  source: Raster,
  frame: PixelRect,
  protectedRects: readonly PixelRect[] = [],
): BackgroundSound | undefined {
  if (!usable(source, frame)) return;
  const f = sample(source, frame, protectedRects);
  if (!f) return;
  // Long ruled columns are part of the scene when lettering overlays speed lines.
  const speed = speedLineSound(f);
  if (speed) return speed;
  panelRules(f);
  const s = backgroundStrokes(f.gray, f.w, f.h);
  if (!s) return;
  const cells = backgroundCells(s, f);
  if (!cells) return;
  const native = tryBrushLayers(f, s, cells);
  if (native !== undefined) return native ?? undefined;
  const { ink, open, dist, fringe } = paper(f, s);
  if (!convincing(ink, open, dist, f.gray)) return;
  const glyphs = clipBackgroundCells(cells, open, f);
  if (glyphs.length < 2) return;
  // Do not feed recovered pixels back into acceptance, placement or the
  // contour scan. Each accepted contact removes at most one outside pixel.
  for (const i of fringe) ink[i] = open[i] = 1;
  return { ink, open, glyphs };
}

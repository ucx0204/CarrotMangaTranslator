import type { ComicPageDetection } from "../bubbleLayout/contracts";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { PixelRect } from "./maskGeometry";
import { measureColumnHalo } from "./ideogramBrushEdges";
import { nativeInkSampler } from "./ideogramSoundTip";
import { smoothPrintTone } from "./qwenPrintTone";
import { MAX_EDGE_TONE_PIXELS } from "./inpaintEdgeTone";
import {
  createPoissonDomain,
  solvePoissonChannel,
  PoissonConvergenceError,
} from "./retouchPoisson";

type Page = {
  source: Buffer;
  result: Buffer;
  width: number;
  context: { pageMask: Uint8Array };
};
type Selection = {
  column?: (x: number, y: number) => boolean;
  owner: Mask;
  core: Mask;
  hard: Mask;
  mark: ComicPageDetection;
  reviewed?: boolean;
};
type Field = {
  reviewed?: boolean;
  extension?: Uint8Array;
  frame: PixelRect;
  source: Buffer;
  result: Buffer;
  owned: Uint8Array;
  active: Uint8Array;
  page: (i: number) => number;
};
type Edge = NonNullable<ReturnType<typeof measureColumnHalo>>;

// A short vertical interval can carry the same glow as both adjacent
// characters. Protect the entire interval if even one pixel lacks permission.
function bridge(owned: Uint8Array, allowed: Uint8Array, w: number) {
  const active = owned.slice();
  for (let i = w; i < owned.length; i++) {
    if (owned[i] || !owned[i - w] || !allowed[i]) continue;
    const stop = i + 16 * w;
    let j = i + w;
    while (!owned[j] && allowed[j] && j <= stop) j += w;
    if (!owned[j] || j > stop) continue;
    for (let k = i; k < j; k += w) active[k] = 1;
  }
  return active;
}

function samplePadding(reviewed: boolean | undefined, paired: boolean) {
  return reviewed ? 13 : paired ? 16 : 6;
}
function sampledPage(
  image: Page,
  { owner, hard, reviewed, column }: Selection,
) {
  const {
    width,
    context: { pageMask },
  } = image;
  const height = pageMask.length / width;
  const r = owner.bounds;
  const pad = samplePadding(reviewed, !!column);
  const frame = {
    x: r.x - pad,
    y: r.y - pad,
    w: r.w + 2 * pad,
    h: r.h + 2 * pad,
  };
  const { x, y, w, h } = frame;
  if (
    r.w < 36 ||
    r.h < 3 * r.w ||
    w * h > MAX_EDGE_TONE_PIXELS ||
    x < 0 ||
    y < 0 ||
    x + w > width ||
    y + h > height
  )
    return;

  const source = Buffer.alloc(w * h * 4),
    result = Buffer.alloc(w * h * 4);
  const page = (i: number) => (y + Math.floor(i / w)) * width + x + (i % w);
  const owned = new Uint8Array(w * h),
    allowed = new Uint8Array(w * h);
  const inside = nativeInkSampler(owner),
    permitted = nativeInkSampler(hard);
  for (let i = 0; i < owned.length; i++) {
    const px = x + (i % w),
      py = y + Math.floor(i / w),
      p = 4 * page(i);
    source.writeUInt32LE(image.source.readUInt32LE(p), 4 * i);
    result.writeUInt32LE(image.result.readUInt32LE(p), 4 * i);
    owned[i] = inside(px, py);
    allowed[i] = permitted(px, py);
  }
  if (!isolated({ source, result, owned, page }, allowed, pageMask)) return;
  const extension =
    column &&
    allowed.map((v, i) =>
      Number(v && column(x + (i % w), y + Math.floor(i / w))),
    );
  return {
    extension,
    frame,
    owned,
    reviewed,
    active: reviewed ? allowed : bridge(owned, allowed, w),
    source,
    result,
    page,
  };
}

function isolated(
  { source, result, owned, page }: Omit<Field, "active" | "frame">,
  allowed: Uint8Array,
  mask: Uint8Array,
) {
  for (let i = 0; i < owned.length; i++) {
    const p = i * 4;
    if (source[p + 3] !== 255 || result[p + 3] !== 255) return false;
    if (owned[i] && !allowed[i]) return false;
    if (Boolean(mask[page(i)]) !== Boolean(owned[i])) return false;
    if (!owned[i] && source.readUInt32LE(p) !== result.readUInt32LE(p))
      return false;
  }
  return true;
}

// Warm gold strokes in a saturated magenta glow. Require the contrast
// reversal at the rim too, so a naturally pink background stays untouched.
export function gold(src: Buffer, p: number) {
  const b = src[p],
    g = src[p + 1],
    r = src[p + 2];
  return r >= 190 && g >= 160 && r - b > 100 && g - b > 70;
}

function erasedGold({ source, result, owned }: Field, face: Uint8Array) {
  let letters = 0,
    yellow = 0;
  for (let i = 0; i < owned.length; i++) {
    if (!face[i]) continue;
    const p = 4 * i;
    if (!owned[i] || source.readUInt32LE(p) === result.readUInt32LE(p))
      return false;
    letters++;
    if (gold(source, p) && !gold(result, p)) yellow++;
  }
  return enoughInk(letters, yellow);
}
export function magenta(src: Buffer, p: number) {
  const g = src[p + 1],
    r = src[p + 2];
  return r >= 140 && r - g >= 36 && src[p] - g > 8;
}
function glowEvidence(f: Field, edge: Edge) {
  const { owned, source, result } = f;
  const { face, radius, inner } = edge;
  if (!erasedGold(f, face)) return;
  let pink = 0,
    shift = 0;
  const rim: number[] = [];
  for (let i = 0; i < owned.length; i++) {
    const p = i * 4;
    if (!owned[i] || inner[i] > 1 || radius[i] < 3) continue;
    if (gold(source, p)) return;
    rim.push(i);
    if (magenta(source, p)) pink++;
    if (result[p + 1] - source[p + 1] > 24) shift++;
  }
  if (enoughGlow(rim.length, pink) && shift >= 0.5 * rim.length) return rim;
}

// Match only the low-frequency colour discrepancy. A pale replacement such
// as a white shirt must reach its predicted colour sooner than a dark scene.
function weights(f: Field, { distance }: Edge) {
  const depth = distance(f.active.map((v) => Number(!v)));
  const { frame, result, active, owned } = f;
  let tone = Float32Array.from(active, (_, i) =>
    Math.min(result[4 * i], result[4 * i + 1], result[4 * i + 2]),
  );
  for (let j = 0; j < 3; j++) tone = smoothPrintTone(tone, frame);
  return tone.map((v, i) => {
    const pale = Math.min(1, Math.max(0, (v - 48) / 88));
    const span = f.reviewed ? 10 - 4 * pale : 14 - 6 * pale;
    const fraction = Math.min(1, (depth[i] - 1) / span);
    return owned[i] - fraction;
  });
}

function harmonize(f: Field, edge: Edge, rim: number[], check: () => void) {
  const { frame, source, result, active } = f;
  const known = new Uint8Array(active.length);
  for (const i of rim) known[i] = 1;
  const fill: number[] = [];
  for (let i = 0; i < active.length; i++)
    if (active[i] && !known[i]) fill.push(i);
  const domain = createPoissonDomain(Int32Array.from(fill), frame.w);
  const norm = smoothPrintTone(Float32Array.from(active), frame);
  const weight = weights(f, edge);
  const output = Buffer.from(result);
  for (let c = 0; c < 3; c++) {
    check();
    const field = new Float32Array(active.length);
    for (const i of rim) {
      const p = 4 * i + c;
      field[i] = Math.max(-128, Math.min(128, source[p] - result[p]));
    }
    const shifts = solvePoissonChannel(domain, (i) => field[i] / 255, check);
    for (let j = 0; j < fill.length; j++) field[fill[j]] = 255 * shifts[j];
    const low = smoothPrintTone(field, frame);
    for (let i = 0; i < active.length; i++) {
      if (!active[i]) continue;
      const p = i * 4 + c;
      output[p] = Math.min(
        255,
        Math.max(0, result[p] + Math.round((weight[i] * low[i]) / norm[i])),
      );
    }
  }
  return output;
}

// Bound the edit gradient on each side independently. Propagate both
// envelopes of the requested shift and the legal range to avoid a clipped
// channel flattening an existing contour. The unedited paper is pinned to 0.
function boundedShift(f: Field, raw: Buffer) {
  const {
    owned,
    result,
    frame: { w },
  } = f;
  const n = owned.length,
    output = Buffer.from(result);
  const lo = new Int16Array(n),
    hi = lo.slice(),
    min = lo.slice(),
    max = lo.slice();
  function visit(i: number, j: number) {
    lo[i] = Math.max(lo[i], lo[j] - 10);
    hi[i] = Math.min(hi[i], hi[j] + 10);
    min[i] = Math.max(min[i], min[j] - 10);
    max[i] = Math.min(max[i], max[j] + 10);
  }
  function channel(inside: number, c: number) {
    for (let i = 0; i < n; i++) {
      if (inside !== owned[i]) {
        lo[i] = min[i] = -512;
        hi[i] = max[i] = 512;
        continue;
      }
      const p = 4 * i + c,
        v = result[p];
      min[i] = -v;
      max[i] = 255 - v;
      if (!inside && raw.readUInt32LE(4 * i) === result.readUInt32LE(4 * i))
        min[i] = max[i] = 0;
      lo[i] = hi[i] = raw[p] - v;
    }
    for (let i = 0; i < n; i++) {
      if (i % w) visit(i, i - 1);
      if (i >= w) visit(i, i - w);
    }
    for (let i = n - 1; i >= 0; i--) {
      if (i % w !== w - 1) visit(i, i + 1);
      if (i < n - w) visit(i, i + w);
      if (inside === owned[i]) {
        const v = Math.max(
          min[i],
          Math.min(max[i], Math.round(0.5 * (lo[i] + hi[i]))),
        );
        output[4 * i + c] += v;
      }
    }
  }
  for (let c = 0; c < 3; c++) {
    channel(0, c);
    channel(1, c);
  }
  return output;
}

function jump(f: Field, pixels: Buffer, rim: number[]) {
  let total = 0;
  const w = f.frame.w;
  for (const i of rim)
    for (const j of [i - w, i - 1, i + 1, i + w]) {
      if (f.owned[j]) continue;
      const p = 4 * i,
        q = 4 * j;
      total += Math.max(
        Math.abs(pixels[p] - pixels[q]),
        Math.abs(pixels[p + 1] - pixels[q + 1]),
        Math.abs(pixels[p + 2] - pixels[q + 2]),
      );
    }
  return total;
}

function paste(image: Page, f: Field, output: Buffer) {
  for (let i = 0; i < f.active.length; i++) {
    if (!f.active[i]) continue;
    const next = output.readUInt32LE(i * 4);
    if (next === f.result.readUInt32LE(i * 4)) continue;
    const j = f.page(i);
    image.result.writeUInt32LE(next, j * 4);
    image.context.pageMask[j] = Number(next !== f.source.readUInt32LE(i * 4));
  }
}

export function warm(s: Buffer, p: number) {
  const r = s[p + 2],
    g = s[p + 1];
  return r >= 200 && g > 103 && g - s[p] >= 10 && r - g > 53;
}
// Preserve warm marks outside the identified glyph and a twelve-pixel
// buffer around them, even when a larger manual selection includes the mark.
function addGlowMargin(f: Field, e: Edge) {
  if (!f.extension) return;
  const marks = f.owned.map((v, i) => Number(!v && warm(f.source, 4 * i)));
  const fence = e.distance(marks);
  const reach = e.distance(f.owned);
  for (let i = 0; i < f.active.length; i++)
    if (f.extension[i] && reach[i] <= 13 && fence[i] > 12) f.active[i] = 1;
}
export function matchColumnGlow(
  image: Page,
  selection: Selection,
  signal?: AbortSignal,
) {
  const f =
    sampledPage(image, selection) ??
    (selection.column &&
      sampledPage(image, { ...selection, column: undefined }));
  if (!f) return;
  const { width } = image;
  const size = { width, height: image.context.pageMask.length / width };
  const edge = measureColumnHalo(
    selection.mark,
    selection.core,
    f.frame,
    size,
    f.owned,
  );
  if (!edge) return;
  const rim = glowEvidence(f, edge);
  if (!rim) return;
  addGlowMargin(f, edge);
  if (f.reviewed) {
    const reach = edge.distance(f.owned);
    f.active = f.active.map((v, i) => Number(v && reach[i] <= 10));
  }
  const check = () => signal?.throwIfAborted();
  check();
  try {
    const output = boundedShift(f, harmonize(f, edge, rim, check));
    check();
    if (
      jump(f, output, rim) < 0.6 * jump(f, f.result, rim) &&
      erasedGold({ ...f, result: output }, edge.face)
    )
      paste(image, f, output);
  } catch (error) {
    check();
    if (!(error instanceof PoissonConvergenceError)) throw error;
  }
}

// A reviewed, hand-drawn title and an OCR entry may point to the exact
// same ink. Establish the visible gold and magenta print before selection.
export function registeredTitleInk(
  source: Buffer,
  width: number,
  frame: PixelRect,
  owned: Uint8Array,
  edge: Edge,
) {
  let ink = 0,
    yellow = 0,
    rim = 0,
    pink = 0;
  for (let i = 0; i < owned.length; i++) {
    const p =
      4 *
      ((frame.y + Math.floor(i / frame.w)) * width + frame.x + (i % frame.w));
    if (source[p + 3] !== 255) return false;
    if (edge.face[i]) {
      if (!owned[i]) return false;
      ink++;
      if (gold(source, p)) yellow++;
    }
    if (!owned[i] || edge.inner[i] > 1 || edge.radius[i] < 3) continue;
    if (gold(source, p)) return false;
    rim++;
    if (magenta(source, p)) pink++;
  }
  return enoughInk(ink, yellow) && enoughGlow(rim, pink);
}
function enoughInk(ink: number, yellow: number) {
  return ink >= 512 && yellow > 0.45 * ink;
}
function enoughGlow(rim: number, pink: number) {
  return rim >= 128 && pink >= 0.7 * rim;
}

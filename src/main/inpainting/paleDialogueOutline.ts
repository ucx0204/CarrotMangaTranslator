import type { Reading, PaperSelection } from "./qwenAutomaticDialogue";
import type { TranslationBlock } from "../../shared/textTypes";
import { readWindowMaskPixel } from "./koharuTypographyMask";
import { registerDialoguePaperInk } from "./qwenDialoguePaperRetry";
import { freshBalloon } from "./sharedBalloonPaper";

type Region = NonNullable<ReturnType<typeof registerDialoguePaperInk>>;
type Mask = NonNullable<ReturnType<typeof freshBalloon>>;
type Scene = Reading & { region: Region; shape: Mask; owner: Mask };

function neutral(pixel: Uint8Array, i: number) {
  const g = pixel[i + 1];
  return Math.abs(pixel[i] - g) <= 2 && Math.abs(pixel[i + 2] - g) <= 2
    ? g
    : -1;
}
function original(raw: Reading, i: number) {
  const {
    bitmap,
    width,
    sample: { bounds: b },
  } = raw;
  const p = 4 * ((b.y + Math.floor(i / b.w)) * width + b.x + (i % b.w));
  return bitmap[p + 3] === 255 ? neutral(bitmap, p) : -1;
}
function plausible(raw: Reading) {
  const {
    word: r,
    sample: { bounds: b, pixels },
  } = raw;
  const n = r.w * r.h;
  if (n > 90000 || n < 1300 || Math.min(r.w, r.h) < 16) return false;
  const center = (r.y - b.y + (r.h >> 1)) * b.w + r.x - b.x + (r.w >> 1);
  return pixels[3 * center + 1] < 248;
}
function invalid(g: number, tone: number) {
  return g < 0 || tone < 215 || tone > 246;
}
// A verified knockout has dark registered bodies and a separately measured
// near-white edge across the reading, on neutral paper of lower brightness.
function admitted(raw: Reading) {
  const {
    word: r,
    sample: { bounds: b, data, ink, pixels },
  } = raw;
  let dark = 0,
    luminous = 0;
  const quadrants = new Uint32Array(4);
  for (let y = 0; y < r.h; y++) {
    let i = (r.y - b.y + y) * b.w + r.x - b.x;
    for (let x = 0; x < r.w; x++, i++) {
      if (!data[i]) continue;
      const g = original(raw, i),
        tone = neutral(pixels, i * 3);
      if (invalid(g, tone)) return false;
      if (g < 140 && ink[i]) dark++;
      if (g >= 245 && g - tone >= 10) {
        quadrants[Number(x * 2 >= r.w) + 2 * Number(y * 2 >= r.h)]++;
        luminous++;
      }
    }
  }
  return (
    dark >= 80 &&
    luminous >= 0.3 * dark &&
    quadrants.filter((k) => k >= 18).length >= 3
  );
}
function median(counts: Uint32Array) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total < 36) return;
  let n = 0;
  for (let i = 0; i < counts.length; i++) {
    n += counts[i];
    if (2 * n <= total) continue;
    if (i < 215 || i > 242) return;
    const stable =
      counts[i - 2] + counts[i - 1] + counts[i] + counts[i + 1] + counts[i + 2];
    if (stable >= 0.8 * total) return i;
    return;
  }
}
// Reject screens, gradients and white art. The exposed paper outside the
// original erase mask must be consistent in all four surrounding quadrants.
function matte(s: Scene) {
  const {
    word: r,
    sample: { residual: d, bounds: b },
  } = s;
  const buckets = Array.from({ length: 4 }, () => new Uint32Array(256));
  for (let i = 0; i < d.length; i++) {
    if (d[i] < 5 || d[i] === 8) continue;
    const x = b.x + (i % b.w),
      y = b.y + Math.floor(i / b.w);
    if (
      !readWindowMaskPixel(s.shape, x, y) ||
      !readWindowMaskPixel(s.owner, x, y)
    )
      continue;
    const g = original(s, i);
    if (g < 0) return;
    buckets[Number(x >= r.x + r.w * 0.5) + 2 * Number(y >= r.y + r.h * 0.5)][
      g
    ]++;
  }
  const levels = buckets.map((v) => median(v) ?? -1);
  const lo = Math.min(...levels),
    hi = Math.max(...levels);
  if (lo > 0 && hi - lo <= 2) return Math.round((hi + lo) * 0.5);
}
// Do not shorten a pale line passing through the halo. The near edge
// must continue into the authorised ink, never further into exposed art.
function connected(s: Scene, i: number, level: number) {
  const {
    sample: { data, bounds: b, residual: d },
  } = s;
  let inner = 0,
    soft = 0;
  for (let y = -3; y <= 3; y++)
    for (let x = -3; x <= 3; x++) {
      if (x * x + y * y > 10) continue;
      const j = i + y * b.w + x,
        g = original(s, j);
      if (!data[j] && g < level - 6 && (g < level - 16 || ++soft > 3))
        return false;
      if (d[j] > 3 && g > level + 7) return false;
      if (data[j] && g >= level + 9) inner++;
    }
  return inner >= 3;
}
function tips(s: Scene, level: number) {
  const {
    word: r,
    sample: { bounds: b, data, residual: d },
  } = s;
  const limits = Math.max(20, 0.04 * r.w * r.h),
    extra: number[] = [];
  for (let y = r.y - 3; y < r.y + r.h + 3; y++) {
    let i = (y - b.y) * b.w + r.x - b.x - 3;
    for (let x = r.x - 3; x < r.x + r.w + 3; x++, i++) {
      if (data[i] || d[i] > 3 || original(s, i) < level + 4) continue;
      if (!readWindowMaskPixel(s.shape, x, y) || !s.region.near(x, y)) continue;
      if (connected(s, i, level) && s.region.owns(x - 4, y - 4)) extra.push(i);
      if (extra.length > limits) return;
    }
  }
  if (extra.length > 4) return extra;
}
export function paleDialogueOutline(
  o: PaperSelection,
  b: TranslationBlock,
  raw: Reading,
  distances: (s: Reading["sample"]) => void,
) {
  if (!plausible(raw) || !admitted(raw)) return;
  const shape = freshBalloon(o, b, raw.word),
    owner = o.sourceEraseConstraintsByBlock?.[b.id];
  if (!shape || !owner) return;
  const region = registerDialoguePaperInk(o, b, raw);
  if (!region) return;
  const { sample } = raw,
    s = { ...raw, shape, owner, region };
  distances(sample);
  const level = matte(s);
  if (!level) return;
  const extra = tips(s, level);
  if (!extra) return;
  for (const i of extra) {
    sample.data[i] = 1;
    sample.pixels.fill(level, 3 * i, 3 * i + 3);
  }
}

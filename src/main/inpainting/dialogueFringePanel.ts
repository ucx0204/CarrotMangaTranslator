import type { ContourField } from "./dialogueContourTrace";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { pointInRect, type PixelRect as Rect } from "./maskGeometry";
import { readWindowMaskPixel as read } from "./koharuTypographyMask";
import { admitted } from "./dialogueContourBanks";

type Rule = {
  f: ContourField;
  print: Mask;
  word: Rect;
  peers: Rect[];
  vertical: boolean;
};
type Point = { x: number; y: number };

function position(r: Rule, u: number, v: number) {
  return r.vertical ? { x: v, y: u } : { x: u, y: v };
}

function index(r: Rule, u: number, v: number) {
  return r.vertical ? u * r.f.page.width + v : v * r.f.page.width + u;
}

// The panel detector gives a location, not permission to draw a line.
// Require a long unchanged original rail on one side and a matching rail
// recovered over the selected native text pixels on the opposite side.
function anchor(r: Rule, u: number, v: number, step: number) {
  const { f } = r;
  let recovered = 0,
    printed = 0,
    original = 0;
  for (let d = 0; d < 14; d++) {
    const p = position(r, u + d * step, v),
      i = p.y * f.page.width + p.x;
    if (!admitted(f, r.peers, p.x, p.y, i) || f.result[i * 4 + 1] > 65) break;
    if (f.changed[i]) {
      recovered++;
      if (read(r.print, p.x, p.y) && f.original[i * 4 + 1] < 130) printed++;
    } else if (f.original[i * 4 + 1] < 65) original++;
  }
  return evidence(original, recovered, printed);
}

function evidence(original: number, recovered: number, printed: number) {
  if (original >= 12 && !recovered) return "original";
  if (recovered >= 8 && printed >= 3 && !original) return "edited";
}

function profile(r: Rule, u: number, v: number, step: number) {
  const values = [];
  for (let d = -3; d <= 3; d++) {
    let tone = 0;
    for (let t = 1; t <= 5; t++)
      tone += r.f.result[index(r, u + step * t, v + d) * 4 + 1];
    values.push(tone / 5);
  }
  if (values[3] < 45 && values[0] > 218 && values[6] > 218) return values;
}

function ruleGap(r: Rule, u: number, v: number) {
  const shade = (x: number) => r.f.result[4 * index(r, x, v) + 1];
  if (shade(u) > 45 || shade(u + 1) < 135) return;
  let right = u + 2;
  while (right <= u + 7 && shade(right) > 60) right++;
  if (right > u + 7) return;
  const a = anchor(r, u, v, -1),
    b = anchor(r, right, v, 1);
  if (!a || !b || a === b) return;
  const low = profile(r, u, v, -1),
    high = profile(r, right, v, 1);
  if (!low || !high || low.some((g, i) => Math.abs(g - high[i]) > 52)) return;
  return { u, right, v, low, high };
}
type Gap = NonNullable<ReturnType<typeof ruleGap>>;

function checkGap(r: Rule, gap: Gap) {
  const { f, word, peers } = r,
    { u, right, v } = gap;
  for (let x = u; x <= right; x++) {
    for (let y = v - 2; y <= v + 2; y++) {
      const p = position(r, x, y),
        i = index(r, x, y);
      if (!pointInRect(p, word) || !admitted(f, peers, p.x, p.y, i))
        return false;
    }
  }
  return true;
}

function bridge(r: Rule, gap: Gap) {
  if (!checkGap(r, gap)) return;
  const { f } = r,
    { u, right, v, low, high } = gap;
  for (let x = u; x <= right; x++) {
    const t = (x - u) / (right - u);
    for (let k = 1; k <= 5; k++) {
      const i = index(r, x, v + k - 3);
      const level = Math.round(low[k] * (1 - t) + high[k] * t);
      if (level > 193 || f.result[4 * i + 1] < level + 20) continue;
      f.result.fill(level, 4 * i, 4 * i + 3);
      f.changed[i] = 1;
    }
  }
}

function ruleWindow(r: Rule, fragment: Rect, rail: number) {
  const {
    f: { page },
    vertical,
  } = r;
  const u = vertical ? fragment.y : fragment.x,
    v = vertical ? fragment.x : fragment.y;
  const span = vertical ? fragment.h : fragment.w;
  if (rail < v - 5 || rail > v + (vertical ? fragment.w : fragment.h) + 5)
    return;
  const across = vertical ? page.width : page.height;
  const end = Math.min(
    (vertical ? page.height : page.width) - 22,
    u + span + 5,
  );
  return { u, end, across };
}

function inspectRule(r: Rule, fragment: Rect, rail: number) {
  const limits = ruleWindow(r, fragment, rail);
  if (!limits) return;
  const { u, end, across } = limits;
  let best;
  for (let y = Math.round(rail) - 3; y <= Math.round(rail) + 3; y++) {
    if (y < 5 || y >= across - 5) continue;
    for (let x = Math.max(14, u - 5); x < end; x++) {
      const gap = ruleGap(r, x, y);
      if (!gap) continue;
      if (best && Math.abs(best.u - gap.u) > 2) return;
      if (!best || gap.low[3] + gap.high[3] < best.low[3] + best.high[3])
        best = gap;
    }
  }
  if (best) bridge(r, best);
}

export function restoreFringePanel(
  f: ContourField,
  fragment: Rect,
  word: Rect,
  print: Mask,
  peers: Rect[],
) {
  for (const d of f.segmentation.detections) {
    if (d.label !== "panel" || d.score < 0.88) continue;
    const [x, y, right, bottom] = d.box;
    if (right - x < 55 || bottom - y < 55) continue;
    const center: Point = {
      x: fragment.x + fragment.w / 2,
      y: fragment.y + fragment.h / 2,
    };
    const lane = { f, print, word, peers };
    if (center.x > x && center.x < right) {
      for (const rail of [y, bottom])
        inspectRule({ ...lane, vertical: false }, fragment, rail);
    }
    if (center.y > y && center.y < bottom) {
      for (const rail of [x, right])
        inspectRule({ ...lane, vertical: true }, fragment, rail);
    }
  }
}

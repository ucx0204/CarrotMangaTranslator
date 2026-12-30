import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import type { PixelRect } from "./maskGeometry";
import { contourEnds, type Endpoint } from "./dialogueContourTrace";
import { median } from "./qwenSoundRim";

type Rule = { row: number; step: number };
type Field = {
  size: { width: number; height: number };
  em: number;
  bounds: PixelRect;
  local: PixelRect;
  data: Uint8Array;
  gray: Uint8Array;
  panel?: Rule;
};

// A line may enter the top or bottom of a frame. The detector can locate
// this bank, but the ink on the page must establish the junction itself.
export function adjoiningPanel(
  s: KoharuTypographySegmentation | undefined,
  word: PixelRect,
) {
  const hits: Rule[] = [];
  for (const d of s?.detections ?? []) {
    if (d.label !== "panel" || d.score < 0.88) continue;
    const [x, y, right, bottom] = d.box;
    if (x > word.x - 16 || right < word.x + word.w + 16) continue;
    const reach = Math.min(0.25 * word.h, 0.65 * word.w);
    if (Math.abs(y - word.y - word.h) < reach)
      hits.push({ row: Math.round(y), step: 1 });
    if (Math.abs(bottom - word.y) < reach)
      hits.push({ row: Math.round(bottom), step: -1 });
  }
  if (hits.length === 1) return hits[0];
}
function exposedRule(t: Field, row: number, side: number) {
  const {
    local: a,
    size: { width: w, height: h },
  } = t;
  const start = a.x + (side > 0 ? a.w - 1 : 0);
  if (row < 0 || row >= h || Math.min(a.x, w - a.x - a.w) < 16) return;
  let left = 16;
  while (left >= -Math.floor(a.w * 0.42)) {
    const i = row * w + start + side * left;
    if (t.gray[i] > 98 || t.data[i]) break;
    left--;
  }
  if (left >= 5 || left < -Math.floor(a.w * 0.42)) return;
  return start + side * (left + 1);
}
function junction(t: Field, panel: Rule, side: number) {
  const rules: { x: number; y: number }[] = [];
  const row = panel.row - t.bounds.y;
  for (let k = -4; k <= 4; k++) {
    const y = row + panel.step * k,
      x = exposedRule(t, y, side);
    if (x !== undefined) rules.push({ x, y });
  }
  const first = rules[0],
    last = rules.at(-1);
  if (
    !last ||
    rules.length < 2 ||
    rules.length > 6 ||
    Math.abs(first.y - last.y) + 1 !== rules.length ||
    rules.some((p) => Math.abs(p.x - first.x) > 2)
  )
    return;
  return {
    x: first.x,
    y: first.y,
    next: last.y + panel.step,
    side,
    step: panel.step,
  };
}
type Joint = NonNullable<ReturnType<typeof junction>>;

// Normalize only the grey side of the stroke for tracing. The artist's
// pixels behind the panel line are never taken from this analysis buffer.
function rowTip(t: Field, j: Joint, y: number) {
  const { width: w, height: h } = t.size;
  if (y < 0 || y >= h) return;
  const inside = (x: number) => x >= 0 && x < w;
  if (![j.x - j.side * 7, j.x + j.side * 20].every(inside)) return;
  const at = (k: number) => t.gray[y * w + j.x + j.side * k];
  let k = -3;
  while (k < 13 && at(k) > 99) k++;
  if (k >= 13 || at(k - 3) < 230 || at(k - 4) < 230) return;
  const levels = [4, 5, 6, 7, 8].map((d) => at(k + d));
  const bg = median(levels);
  if (bg < 127 || bg > 220 || levels.some((g) => Math.abs(g - bg) > 28)) return;
  return { bg, x: j.x + j.side * k };
}
function traceShoulder(t: Field, j: Joint) {
  const sheet = Buffer.alloc(t.gray.length * 4, 255),
    gray = t.gray.slice();
  for (let k = 0; k < 15; k++) {
    const y = j.next + k * j.step,
      band = rowTip(t, j, y);
    if (!band) return;
    for (let d = -4; d <= 8; d++) {
      const i = y * t.size.width + band.x + j.side * d;
      if (t.data[i]) return;
      const g =
        d > 0
          ? Math.min(255, Math.round((255 * t.gray[i]) / band.bg))
          : t.gray[i];
      sheet.fill(g, 4 * i, 4 * i + 3);
      gray[i] = g;
    }
  }
  const ends = contourEnds(sheet, t.size, t.local, t.em).filter(
    (q) =>
      q.y === j.next &&
      q.dy * j.step < -0.65 &&
      q.length >= 12 &&
      q.noise < 0.1 &&
      q.shade < 65,
  );
  if (ends.length !== 1) return;
  const arm = ends[0];
  const x = arm.x + ((j.y - arm.y) * arm.dx) / arm.dy;
  if (Math.abs(x - j.x) > 1.9 || arm.dx * j.side > 0.05) return;
  const tip = { ...arm, x: x - (arm.dx / arm.dy) * j.step, y: j.y - j.step };
  const permits = (i: number) =>
    (Math.floor(i / t.size.width) - j.y) * j.step < 0;
  return { tip, arm, gray, permits };
}
export function panelShoulder(t: Field, p: Endpoint) {
  const { panel } = t;
  if (!panel || p.dy * panel.step <= 0.23 || Math.abs(p.dx) < 0.42) return;
  const j = junction(t, panel, Math.sign(p.dx));
  if (j) return traceShoulder(t, j);
}

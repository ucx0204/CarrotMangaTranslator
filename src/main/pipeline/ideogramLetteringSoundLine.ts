import { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
import { visitPrintedInk } from "./ideogramLetteringStroke";
import { printedStroke } from "./ideogramLetteringSoundClusters";
import type { SoundCell } from "./ideogramLetteringSoundLayout";

type Stroke = ReturnType<typeof printedStroke>;
type Size = { width: number; height: number };

// A long white or screened vowel mark is a hole in the printed border.
// Panel rules and unrelated enclosed ink should still be on the clean page.
function removed(src: PNG, clean: PNG, q: Uint32Array, n: number) {
  const w = src.width;
  let edge = 0,
    gone = 0;
  function check(p: number) {
    const k = 4 * p + 1;
    if (src.data[k] >= 110) return;
    edge++;
    if (clean.data[k] - src.data[k] > 42) gone++;
  }
  for (let j = 0; j < n; j++) {
    const i = q[j];
    check(i - 1);
    check(i + 1);
    check(i - w);
    check(i + w);
  }
  return gone > edge * 0.56;
}

function parallel(p: Stroke, size: Size, vertical: boolean, middle: boolean) {
  const t = vertical ? p.y / size.height : p.x / size.width;
  const length = vertical ? size.height : size.width;
  const angle = vertical ? Math.PI / 2 - Math.abs(p.angle) : Math.abs(p.angle);
  return (
    angle < 0.47 &&
    p.length > length * 0.19 &&
    p.thickness >= 3 &&
    p.thickness < p.length * 0.21 &&
    (middle ? Math.abs(t - 0.5) < 0.19 : t > 0.52)
  );
}

// Record the two edges of each cross section. Fill the gap, including
// counters left by screentone dots. No reference RGB or paper is copied.
function outline(src: Size, q: Uint32Array, n: number, vertical: boolean) {
  const m = vertical ? src.height : src.width;
  const low = new Int32Array(m).fill(Math.max(src.width, src.height)),
    high = new Int32Array(m).fill(-1);
  let left = m,
    right = 0,
    top = low[0],
    bottom = 0;
  for (let j = 0; j < n; j++) {
    const x = q[j] % src.width,
      y = (q[j] - x) / src.width;
    const u = vertical ? y : x,
      v = vertical ? x : y;
    left = Math.min(left, u);
    right = Math.max(right, u);
    top = Math.min(top, v);
    bottom = Math.max(bottom, v);
    low[u] = Math.min(low[u], v);
    high[u] = Math.max(high[u], v);
  }
  const along = right - left + 1,
    across = bottom - top + 1;
  const box = vertical
    ? { x: top, y: left, w: across, h: along }
    : { x: left, y: top, w: along, h: across };
  if (across > along * 0.48) return;
  let area = 0,
    wide = 0;
  for (let u = left; u <= right; u++) {
    const depth = high[u] - low[u] + 1;
    area += depth;
    wide = Math.max(wide, depth);
  }
  if (area > n * 1.25 || wide * along > area * 2.35) return;
  return silhouette(box, vertical, low, high);
}

function silhouette(
  box: BBox,
  vertical: boolean,
  low: Int32Array,
  high: Int32Array,
) {
  const left = vertical ? box.y : box.x,
    right = left + (vertical ? box.h : box.w) - 1;
  const sheet = new PNG({ width: box.w + 4, height: box.h + 4 });
  for (let u = left; u <= right; u++)
    for (let v = low[u]; v <= high[u]; v++) {
      const x = (vertical ? v : u) - box.x + 2,
        y = (vertical ? u : v) - box.y + 2;
      sheet.data[(y * sheet.width + x) * 4 + 3] = 255;
    }
  return { sheet, ...box };
}

export function hollowLine(
  src: PNG,
  clean: PNG,
  vertical: boolean,
  middle: boolean,
) {
  let found: ReturnType<typeof outline>,
    multiple = false;
  visitPrintedInk(src, (q, n) => {
    const p = printedStroke(src, q, n);
    if (!parallel(p, src, vertical, middle) || !removed(src, clean, q, n))
      return;
    const part = outline(src, q, n, vertical);
    if (!part) return;
    if (found) multiple = true;
    found = part;
  });
  if (!multiple) return found;
}

// Hold the printed slot on an already measured run. Otherwise leave ink
// clearance for the two flanking letters. A terminal mark can borrow
// space from the preceding syllables, up to their legibility limit.
export function placeHollowLine(
  to: BBox,
  src: Size,
  cells: SoundCell[],
  index: number,
  vertical: boolean,
) {
  const along = vertical ? "y" : "x",
    size = vertical ? "h" : "w";
  const extent = vertical ? src.height : src.width;
  const gap = extent * 0.026;
  const end = to[along] + to[size];
  const across = vertical
    ? (to.x + to.w * 0.5) / src.width
    : (to.y + to.h * 0.5) / src.height;
  if (Math.abs(across - 0.5) > 0.4) return;
  if (to[along] < extent * 0.16 || end > extent * 1.01) return;
  const previous = cells[index - 1],
    next = cells[index + 1];
  const bodyEnd = previous[along] + previous[size];

  const limit = next ? next[along] - gap : extent * 0.964;
  let start = Math.max(to[along], bodyEnd + gap),
    finish = Math.min(limit, end);
  if (!next) {
    const min = previous[along] + previous[size] * 0.67 + gap;
    start = Math.max(min, to[along]);
  } else if (cells[index].stretch) {
    start = cells[index][along];
    finish = start + cells[index][size];
  }
  if (finish - start < to[size] * 0.66) return;
  return { ...to, [along]: start, [size]: finish - start };
}

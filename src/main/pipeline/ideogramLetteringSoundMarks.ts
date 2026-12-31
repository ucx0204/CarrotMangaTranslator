import { printedStroke } from "./ideogramLetteringPenAxis";
import { PNG } from "pngjs";
import {
  titleIslands,
  type TitleIsland,
} from "./ideogramLetteringNumeralShape";
import { letteringReferenceFrame } from "./ideogramLetteringTitleEvidence";
import {
  type clearedPoints,
  soundExtent,
} from "./ideogramLetteringSoundClusters";
import type { BBox } from "../../shared/textTypes";
import { hollowLine, placeHollowLine } from "./ideogramLetteringSoundLine";
import type { SoundCell } from "./ideogramLetteringSoundLayout";

type Size = { width: number; height: number };
type Mark = ReturnType<typeof printedStroke> & { part: TitleIsland };

function strokes(src: PNG, bg: PNG, bar: boolean) {
  const { width: w, height: h, data } = src;
  const pixels = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) {
    const k = 4 * i + 1;
    // The bottom dots can sit over black artwork. Require the long stem
    // to disappear, but keep isolated dots even on a dark background.
    if (bar ? data[k] < 131 && bg.data[k] - data[k] > 45 : data[k] < 84)
      pixels[i] = 255;
  }
  return titleIslands(pixels, w, pixels.length * 0.0005)
    .map((part) => ({
      ...printedStroke(src, part.indices, part.indices.length),
      part,
    }))
    .sort((a, b) => b.length - a.length);
}
function vanished(m: Mark, src: PNG, bg: PNG) {
  let count = 0;
  for (const i of m.part.indices)
    if (bg.data[4 * i + 1] - src.data[4 * i + 1] > 38) count++;
  return count > m.part.indices.length * 0.28;
}
function alignedDot(stem: Mark, dot: Mark) {
  if (
    dot.length > stem.length * 0.46 ||
    dot.length > dot.thickness * 1.9 ||
    dot.y <= stem.y
  )
    return false;
  const a = stem.angle + (stem.angle < 0 ? Math.PI : 0);
  const dx = dot.x - stem.x,
    dy = dot.y - stem.y;
  const t = (dx * Math.cos(a) + dy * Math.sin(a)) / stem.length;
  const d = Math.abs(dx * Math.sin(a) - dy * Math.cos(a));
  return (
    t > 0.51 &&
    t < 1.25 &&
    d < Math.max(stem.thickness * 0.96, dot.thickness * 0.92)
  );
}
function exclamations(src: PNG, bg: PNG, count: number) {
  const items = strokes(src, bg, false);
  const chosen: Mark[] = [];
  for (const m of items) {
    if (
      m.x < src.width * 0.55 ||
      m.length < src.height * 0.23 ||
      m.length < m.thickness * 2.6 ||
      Math.abs(m.angle) < 0.4
    )
      continue;
    if (!vanished(m, src, bg)) continue;
    const dot = items.find((d) => !chosen.includes(d) && alignedDot(m, d));
    if (dot) chosen.push(m, dot);
  }
  if (chosen.length === count * 2) return chosen;
}
function lengthMarks(src: PNG, bg: PNG, vertical: boolean) {
  const along = vertical ? src.height : src.width;
  return strokes(src, bg, true).filter((m) => {
    const v = (vertical ? m.y : m.x) / along;
    const angle = vertical
      ? Math.PI / 2 - Math.abs(m.angle)
      : Math.abs(m.angle);
    return (
      m.thickness >= 2 &&
      m.thickness < m.length * 0.18 &&
      m.length > along * 0.22 &&
      angle < 0.55 &&
      v > 0.53
    );
  });
}
function lengthMark(src: PNG, bg: PNG, vertical: boolean, target: Size) {
  const matches = lengthMarks(src, bg, vertical);
  if (matches.length !== 1) return;
  const { x, w } = letteringReferenceFrame(src, target);
  const part = matches[0].part;
  // A cleared taper reaching the crop edge needs the same checks as
  // a partly surviving tip. It cannot use the ordinary free-standing route.
  if (!vertical && part.x + part.w > x + w * 0.988) return;
  return matches;
}

// A transcribed long vowel can end in a full-size printed syllable.
// Reserve a shorter dash only when the bottom still has broad ink and
// there is no separate long stroke (even an ambiguous pair of strokes).
export function outlinedPhrase(
  src: PNG,
  clean: PNG,
  style: PNG,
  text: string,
  vertical: boolean,
  field: ReturnType<typeof clearedPoints>,
) {
  if (!vertical || src !== style || !field?.outlined) return;
  if (!/^[가-힣]{2,5}[ー—―–~〜～]$/u.test(text)) return;
  const box = soundExtent(field.points);
  if (box.h < src.height * 0.56) return;
  const lower = field.points.filter((p) => p.y > box.y + box.h * 0.65);
  const compact =
    /[ー—―–]$/u.test(text) &&
    box.w * text.length > box.h * 1.2 &&
    lower.length >= 12 &&
    soundExtent(lower).w > box.w * 0.42 &&
    !lengthMarks(src, clean, true).length;
  return { compact, pen: field.pen * Math.sqrt(src.width * src.height) };
}

function trace(src: PNG, parts: Mark[]) {
  const x = Math.min(...parts.map((m) => m.part.x)),
    y = Math.min(...parts.map((m) => m.part.y));
  const w = Math.max(...parts.map((m) => m.part.x + m.part.w)) - x;
  const h = Math.max(...parts.map((m) => m.part.y + m.part.h)) - y;
  // Use only the positive silhouette. Nothing from the paper, the rim
  // or the neighbouring Japanese characters belongs to the new text.
  const sheet = new PNG({ width: w + 4, height: h + 4 });
  for (const { part } of parts) {
    for (const i of part.indices) {
      const px = (i % src.width) - x + 2,
        py = Math.floor(i / src.width) - y + 2;
      sheet.data[(py * sheet.width + px) * 4 + 3] = 255;
    }
  }
  return { sheet, x, y, w, h };
}
function projection(a: BBox, f: BBox, src: Size) {
  const sx = src.width / f.w,
    sy = src.height / f.h;
  return { x: (a.x - f.x) * sx, y: (a.y - f.y) * sy, w: a.w * sx, h: a.h * sy };
}
function printable(b: BBox, src: Size, vertical: boolean) {
  const bottom = (b.y + b.h) / src.height,
    right = (b.x + b.w) / src.width;
  if (
    bottom > 0.988 ||
    right > 0.988 ||
    b.x < 0.012 * src.width ||
    b.y < 0.012 * src.height
  )
    return false;
  return vertical ? b.y > src.height * 0.32 : b.x > src.width * 0.32;
}
function body(cells: SoundCell[], end: number, vertical: boolean) {
  const axis = vertical ? "y" : "x",
    span = vertical ? "h" : "w";
  const start = Math.min(...cells.map((c) => c[axis]));
  const last = Math.max(...cells.map((c) => c[axis] + c[span]));
  const scale = Math.min(1.3, (end - start) / (last - start));
  if (scale < 0.7) return;
  return cells.map((c) => ({
    ...c,
    [axis]: start + (c[axis] - start) * scale,
    [span]: c[span] * scale,
  }));
}

function sameMark(original: string, mark: string) {
  const source = original.normalize("NFKC").trim();
  return mark[0] === "!"
    ? source.match(/!+$/u)?.[0] === mark
    : /[ー―—–]/u.test(source);
}

// In a tight selection the original vowel mark can continue off the page
// crop. Do not enlarge that selection or put a second dash on a different
// baseline. Only register an isolated stroke with its own paper on both
// sides, a surviving tip and separately confirmed erased letters.
// A diagonal brush taper instead needs a dense body and erased ink.
function survivingTip(src: PNG, bg: PNG, m: Mark) {
  const d = src.width * Math.round(m.thickness * 1.6);
  let tips = 0,
    visible = 0,
    blank = 0;
  for (const i of m.part.indices) {
    if (i % src.width < m.x) continue;
    tips++;
    if (bg.data[4 * i + 1] < 126) visible++;
    if (src.data[4 * (i - d) + 1] > 190 && src.data[4 * (i + d) + 1] > 190)
      blank++;
  }
  return tips >= 18 && visible >= tips * 0.64 && blank >= tips * 0.83;
}
function brushEnd(m: Mark, src: PNG, bg: PNG) {
  if (m.part.indices.length < m.length * m.thickness * 0.78) return false;
  let clear = 0;
  for (const p of m.part.indices)
    if (bg.data[p * 4 + 1] - src.data[p * 4 + 1] > 42) clear++;
  return clear > m.part.indices.length * 0.56;
}
function atCut(m: Mark, f: BBox) {
  const p = m.part,
    end = (p.x + p.w - f.x) / f.w;
  return (
    end > 0.958 &&
    end <= 1 &&
    p.x >= f.x + f.w * 0.6 &&
    p.w >= 0.135 * f.w &&
    m.thickness >= 3 &&
    m.thickness < 0.18 * m.length &&
    Math.abs(m.angle) <= 0.54 &&
    m.y > f.y + f.h * 0.18 &&
    m.y < f.y + f.h * 0.82
  );
}
function cutVowel(
  src: PNG,
  bg: PNG,
  original: string,
  target: Size,
  cells: SoundCell[],
  vertical: boolean,
) {
  if (
    vertical ||
    cells.length < 3 ||
    !/[ー―—–]$/u.test(original.normalize("NFKC").trim())
  )
    return;
  const f = letteringReferenceFrame(src, target);
  const marks = strokes(src, bg, false);
  const bars = marks.filter((m) => atCut(m, f));
  if (bars.length !== 1) return;
  const mark = bars[0];
  if (
    Math.abs(mark.angle) < 0.24
      ? !survivingTip(src, bg, mark)
      : !brushEnd(mark, src, bg)
  )
    return;
  const start = bars[0].part.x;
  const bodyMarks = marks.filter(
    (m) =>
      m.part.x + m.part.w < start &&
      m.part.h > f.h * 0.12 &&
      vanished(m, src, bg),
  );
  if (bodyMarks.length >= 2) return bars;
}

function lineMark(
  src: PNG,
  clean: PNG,
  text: string,
  original: string,
  target: Size,
  cells: SoundCell[],
  vertical: boolean,
) {
  if (
    !/^[가-힣]{1,5}[ー―—–][가-힣]{0,3}[!?]{0,2}$/u.test(text) ||
    !sameMark(original, "ー")
  )
    return;
  const index = text.search(/[ー―—–]/u),
    middle = index + 1 < cells.length;
  const mark = hollowLine(src, clean, vertical, middle);
  if (!mark) return;
  const box = projection(mark, letteringReferenceFrame(src, target), src);
  const to = placeHollowLine(box, src, cells, index, vertical);
  if (!to) return;
  const limit = vertical ? to.y - src.height * 0.026 : to.x - src.width * 0.026;
  const layout = middle ? cells : body(cells.slice(0, index), limit, vertical);
  if (!layout) return;
  return {
    sheet: mark.sheet,
    from: { x: 2, y: 2, w: mark.w, h: mark.h },
    to,
    layout,
    index,
  };
}

// An untranslated mark can be much longer or steeper than a Korean
// font's. Require matching punctuation and geometry in the local erasure.
// A grouped style sample never supplies the positions of a different word.
export function soundMarks(
  src: PNG,
  clean: PNG,
  original: string,
  text: string,
  target: Size,
  cells: SoundCell[],
  hollow = false,
) {
  if (
    cells.length !== text.length ||
    src.width !== clean.width ||
    src.height !== clean.height
  )
    return;
  const match = lineMark(
    src,
    clean,
    text,
    original,
    target,
    cells,
    target.height > target.width * 1.14,
  );
  if (match || hollow) return match;
  return solidMark(src, clean, original, text, target, cells);
}

function solidMark(
  src: PNG,
  clean: PNG,
  original: string,
  text: string,
  target: Size,
  cells: SoundCell[],
) {
  const m = /^[가-힣]{1,5}([ー—―–]|!{1,2})$/u.exec(text);
  if (!m) return;
  const count = m[1].length,
    bar = m[1][0] !== "!";
  if (!sameMark(original, m[1])) return;
  const vertical = target.height > target.width * 1.14;
  const cleared = bar
    ? lengthMark(src, clean, vertical, target)
    : exclamations(src, clean, count);
  const parts =
    cleared ??
    (bar ? cutVowel(src, clean, original, target, cells, vertical) : undefined);
  if (!parts) return;
  const mark = trace(src, parts);
  const to = projection(mark, letteringReferenceFrame(src, target), src);
  if (!cleared) to.w = Math.min(to.w, src.width * 0.987 - to.x);
  if (!printable(to, src, vertical)) return;
  const limit = vertical ? to.y - src.height * 0.035 : to.x - src.width * 0.035;
  const layout = body(cells.slice(0, -count), limit, vertical);
  if (!layout) return;
  return {
    index: layout.length,
    sheet: mark.sheet,
    from: { x: 2, y: 2, w: mark.w, h: mark.h },
    to,
    layout,
  };
}

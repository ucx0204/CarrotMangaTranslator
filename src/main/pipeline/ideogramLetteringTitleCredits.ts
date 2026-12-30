import { orderChapterCue, chapterStamp } from "./ideogramLetteringTitleSerial";
import { titleImprint } from "./ideogramLetteringTitleImprint";
import type { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
import {
  delta,
  findStrokes,
  strokeCenter,
  type InkLine,
} from "./ideogramLetteringTitleEvidence";
import type { ColumnCell } from "./ideogramLetteringColumnInk";
import type { RGB } from "./ideogramLetteringPixels";

type Row = BBox & { slope?: number };
type Tip = { x: number; y: number; weight: number; v: number; rgb: RGB };

// Role markers are ordering constraints, never a source of new text. A
// line break from the OCR is useful only when the artwork agrees with it.
const sourceRole =
  /キャラクター\s*(?:原案|デザイン)|原作イラスト|原作|漫画|作画|まんが|脚本|原案|イラスト(?:レーター)?|著者|作者|構成|監修|挿絵/gu;
const role =
  /(?:[[〈《【(]|(?<![\p{L}\p{N}]))(?:캐릭터 *(?:원안|디자인)|원작 *일러스트|원작|만화|작화|일러스트(?:레이터)?|그림|글|각본|원안|저자|작가|구성|감수|삽화)(?:[\]〉》】)]| *[:：◆✦・]|(?=\s))/gu;
type Label = { caption: string; name: string };

function labels(original: string, text: string) {
  const matches = Array.from(text.matchAll(role));
  if (matches.length < 2 || matches.length > 5) return;
  const markers = Array.from(original.matchAll(sourceRole));
  if (markers.length !== matches.length) return;
  const values = matches.map((m, i) => ({
    caption: m[0].trim(),
    name: text.slice(m.index + m[0].length, matches[i + 1]?.index).trim(),
  }));
  if (
    values.some((v) => !v.name || v.name.length > 32 || /[\n©]/u.test(v.name))
  )
    return;
  const heading = text.slice(0, matches[0].index).trim();
  const jp = original
    .slice(0, markers[0].index)
    .trim()
    .replace(/[[〈《【(]$/u, "")
    .trim();
  const lines = original.trim().split(/\r?\n/u);
  const authored = text
    .slice(matches[0].index)
    .split(/\r?\n/u)
    .map((line) => line.match(role)?.length ?? 0)
    .filter(Boolean);
  const rows =
    authored.length > 1
      ? authored
      : lines
          .map((line) => line.match(sourceRole)?.length || 0)
          .filter((n) => n > 0);
  if (heading.includes("\n") || !!heading !== !!jp) return;
  return { original: jp, heading, values, rows };
}
function light(p: Buffer, i: number) {
  return (p[i * 4] + 2 * p[i * 4 + 1] + p[i * 4 + 2]) * 0.25;
}
function nameInk(src: PNG, clean: PNG, top: number, scale = 0.007) {
  const { width: w, height: h, data: p } = src;
  const r = Math.max(2, Math.round(Math.min(w, h) * scale));
  const flank = (i: number, d: number) =>
    Math.min(light(p, i - d), light(p, i + d));
  const tips: Tip[] = [];
  for (let y = top + r; y < h - r; y++)
    for (let x = r; x < w - r; x++) {
      const i = y * w + x,
        v = light(p, i);
      if (v >= 190 || delta(i * 4, src, clean) < 36) continue;
      const contrast = Math.max(flank(i, r), flank(i, w * r)) - v;
      if (contrast < 62) continue;
      tips.push({
        x,
        y: y - top,
        weight: Math.min(1, contrast / 115),
        v,
        rgb: [p[i * 4], p[i * 4 + 1], p[i * 4 + 2]],
      });
    }
  return tips;
}
function authorInk(tips: Tip[], line: InkLine) {
  const row = tips
    .filter(
      (p) => Math.abs(p.y - strokeCenter(line, false, p.x)) <= line.h * 0.42,
    )
    .sort((a, b) => a.v - b.v);
  if (row.length < Math.max(28, line.w * 0.4)) return;
  const dark = row[Math.floor(row.length * 0.14)];
  const middle = row.filter((p) => p.v > dark.v + 44);
  const accent =
    middle.length > row.length * 0.12
      ? middle[Math.floor(middle.length * 0.28)]
      : dark;
  return { name: dark.rgb, caption: accent.rgb };
}
function proportions(c: string) {
  if (/[·・•]/u.test(c))
    return { advance: 0.33, width: 0.22, height: 0.21, drop: 0 };
  if (/[:：]/u.test(c))
    return { advance: 0.35, width: 0.18, height: 0.6, drop: 0 };
  if (/[[\]〈〉《》【】()]/u.test(c))
    return { advance: 0.49, width: 0.33, height: 0.97, drop: 0 };
  if (/[a-z]/u.test(c))
    return { advance: 0.64, width: 0.55, height: 0.7, drop: 0.12 };
  if (/[A-Z0-9]/u.test(c))
    return { advance: 0.72, width: 0.64, height: 0.9, drop: 0 };
  return { advance: 1, width: 0.88, height: 1, drop: 0 };
}
function placeCredits(
  line: InkLine,
  groups: Label[],
  color: { name: RGB; caption: RGB },
  captionScale = 0.7,
  alignLeft = false,
) {
  const letters = groups.flatMap(({ caption, name }, i) => [
    ...glyphs(caption, true, i ? 0.65 : 0),
    ...glyphs(name, false, caption ? 0.21 : 0),
  ]);
  function glyphs(word: string, small: boolean, lead: number) {
    let gap = lead;
    return Array.from(word).flatMap((c) => {
      if (/\s/u.test(c)) {
        gap = 0.32;
        return [];
      }
      const item = {
        ...proportions(c),
        before: gap,
        size: small ? captionScale : 1,
        ink: small ? color.caption : color.name,
      };
      gap = 0;
      return [item];
    });
  }
  const units = letters.reduce((v, c) => v + c.size * c.advance + c.before, 0);
  const step = Math.min(line.h * 1.2, (line.w * 0.98) / units);
  const high = Math.min(step * 1.19, line.h * 0.93);
  if (high < 6.5) return [];
  // When the small label was measured independently left of the name,
  // a shorter translation must start there too.
  let left = line.x + (alignLeft ? line.w * 0.01 : (line.w - step * units) / 2);
  return letters.map(({ before, size, ink, advance, width, height, drop }) => {
    left += step * before;
    const cx = left + (step * size * advance) / 2;
    left += step * size * advance;
    const h = high * size * height,
      w = step * size * width;
    return {
      x: cx - w / 2,
      y: strokeCenter(line, false, cx) - h / 2 + high * drop,
      w,
      h,
      ink,
      glow: 0.095,
      paperEdge: true,
      angle: line.slope,
    };
  });
}
// Prefer a block face only when wide dark cores actually disappeared.
// The art left underneath is excluded even if it is equally dark.
function blockFace(src: PNG, clean: PNG, lines: Row[]) {
  const w = src.width,
    p = src.data;
  let n = 0,
    thick = 0;
  for (const t of lines) {
    const r = Math.max(2, Math.round(t.h * 0.047)),
      dx = 4 * r,
      dy = dx * w;
    for (
      let y = Math.max(r, Math.floor(t.y));
      y < Math.min(src.height - r, t.y + t.h);
      y++
    ) {
      for (
        let x = Math.max(r, Math.floor(t.x));
        x < Math.min(w - r, t.x + t.w);
        x++
      ) {
        const i = (y * w + x) * 4;
        n++;
        const k = i + 1;
        thick += Number(
          p[k] < 96 &&
            p[k - dx] < 100 &&
            p[k + dx] < 100 &&
            p[k - dy] < 100 &&
            p[k + dy] < 100 &&
            delta(i, src, clean) >= 38,
        );
      }
    }
  }
  return thick > 0.09 * n;
}
type Read = NonNullable<ReturnType<typeof labels>>;
type Layout = {
  cells: ColumnCell[];
  count: number;
  heavy?: boolean;
  rounded?: boolean;
};
// Bracketed roles often occupy a smaller row above each name.
function stacked(
  src: PNG,
  clean: PNG,
  read: Read,
  left = 0,
): Layout | undefined {
  const tips = nameInk(src, clean, 0).filter((t) => t.x >= left),
    bands = findStrokes(tips, false, src, 5);
  if (bands.length !== 2 * read.values.length) return;
  const cells: ColumnCell[] = [];
  for (const [i, label] of read.values.entries()) {
    const a = bands[2 * i],
      b = bands[2 * i + 1];
    if (
      Math.abs(a.x - b.x) > 0.12 * src.width ||
      a.h > b.h * 1.25 ||
      a.y + a.h > b.y + 2 ||
      b.w < a.w * 0.85
    )
      return;
    const pens = authorInk(tips, b);
    if (!pens) return;
    const colors = { caption: pens.name, name: pens.name };
    cells.push(
      ...placeCredits(a, [{ caption: label.caption, name: "" }], colors, 1),
      ...placeCredits(b, [{ caption: "", name: label.name }], colors),
    );
  }
  return { cells, count: 0 };
}

// A small byline can sit entirely below the measured title and ribbons.
// Recover its own baselines in the unused strip, preserving the title plan.
function creditFooter(
  src: PNG,
  clean: PNG,
  lines: Row[],
  read: Read,
): Layout | undefined {
  const top = Math.ceil(
    Math.max(
      ...lines.map((l) => l.y + l.h + Math.abs(l.slope ?? 0) * l.w * 0.5),
    ),
  );
  const h = src.height - top;
  if (read.rows.length < 2 || h < src.height * 0.07 || h > src.height * 0.46)
    return;
  const marks = nameInk(src, clean, top);
  const rows = findStrokes(marks, false, { width: src.width, height: h }, 5);
  if (rows.length !== read.rows.length) return;
  const cells: ColumnCell[] = [];
  let at = 0;
  for (const [i, row] of rows.entries()) {
    if (row.h < 8 || row.w < row.h * 3 || row.h > src.height * 0.14) return;
    const pens = authorInk(marks, row);
    if (!pens) return;
    const groups = read.values.slice(at, at + read.rows[i]);
    at += groups.length;
    cells.push(...placeCredits({ ...row, y: row.y + top }, groups, pens));
  }
  return { cells, count: lines.length };
}

function measuredCredit(tips: Tip[], ref: Row, width: number) {
  const row = { ...ref, slope: ref.slope ?? 0, capacity: 1 };
  const pts = tips.filter(
    (p) => Math.abs(p.y - strokeCenter(row, false, p.x)) < row.h * 0.42,
  );
  const pens = authorInk(pts, row);
  if (!pens || row.h < 10 || row.w < row.h * 3) return;
  const left = pts.map((p) => p.x).sort((a, b) => a - b)[
    Math.floor(pts.length * 0.02)
  ];
  if (left < row.x && left > row.x - width * 0.32) {
    row.w += row.x - left;
    row.x = left;
  }

  return { row, pens };
}
function rowCounts(read: Read, length: number) {
  const n = read.values.length;
  if (length < 2 || length > n) return;
  if (read.rows.length > 1)
    return read.rows.length === length ? read.rows : undefined;
  if (n > length + 1) return;
  return Array.from({ length }, (_, i) => (i === 0 ? n - length + 1 : 1));
}

function captionRows(
  src: PNG,
  clean: PNG,
  lanes: Row[],
  read: Read,
): Layout | undefined {
  const count = read.heading ? 1 : 0;
  const lines = lanes.slice(count);
  if (count && !/(?:^|\s)(?:第?\s*\d+\s*話|#\d+)/u.test(read.original)) return;
  const counts = rowCounts(read, lines.length);
  if (!counts) return;
  const tips = nameInk(src, clean, 0, 0.023);
  const cells: ColumnCell[] = [];
  let used = 0;
  for (const [i, ref] of lines.entries()) {
    const label = measuredCredit(tips, ref, src.width);
    if (!label) return;
    const { row, pens } = label;
    const n = counts[i];
    const groups = read.values.slice(used, used + n);
    used += n;
    cells.push(
      ...placeCredits(
        row,
        groups,
        { name: pens.name, caption: pens.name },
        read.heading ? 1 : 0.68,
        row.x < ref.x - ref.h * 0.4,
      ),
    );
  }
  if (count) {
    const headline = { ...lanes[0], slope: lanes[0].slope ?? 0, capacity: 1 };
    const pens = authorInk(tips, headline);
    if (!pens) return;
    cells.unshift(
      ...placeCredits(headline, [{ caption: "", name: read.heading }], pens),
    );
  }
  return { cells, count: 0, heavy: blockFace(src, clean, lanes) };
}

function byline(src: PNG, clean: PNG, lanes: Row[], read: Read) {
  if (!lanes.length) return;
  return (
    (read.heading
      ? creditFooter(src, clean, lanes, read)
      : stacked(src, clean, read)) ?? captionRows(src, clean, lanes, read)
  );
}
function credits(
  src: PNG,
  clean: PNG,
  original: string,
  text: string,
  lanes: Row[],
) {
  const cue = orderChapterCue(original, text);
  const read = labels(cue, text);
  if (!read) return;
  const number = chapterStamp(src, clean, read.original, read.heading);
  const roles = number && stacked(src, clean, read, number.left);
  const chapter = number &&
    roles && { ...roles, cells: [...number.cells, ...roles.cells] };
  if (!chapter && cue !== original) return;
  const layout: Layout | undefined =
    chapter ??
    byline(src, clean, lanes, read) ??
    titleImprint(src, clean, read, placeCredits);
  if (!layout) return;
  const head = layout.count ? read.heading : "";
  const size = (s: string) => Array.from(s.replace(/\s/gu, "")).length;
  if (size(head) + layout.cells.length !== size(text)) return;
  return { original: read.original, text: head, ...layout };
}
function face(layout?: Layout) {
  if (layout?.rounded) return "jua";
  return layout?.heavy ? "black-han-sans" : "nanum-myeongjo";
}
export function titleCredits<T extends Row>(
  src: PNG,
  clean: PNG | undefined,
  original: string,
  text: string,
  lanes: T[],
  measured = true,
) {
  const layout =
    clean && credits(src, clean, original, text, measured ? lanes : []);
  const fontFamily = face(layout);
  return {
    original: layout?.original ?? original,
    text: layout?.text ?? text,
    lanes: layout ? lanes.slice(0, layout.count) : lanes,
    cells: layout?.cells ?? [],
    fontFamily,
  } as const;
}

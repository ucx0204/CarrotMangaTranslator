import { attachedStars } from "./ideogramLetteringStarCaps";
import { titleDecoration } from "./ideogramLetteringTitleOrnaments";
import {
  measureTitleSlope,
  type TitleSlope,
} from "./ideogramLetteringTitleSlope";
import {
  sourceGap,
  titleHeights,
  lowerAccent,
  placeAccent,
  placeHeight,
  letterCells,
} from "./ideogramLetteringWordHeight";
import { PNG } from "pngjs";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import type { IdeogramLetteringRequest } from "../../shared/ideogramLettering";
import { titleSuffix, placeSuffix } from "./ideogramLetteringTitleSuffix";
import {
  toneAt,
  difference,
  unpack,
  type InkFrame,
} from "./ideogramLetteringEdges";
import { letteringLayout } from "./ideogramLetteringGuide";
import {
  measureLetteringPalette,
  type LetteringPalette,
} from "./ideogramLetteringPalette";
import { alpha, percentile } from "./ideogramLetteringPixels";
import { heavyTitle, intact, spread } from "./ideogramLetteringWeight";

type Axis = { median: number; count: number; thin: number; width: number };
type Detail = {
  gap: number;
  contrast: number;
  pressure: number;
  right: number;
  height?: ReturnType<typeof titleHeights>;
};
type Face = {
  specimen: TranslationBlock;
  detail?: Detail;
  suffix?: { height: number; width: number; contrast: number };
  heavy?: boolean;
  halo?: number;
  accent?: { height: number; contrast: number };
  fineContrast?: number;
  slope?: TitleSlope;
  decorate?: ReturnType<typeof titleDecoration>;
};

// A continuous stem needs evidence along its axis and clear paper on
// both sides. The fine horizontal strokes may be only one pixel wide.
function isolated(
  field: Uint8Array,
  i: number,
  step: number,
  cross: number,
  len: number,
) {
  const rise = Math.min(5, Math.max(3, Math.floor(len * 0.55))) * cross;
  if (
    !field[i - rise] ||
    !field[i + rise] ||
    !field[i - cross] ||
    !field[i + cross]
  )
    return false;
  const s = (Math.floor(len * 0.65) + 1) * step;
  return !(
    field[i - s - rise] ||
    field[i + s - rise] ||
    field[i - s + rise] ||
    field[i + s + rise]
  );
}
function stems(
  field: Uint8Array,
  w: number,
  f: InkFrame,
  vertical: boolean,
): Axis {
  const widths = new Uint32Array(128);
  const [step, cross, long, short] = vertical
    ? [1, w, f.h, f.w]
    : [w, 1, f.w, f.h];
  let count = 0,
    thin = 0,
    inverse = 0;
  for (let y = 5; y < long - 5; y++) {
    const row = f.x + f.y * w + y * cross;
    for (let x = 2; x < short - 2; x++) {
      if (!field[row + x * step]) continue;
      const start = x;
      while (x < short - 1 && field[row + x * step]) x++;
      const width = x - start;
      const at = start + Math.floor(width / 2),
        edge = Math.floor(width * 0.65) + 1;
      if (width >= 128 || at - edge < 1 || at + edge >= short - 1) continue;
      if (!isolated(field, row + at * step, step, cross, width)) continue;
      widths[width]++;
      count++;
      inverse += 1 / width;
      if (width <= 2) thin++;
    }
  }
  return {
    median: percentile(widths, 0.5),
    count,
    thin: thin / Math.max(1, count),
    width: count / Math.max(1 / 128, inverse),
  };
}
function contrast(
  src: PNG,
  f: InkFrame,
  ink: number,
  field: Uint8Array,
  low = 2.15,
) {
  const { width: w } = src;
  for (let y = f.y; y < f.y + f.h; y++)
    for (let x = f.x; x < f.x + f.w; x++) {
      const i = y * w + x;
      field[i] = Number(difference(toneAt(src.data, i), ink) < 69);
    }
  return stemRatio(field, w, f, 160, low);
}
export function stemRatio(
  field: Uint8Array,
  w: number,
  f: InkFrame,
  minimum = 160,
  low = 2.15,
) {
  const vertical = stems(field, w, f, true),
    horizontal = stems(field, w, f, false);
  if (Math.min(vertical.count, horizontal.count) < minimum) return;
  const ratio = vertical.width / horizontal.width;
  if (ratio < low || ratio > 7) return;
  return { vertical, horizontal, ratio };
}

function contrastingWords(src: PNG, p: LetteringPalette, text: string) {
  const [a, b] = p.inks;
  if (
    !/^[가-힣]{2,6} [가-힣]{2,6}$/u.test(text) ||
    a.hue !== -1 ||
    b.hue < 0 ||
    p.inks.some((g) => g.width < 10 || g.purity < 0.9)
  )
    return;
  const gap = sourceGap(p, text.indexOf(" ") / (text.length - 1));
  if (gap === undefined || gap > 0.12) return;
  const field = new Uint8Array(src.width * src.height);
  const one = contrast(src, p.frame, a.color, field),
    two = contrast(src, p.frame, b.color, field);
  if (!one || !two || Math.min(one.vertical.width, two.vertical.width) < 10)
    return;
  const height = titleHeights(src, p, text);
  const pressure = Math.min(
    0.19,
    Math.max(0, one.vertical.median / two.vertical.median - 1),
  );
  return { gap, contrast: one.ratio, right: two.ratio, pressure, height };
}
function fineLines(src: PNG, p: LetteringPalette, text: string) {
  if (
    !text.includes("\n") ||
    p.inks.some((g) => g.hue < 0 || Math.min(...unpack(g.surround)) < 210)
  )
    return;
  const ink = p.inks[0];
  if (ink.width > 12 || ink.purity < 0.6) return;
  const field = new Uint8Array(src.width * src.height);
  const first = contrast(src, p.frame, ink.color, field);
  if (!first || first.vertical.thin >= 0.15 || first.horizontal.thin <= 0.28)
    return;
  const scan = (k: number, ratio: number) =>
    attachedStars(field, src.width, p.frame, unpack(p.inks[k].color), ratio);
  const caps = [scan(0, first.ratio)];
  const second = contrast(src, p.frame, p.inks[1].color, field)?.ratio ?? 0;
  caps.push(scan(1, second));
  return { caps, p, fineContrast: Math.min(first.ratio, second) };
}
function slopeText(src: PNG, text: string) {
  return (
    src.width >= 144 &&
    src.height > src.width * 1.35 &&
    src.height < src.width * 2.65 &&
    /^[가-힣]{2,4} [가-힣]{2,4}$/u.test(text)
  );
}
function columnFace(
  block: TranslationBlock,
  src: PNG,
  p: LetteringPalette,
): Face | undefined {
  const axis = measureTitleSlope(src, p);
  if (!axis) return;
  // Deskewing leaves a shorter horizontal run in a column than in a banner.
  const minimum = Math.max(128, Math.min(160, Math.ceil(p.frame.w * 0.55)));
  const style = stemRatio(axis.field, src.width, p.frame, minimum);
  if (!style || style.vertical.width < 8 || style.horizontal.thin < 0.25)
    return;
  return {
    specimen: {
      ...block,
      renderDirection: "vertical",
      fontFamily: "nanum-myeongjo",
      fontWeight: 700,
      bold: true,
    },
    slope: axis.slope,
  };
}
function textCandidate(
  block: TranslationBlock,
  source: PNG,
  guideStyle: IdeogramLetteringRequest["guideStyle"],
) {
  const t = block.translatedText;
  return (
    guideStyle !== "myeongjo-bold" &&
    (source.width >= 1.4 * source.height || slopeText(source, t)) &&
    source.height >= 144 &&
    !block.fontFamily &&
    !block.rotationDeg &&
    block.renderDirection === "horizontal" &&
    t.length >= 5 &&
    t.length <= 36 &&
    /^[가-힣]+(?:[ \n][가-힣]+)+$/u.test(t)
  );
}
export function chooseTitleFace(
  page: MangaPage,
  block: TranslationBlock,
  src: PNG,
  guideStyle: IdeogramLetteringRequest["guideStyle"],
): Face | undefined {
  if (!textCandidate(block, src, guideStyle)) return;
  const text = block.translatedText;
  if (!letteringLayout(page, block, block, text)?.title) return;
  const p = measureLetteringPalette(src);
  if (!p || !p.noise || p.interior || p.narrow) return;
  return src.height > src.width
    ? columnFace(block, src, p)
    : horizontalFace(block, src, p);
}

function luminousFace(
  block: TranslationBlock,
  src: PNG,
  p: LetteringPalette,
): Face | undefined {
  if (
    block.sourceDirection !== "horizontal" ||
    block.fontSizeIntent === "manual"
  )
    return;
  const shape = lowerAccent(src, p, block.translatedText);
  if (!shape) return;
  const { frame, height, halo } = shape;
  const field = new Uint8Array(src.width * src.height);
  const style = contrast(src, frame, p.inks[0].color, field, 1.4);
  if (!style || style.vertical.width < 8 || style.vertical.thin > 0.08) return;
  const specimen = { ...block, fontFamily: "nanum-myeongjo" };
  return { specimen, halo, accent: { height, contrast: style.ratio } };
}
function horizontalFace(
  block: TranslationBlock,
  src: PNG,
  p: LetteringPalette,
): Face | undefined {
  if (p.inks.length === 1 && p.inks[0].hue === -1)
    return luminousFace(block, src, p);
  const heavy = heavyTitle(block, src, p);
  if (heavy) return heavy;
  if (src.width < 1.6 * src.height || p.inks.length !== 2) return;
  const tail = titleSuffix(block, p, () =>
    contrast(
      src,
      p.frame,
      p.inks[0].color,
      new Uint8Array(src.width * src.height),
      2.8,
    ),
  );
  if (tail) return tail;
  return pairedFace(block, src, p);
}
function pairedFace(
  block: TranslationBlock,
  src: PNG,
  p: LetteringPalette,
): Face | undefined {
  const text = block.translatedText;
  const detail = contrastingWords(src, p, text);
  const fine = detail ? undefined : fineLines(src, p, text);
  if (!detail && !fine) return;
  const specimen = {
    ...block,
    fontFamily: "nanum-myeongjo",
    fontWeight: detail ? 700 : 400,
    bold: !!detail,
  };
  const decorate = fine && titleDecoration(src, p.frame, text, fine);
  return { specimen, detail, decorate, fineContrast: fine?.fineContrast };
}

// Keep the authored break wider than adjacent syllable gaps even when
// there is no blank column between the reference colors.
function tighten(mask: Uint8Array, w: number, text: string, source: number) {
  const count = text.length - 1,
    cells = letterCells(mask, w, count);
  if (!cells) return;
  const k = text.indexOf(" ");
  const gaps = cells.slice(1).map((c, i) => c.start - cells[i].end);
  const gap = gaps[k - 1];
  const width = cells[count - 1].end - cells[0].start;
  const ordinary = Math.max(...gaps.filter((_, i) => i !== k - 1));
  if (gap < ordinary * 1.7 || source * width > gap * 0.7) return;
  const next = Math.max(gap * 0.48, ordinary * 1.36, source * width);
  const shift = Math.floor((gap - next) * 0.5);
  if (shift < 1) return;
  const edge = (cells[k].start + cells[k - 1].end) * 0.5;
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) out[i + (i % w < edge ? shift : -shift)] = mask[i];
  return out;
}
function press(
  mask: Uint8Array,
  width: number,
  text: string,
  d: Detail,
  stem: number,
) {
  const cells = letterCells(mask, width, text.length - 1);
  const at = text.indexOf(" ");
  if (!cells || at < 1 || at >= cells.length) return;
  const edge = (cells[at - 1].end + cells[at].start) / 2;
  const bars = [d.contrast, d.right].map(
    (r) => stem * Math.min(0.145, 0.045 * r),
  );
  const sides = [stem * (0.04 + d.pressure), stem * 0.04];
  if (cells[at].start - cells[at - 1].end <= 2 * (Math.max(...sides) + 1))
    return;
  const light = spread(mask, width, bars, edge, false);
  return spread(light, width, sides, edge, true);
}
function pressWords(
  mask: Uint8Array,
  width: number,
  height: number,
  text: string,
  d: Detail,
) {
  const v = stems(
    mask.map((a) => Number(a >= 128)),
    width,
    { x: 0, y: 0, w: width, h: height },
    true,
  );
  if (v.count < 150 || v.width < 8) return;

  const bold = press(mask, width, text, d, v.width);
  if (!bold) return;
  const spaced = tighten(bold, width, text, d.gap) ?? bold;
  const next = d.height
    ? (placeHeight(spaced, width, text, d.height) ?? spaced)
    : spaced;
  return next;
}
function pressColumn(mask: Uint8Array, w: number) {
  const out = mask.slice();
  for (let i = w; i < out.length - w; i++) {
    const n = Math.max(mask[i - 1], mask[i + 1]);
    if (n > mask[i]) out[i] = mask[i] + 0.47 * (n - mask[i]);
  }
  return out;
}
function hasShape(face: Face) {
  return face.detail || face.slope || face.accent || face.suffix;
}
export function shapeTitleFace(raw: PNG, text: string, face?: Face) {
  if (!face || !hasShape(face) || text !== face.specimen.translatedText)
    return raw;
  const { height, width } = raw,
    mask = alpha(raw);
  const next = face.suffix
    ? placeSuffix(mask, width, text, face.suffix)
    : face.accent
      ? placeAccent(mask, width, text, face.accent.height, face.accent.contrast)
      : face.slope
        ? pressColumn(mask, width)
        : face.detail
          ? pressWords(mask, width, height, text, face.detail)
          : undefined;
  if (!next) return raw;
  const result = new PNG({ width, height });
  if (!intact(mask, next, width, result.data)) return raw;
  raw.data.copy(result.data);
  for (let i = 0; i < next.length; i++) result.data[i * 4 + 3] = next[i];
  return result;
}

import { PNG } from "pngjs";
import { HUNYUAN_CROP_PADDING as PADDING } from "../../shared/hunyuanOcr";
import {
  closeSmallGaps,
  findActiveRuns,
  maximumValueRatio,
  median,
  type SourceFontBand as Band,
} from "./sourceFontSizeMath";

// Four times approximate luminance, without a per-pixel division.
const DARK = 570;
const PAPER = 835;

function brightness(data: Buffer, i: number): number {
  return data[i] + 2 * data[i + 1] + data[i + 2];
}

function projectInk({ width, height, data }: PNG) {
  const across = Array<boolean>(width).fill(false);
  const along = Array<boolean>(height).fill(false);
  let ink = 0;
  let paper = 0;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (data[i + 3] < 245) return;
      const light = brightness(data, i);
      if (light < DARK) {
        across[x] = true;
        along[y] = true;
        ink++;
      }
      if (light >= PAPER) paper++;
    }
  }
  const area = width * height;
  if (ink < area * 0.065 || ink > area * 0.35 || paper < area / 2) return;
  return { across, along };
}

function columnRuns(
  { width, height, data }: PNG,
  [left, right]: Band,
  face: number,
) {
  const rows = Array<boolean>(height).fill(false);
  for (let y = 0; y < height; y++) {
    for (let x = left; x < right; x++) {
      if (brightness(data, 4 * (y * width + x)) < DARK) {
        rows[y] = true;
        break;
      }
    }
  }
  return closeSmallGaps(
    findActiveRuns(rows),
    Math.max(1, Math.floor(face * 0.075)),
  );
}

function hasVerticalText(image: PNG, bands: Band[], face: number): boolean {
  let confirmed = 0;
  for (const [index, band] of bands.entries()) {
    const runs = columnRuns(image, band, face);
    // Every band contains ink. A lone character beside a punctuation mark
    // is too short to establish a column and may be repeated by the model.
    if (runs[runs.length - 1][1] - runs[0][0] < 2 * face) return false;
    const separate = runs.every(
      ([from, to], i) =>
        to - from <= 1.63 * face &&
        (i === 0 || from - runs[i - 1][1] <= 1.62 * face),
    );
    if (
      separate &&
      runs.filter(([from, to]) => to - from >= 0.65 * face).length >= 2
    ) {
      confirmed++;
    } else if (index > 0 && index < bands.length - 1) {
      // A bubble rim may obscure an outer column. A bridge through the
      // interior is ambiguous and must leave the original layout intact.
      return false;
    }
  }
  return confirmed >= 2;
}

function columnSpacing(bands: Band[], height: number) {
  if (bands.length < 2 || bands.length > 4) return;
  const widths = bands.map(([left, right]) => right - left);
  const face = median(widths);
  // Insist on similar type sizes and clear gutters. A narrow extra band
  // may be a side note, a partial glyph or the balloon outline.
  if (
    Math.min(...widths) < 10 ||
    maximumValueRatio(widths) > 1.32 ||
    height < 3.1 * face ||
    height > 13 * face
  )
    return;
  const gaps = bands.slice(1).map(([x], i) => x - bands[i][1]);
  if (
    Math.min(...gaps) < Math.max(3, 0.19 * face) ||
    Math.max(...gaps) > 0.91 * face
  )
    return;
  return { face, gutter: median(gaps) };
}

function verticalColumns(image: PNG): Band[] | undefined {
  const { width, height } = image;
  if (
    width < 22 ||
    height < 36 ||
    height < width ||
    height > 7 * width ||
    width > 480 ||
    height > 780
  )
    return;
  const profile = projectInk(image);
  if (!profile) return;
  const bands = closeSmallGaps(
    findActiveRuns(profile.across),
    Math.max(1, Math.round(width * 0.018)),
  );
  const spacing = columnSpacing(bands, height);
  if (!spacing) return;
  const rows = findActiveRuns(profile.along);
  const gutter = spacing.gutter * 1.3;
  // Two wider horizontal gutters suggest stacked lines of horizontal text.
  if (rows.slice(1).filter(([y], i) => y - rows[i][1] > gutter).length >= 2)
    return;
  if (hasVerticalText(image, bands, spacing.face)) return bands;
}

// The b12977 vision encoder expands small images to at least 16 × 16
// merged 32 px patches. It rounds each side up, so equal PNG areas
// can require very different numbers of patches.
const GRID = 16;
const PATCH = 32;

function stripSize(source: PNG, count: number, widest: number) {
  const area = (source.width + 2 * PADDING) * (source.height + 2 * PADDING);
  if (area > (GRID * PATCH) ** 2) return;
  // Reject unbalanced slices before changing the normal top/bottom margin.
  const minWidth = widest + 4;
  if (minWidth * (source.height * count + 2 * PADDING) > area) return;
  // Change only white margins, retaining at least two pixels on each
  // side. Prefer fewer patches within a rounding allowance of one row.
  let best;
  let budget = GRID * (GRID + 1);
  for (const margin of [PADDING, PADDING / 2, PADDING / 4, PADDING * 2]) {
    const height = source.height * count + 2 * margin;
    if (height > 1200) continue;
    const limit = Math.min(widest + 2 * PADDING, Math.floor(area / height));
    for (let width = limit; width >= minWidth; width--) {
      const scale = GRID / Math.sqrt(width * height);
      // Count exact boundaries conservatively for native float rounding.
      const patches =
        Math.ceil(scale * width + 1e-5) * Math.ceil(scale * height + 1e-5);
      if (patches > budget || height > 20 * width) continue;
      best = { width, height, margin };
      budget = patches - 1;
    }
  }
  return best;
}

/** Use one inference image in Chinese reading order. Cut only through
 * vertical gutters and copy every source pixel once, including punctuation. */
export function stackHunyuanColumns(source: PNG): PNG | undefined {
  const columns = verticalColumns(source);
  if (!columns) return;
  let left = 0;
  const slices = columns
    .map(([, right], i) => {
      const end =
        i === columns.length - 1
          ? source.width
          : Math.floor((right + columns[i + 1][0]) / 2);
      const slice = { left, width: end - left };
      left = end;
      return slice;
    })
    .reverse();
  const widest = Math.max(...slices.map((slice) => slice.width));
  const size = stripSize(source, slices.length, widest);
  if (!size) return;
  const { width, height, margin } = size;
  const result = new PNG({ width, height });
  result.data.fill(255);
  for (const [i, slice] of slices.entries()) {
    PNG.bitblt(
      source,
      result,
      slice.left,
      0,
      slice.width,
      source.height,
      Math.round((width - slice.width) / 2),
      margin + i * source.height,
    );
  }
  return result;
}

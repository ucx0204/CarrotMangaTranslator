import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import { MIN_READABLE_FONT_SIZE_PX } from "../../shared/readableTextBox";
import { captionDisplayArea, captionGeometry } from "./workflowCaptionGeometry";

// An unframed aside often has a short interjection and a much longer reply.
// Preserve the translator's one space. A parenthesized reply must already
// be distinct in the original. Manual line breaks are never interpreted.
function phraseLengths(b: TranslationBlock) {
  const tokens =
    /^([가-힣]{1,4})([~〜,!?.…]{0,3}) (\(?)([가-힣]{3,7})(\)?)([,.!?…]{0,3})$/u.exec(
      b.translatedText,
    );
  if (!tokens || Boolean(tokens[3]) !== Boolean(tokens[5])) return;
  if (tokens[3] && !/(?:\([^)]+\)|（[^）]+）)/u.test(b.sourceText)) return;
  return {
    lead: tokens[1].length + Number(Boolean(tokens[2])),
    body: tokens[4].length + Number(Boolean(tokens[3])),
    ending: !!tokens[6],
  };
}

function preservesAutomaticFace(page: MangaPage, b: TranslationBlock) {
  return (
    b.workflowOrigin?.fontApplied &&
    b.workflowOrigin.sizeApplied &&
    b.workflowOrigin.initialFontSize === b.fontSizePx &&
    page.maskProvenance === "actual-mask" &&
    page.inpaintMaskPath &&
    b.sourceFontSizeMethod === "raster-core-v1" &&
    Number(b.sourceFontSizeConfidence) >= 0.6
  );
}

function shortPhrase(page: MangaPage, b: TranslationBlock) {
  const phrase = phraseLengths(b);
  if (!phrase) return;
  const target = captionGeometry(page, b);
  if (!target) return;
  const { box, face } = target;
  if (
    face < MIN_READABLE_FONT_SIZE_PX ||
    box.w < 2 * face ||
    box.w > 5 * face ||
    box.h < 2.7 * face ||
    box.h > 5.8 * face ||
    box.h < box.w * 0.85 ||
    box.h > box.w * 2.45 ||
    phrase.lead * face > box.w * 1.45 ||
    phrase.body * face < box.w * 1.2
  )
    return;
  return { box, face, phrase };
}

function bandGeometry(page: MangaPage, b: TranslationBlock) {
  if (!preservesAutomaticFace(page, b)) return;
  const target = shortPhrase(page, b);
  if (!target) return;
  const { box, face, phrase } = target;
  // Keep both rows near the original center, with a third row for a
  // sentence ending if needed. Keep the new center within one source face.
  const desired = Math.ceil(
    Math.min(box.w + 3.4 * face, 2.2 * box.w, phrase.body * face),
  );
  const rows = Math.round(
    Math.min(box.h * 0.85, face * (phrase.ending ? 4.85 : 2.52)),
  );
  const guard = Math.max(3, Math.ceil(face * 0.1));
  const x = Math.floor(box.x + box.w - desired) - guard,
    y = Math.ceil(box.y);
  const width = Math.ceil(box.x + desired) + guard - x,
    height = Math.floor(box.y + box.h) - y;
  if (
    x < 0 ||
    x + width > page.width ||
    rows + 2 * guard > height ||
    width * height > 262144 ||
    !captionDisplayArea(page, b, box)
  )
    return;
  const left = Math.floor(box.x) - x,
    right = Math.ceil(box.x + box.w) - x;
  return {
    sample: { x, y, width, height },
    guard,
    desired,
    rows,
    left,
    right,
    face,
    box,
  };
}

type Band = NonNullable<ReturnType<typeof bandGeometry>>;

export function planCaptionBand(page: MangaPage, block: TranslationBlock) {
  if (!bandGeometry(page, block)) return;
  return { block, previous: { blockId: block.id }, margin: "band" as const };
}

// A screen must repeat in both axes inside the proposed band. A panel edge,
// a strand of hair or a line of adjacent dots cannot qualify as clear paper.
function repeatedScreen(
  values: Uint8Array,
  width: number,
  left: number,
  right: number,
) {
  const points: number[] = [];
  const column = new Uint8Array(right - left);
  for (let row = 0; row < values.length; row += width) {
    let run = 0;
    for (let x = left; x < right; x++) {
      if (values[row + x] >= 204) {
        run = 0;
        column[x - left] = 0;
        continue;
      }
      run++;
      column[x - left]++;
      if (run >= 6 || column[x - left] >= 6) return false;
      points.push(row + x);
    }
  }
  if (
    points.length < 32 ||
    points.length > (0.1 * (right - left) * values.length) / width
  )
    return false;
  return hasDotPitch(values, points, width, right);
}

function hasDotPitch(
  values: Uint8Array,
  points: number[],
  width: number,
  right: number,
) {
  for (let step = 5; step <= 18; step++) {
    let horizontal = 0,
      vertical = 0;
    for (const i of points) {
      if ((i % width) + step < right && values[i + step] < 204) horizontal++;
      if (values[i + step * width] < 204) vertical++;
    }
    if (Math.min(horizontal, vertical) >= 0.65 * points.length) return true;
  }
  return false;
}

function classify(band: Band, pixels: Buffer) {
  const {
    sample: { width },
    left,
    right,
  } = band;
  const columns = new Uint8Array(width),
    values = new Uint8Array(pixels.length / 4);
  let shaded = 0,
    ink = false;
  for (let n = 0; n < values.length; n++) {
    const i = n * 4,
      x = n % width;
    const lo = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
    const hi = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
    values[n] = lo;
    const invalid = pixels[i + 3] !== 255 || hi - lo > 8 || lo < 72;
    if (x >= left && x < right) {
      if (invalid) return;
      if (lo < 239) shaded++;
      if (lo < 120) ink = true;
    } else if (invalid) columns[x] = 2;
    else if (lo < 239) columns[x] = Math.max(1, columns[x]);
  }
  if (shaded * width <= 0.15 * (right - left) * values.length)
    return { ink, columns, values };
}

// New territory must be entirely white or carry the same measured dot
// screen. A little pale decoration is allowed inside the old print only.
function openSpan(band: Band, pixels: Buffer) {
  const field = classify(band, pixels);
  if (!field) return;
  const {
    sample: { width },
    desired,
    guard,
    left,
    right,
  } = band;
  for (const screen of [false, true]) {
    if (!screen && field.ink) continue;
    let a = left,
      z = right;
    while (a > 0 && field.columns[a - 1] <= Number(screen)) a--;
    while (z < width && field.columns[z] <= Number(screen)) z++;
    const span = Math.min(z - a, desired + 2 * guard);
    if (span < 0.9 * desired + 2 * guard) continue;
    a = Math.max(a, Math.min(z - span, Math.round((left + right - span) / 2)));
    if (!screen || repeatedScreen(field.values, width, a, a + span))
      return { start: a, span };
  }
}

function placeBand(band: Band, pixels: Buffer) {
  const {
    sample: { width, height, x, y },
    rows,
    box,
    guard,
    face,
  } = band;
  if (pixels.length !== 4 * width * height) return;
  const h = rows + 2 * guard,
    travel = height - h;
  let best;
  for (const start of new Set(
    [0.5, 0.75, 0.25, 1, 0].map((t) => Math.round(travel * t)),
  )) {
    const slot = openSpan(
      band,
      pixels.subarray(4 * width * start, 4 * width * (start + h)),
    );
    if (!slot) continue;
    const frame = { x: x + slot.start, y: y + start, w: slot.span, h };
    const dx = Math.abs(frame.x - box.x + (frame.w - box.w) / 2);
    const dy = Math.abs(frame.y - box.y + (frame.h - box.h) / 2);
    if (dx + dy > face) continue;
    const score = frame.w - 0.4 * (dx + dy);
    if (!best || score > best.score) best = { frame, score };
  }
  return best?.frame;
}

export function measureCaptionBand(
  page: MangaPage,
  block: TranslationBlock,
  image: Electron.NativeImage,
) {
  const band = bandGeometry(page, block);
  if (!band) return;
  const frame = placeBand(band, image.crop(band.sample).toBitmap());
  if (!frame || !captionDisplayArea(page, block, frame)) return;
  const g = band.guard;
  const renderBbox = captionDisplayArea(page, block, {
    x: frame.x + g,
    y: frame.y + g,
    w: frame.w - 2 * g,
    h: frame.h - 2 * g,
  });
  if (renderBbox)
    return { renderBbox, renderBboxSpace: "normalized_1000" as const };
}

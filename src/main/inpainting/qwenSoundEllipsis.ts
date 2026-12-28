import type { MangaPage } from "../../shared/libraryTypes";
import { resolveEffectiveSoundEffectReviewRegions } from "../../shared/soundEffectReview";
import { normalizedSourceFrame } from "../ideogramReviewedSound";
import type { PatternMaskContext } from "./patternMaskContext";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { PixelRect as Rect } from "./maskGeometry";
import { contains, separate } from "./ideogramReviewedTitle";
import { reviewedSoundSelection } from "./patternWindowPolicy";
import { terminalPrint as g } from "./qwenTerminalKana";

type Input = Parameters<typeof reviewedSoundSelection>[0] & {
  page: MangaPage;
  bitmap: Buffer;
  measureQwenBrush?: boolean;
  measureIdeogramOutline?: boolean;
  hasProtectedMask?: boolean;
  collectSourceGlyphEvidence?: boolean;
};
type Part = ReturnType<
  ReturnType<typeof g.printMaskGrid>["components"]
>[number];
type Dot = { x: number; y: number; area: number; mask: Mask };

function originalPrint(c: PatternMaskContext, o: Input) {
  return (
    (o.measureQwenBrush || o.measureIdeogramOutline) &&
    !o.collectSourceGlyphEvidence &&
    !o.hasProtectedMask &&
    !o.protectedMask &&
    o.page.soundEffectReview?.regionOverrides.length &&
    o.typographySegmentation?.imageWidth === o.width &&
    o.typographySegmentation.imageHeight === o.height &&
    !c.sourceGlyphEvidence.length &&
    c.usesKoharuTypographyComposite
  );
}

function usableStrip(strip: Rect, frame: Rect, start: number, window: Rect) {
  return (
    strip.w >= 34 &&
    strip.w <= 0.5 * frame.w &&
    strip.w * strip.h <= 145000 &&
    start + 28 <= strip.x + strip.w &&
    contains(window, strip)
  );
}

// All three stops must be in a rightward extension of a reviewed horizontal
// effect. Leave other detections, captions and the original paint limits alone.
function extension(c: PatternMaskContext, o: Input) {
  const { page } = o,
    review = page.soundEffectReview;
  if (!review || !originalPrint(c, o)) return;
  const block = reviewedSoundSelection(o, c, page);
  if (
    !block ||
    block.sourceDirection !== "horizontal" ||
    block.rotationDeg ||
    !/[\p{L}\p{N}ー](?:\.\.\.|⋯|・・・)$/u.test(
      block.sourceText.normalize("NFKC").trim(),
    )
  )
    return;
  const id = review.resolvedRegions.find(
    (v) => v.blockId === block.id,
  )?.regionId;
  const first = review.regions.find((v) => v.id === id);
  if (!first) return;
  const frame = g.bboxToPixelRect(block.bbox, page, "center");
  const initial = g.bboxToPixelRect(first.bbox, page);
  const model = c.inpaintWindowMasks[0].bounds;
  const x = model.x + model.w;
  const strip = { ...frame, x, w: frame.x + frame.w - x };
  const start = initial.x + initial.w;
  if (usableStrip(strip, frame, start, c.inpaintWindows[0]))
    return { strip, start, id, block, review };
}

function paper(o: Input, strip: Rect) {
  const tone = new Float32Array(strip.w * strip.h);
  for (let i = 0; i < tone.length; i++) {
    const p =
      4 *
      ((strip.y + Math.floor(i / strip.w)) * o.width + strip.x + (i % strip.w));
    const b = o.bitmap[p],
      v = o.bitmap[p + 1],
      r = o.bitmap[p + 2];
    if (o.bitmap[p + 3] !== 255 || Math.max(b, v, r) - Math.min(b, v, r) > 20)
      return;
    tone[i] = v;
  }
  return tone;
}
// Commas and pen flicks taper to a point. A printed stop keeps appreciable
// ink across both ends, even when its centre line is oblique.
function blunt(part: Part) {
  const { w, h } = part.rect;
  const n = w * Math.ceil(h / 3);
  const sum = (start: number) =>
    part.data
      .subarray(start, start + n)
      .reduce((a, b) => a + Number(b !== 0), 0);
  return Math.min(sum(0), sum(part.data.length - n)) >= 0.4 * n;
}

function compact(part: Part, strip: Rect, start: number) {
  const { x, y, w, h } = part.rect;
  return (
    x + strip.x >= start &&
    Math.min(x, y, strip.w - x - w, strip.h - y - h) >= 8 &&
    Math.min(w, h) >= 5 &&
    Math.max(w, h) <= 22 &&
    Math.max(w, h) <= 1.65 * Math.min(w, h) &&
    part.area >= 0.48 * w * h &&
    blunt(part)
  );
}
function dot(part: Part, strip: Rect, tone: Float32Array): Dot | undefined {
  const { x, y, w, h } = part.rect;
  const bounds = {
    x: strip.x + x - 8,
    y: strip.y + y - 8,
    w: w + 16,
    h: h + 16,
  };
  const pixels = Float32Array.from(
    { length: bounds.w * bounds.h },
    (_, i) =>
      tone[
        (y - 8 + Math.floor(i / bounds.w)) * strip.w + x - 8 + (i % bounds.w)
      ],
  );
  const ink = new Uint8Array(pixels.length);
  g.mergeMaskIntoPage(ink, bounds.w, { x: 8, y: 8, w, h }, part.data);
  const dark = ink.reduce((n, v, i) => n + Number(v && pixels[i] < 64), 0);
  if (dark < 0.68 * part.area) return;
  const distance = g.printMaskGrid(bounds.w, bounds.h).distance(ink);
  const rings = g.knockoutRings(pixels, distance, bounds.w, {
    ...bounds,
    x: 0,
    y: 0,
  });
  const white = (r: number) =>
    rings[r].filter((v) => v > 220).length / rings[r].length;
  if (white(2) < 0.72 || white(3) < 0.95 || white(4) < 0.95 || white(8) > 0.85)
    return;
  let rim = 4;
  while (rim < 7 && white(rim + 1) > 0.76) rim++;
  const data = Uint8Array.from(distance, (d, i) =>
    Number(d <= 1.5 || (d <= rim + 1.5 && pixels[i] > 148)),
  );
  return {
    x: strip.x + x + w / 2,
    y: strip.y + y + h / 2,
    area: part.area,
    mask: { bounds, data },
  };
}

function aligned(stops: Dot[], strip: Rect) {
  if (stops.length !== 3) return false;
  const [a, b, c] = stops.sort((p, q) => p.x - q.x);
  const left = b.x - a.x,
    right = c.x - b.x,
    pitch = (left + right) / 2;
  const size = stops.map((t) => Math.sqrt(t.area));
  return (
    Math.max(...size) <= 1.4 * Math.min(...size) &&
    pitch >= 2.25 * Math.max(...size) &&
    pitch <= 5 * Math.min(...size) &&
    Math.abs(left - right) < 0.24 * pitch &&
    Math.abs(c.y - a.y) < 0.85 * pitch &&
    Math.abs(b.y - a.y - ((c.y - a.y) * left) / (left + right)) <
      0.12 * pitch &&
    a.x - strip.x <= 1.8 * pitch &&
    strip.x + strip.w - c.x <= 1.6 * pitch
  );
}

function free(
  o: Input,
  area: NonNullable<ReturnType<typeof extension>>,
  bounds: Rect,
) {
  const { page } = o;
  const other = resolveEffectiveSoundEffectReviewRegions(area.review);
  return (
    !other.some(
      (t) =>
        t.id !== area.id && !separate(bounds, g.bboxToPixelRect(t.bbox, page)),
    ) &&
    !page.blocks.some(
      (t) =>
        t !== area.block &&
        !separate(
          bounds,
          g.bboxToPixelRect(normalizedSourceFrame(page, t), page),
        ),
    )
  );
}

function unobstructed(o: Input, dot: Dot, validation: Mask) {
  const { bounds: r, data } = dot.mask;
  if (
    data.some(
      (v, i) =>
        v &&
        g.readWindowMaskPixel(
          validation,
          r.x + (i % r.w),
          r.y + Math.floor(i / r.w),
        ),
    )
  )
    return false;
  return !o.typographySegmentation?.detections.some(
    ({ label, box: [x, y, w, h] }) =>
      label !== "panel" &&
      x < r.x + r.w - 8 &&
      y < r.y + r.h - 8 &&
      w > r.x + 8 &&
      h > r.y + 8,
  );
}

// Add only three connected ink marks and their measured white keylines.
// In particular, never fill the gaps between the marks or grow the crop.
export function completeSoundEllipsis(c: PatternMaskContext, o: Input) {
  const area = extension(c, o);
  if (!area) return;
  const { strip, start } = area;
  const tone = paper(o, strip);
  if (!tone) return;
  const parts = g
    .printMaskGrid(strip.w, strip.h)
    .components(
      Uint8Array.from(tone, (v) => Number(v < 112)),
      18,
    )
    .filter((p) => compact(p, strip, start));
  if (parts.length < 3 || parts.length > 18) return;
  const stops = parts
    .map((p) => dot(p, strip, tone))
    .filter((d) => d !== undefined);
  const validation = c.validationWindowMasks[0];
  if (
    !aligned(stops, strip) ||
    !stops.every((d) => unobstructed(o, d, validation))
  )
    return;
  const dots = stops.map((d) => d.mask).reduce(g.unionWindowMasks);
  if (!free(o, area, dots.bounds)) return;
  const owner = g.unionWindowMasks(c.inpaintCompositeMasks[0], dots);
  c.inpaintWindowMasks[0] = g.unionWindowMasks(c.inpaintWindowMasks[0], dots);
  c.inpaintWindowConstraints[0] = owner;
  c.inpaintCompositeMasks[0] = owner;
  c.validationWindowMasks[0] = g.unionWindowMasks(validation, dots);
  g.mergeMaskIntoPage(c.pageMask, o.width, dots.bounds, dots.data);
}

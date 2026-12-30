import { resolveBubbleLayoutPaddingRatio } from "../../shared/bubbleLayoutPadding";
import type { MangaPage } from "../../shared/libraryTypes";
import { MIN_READABLE_FONT_SIZE_PX } from "../../shared/readableTextBox";
import type { TranslationBlock } from "../../shared/textTypes";
import { erodeBinaryMask } from "./bubbleDistanceTransform";
import { extractPromptedMaskRegions } from "./bubbleMaskComponents";
import { buildBubbleShapeProfile } from "./bubbleShapeProfileBuilder";
import type { ComicPageDetection } from "./contracts";
import { captionDisplayArea, captionGeometry } from "./workflowCaptionGeometry";

export type CaptionPanels = {
  detections: readonly ComicPageDetection[];
  revision: (block: TranslationBlock) => string;
};

function printedParagraph(page: MangaPage, b: TranslationBlock) {
  if (
    page.maskProvenance !== "actual-mask" ||
    !page.inpaintMaskPath ||
    b.sourceDirection !== "vertical" ||
    !b.workflowOrigin?.fontApplied ||
    !b.workflowOrigin.sizeApplied ||
    b.fontSizePx !== b.workflowOrigin.initialFontSize ||
    !(Number(b.sourceFontSizeConfidence) >= 0.65) ||
    !b.translatedText.includes(" ") ||
    !/^[가-힣 .,?!…]+$/u.test(b.translatedText)
  )
    return;
  return captionGeometry(page, b);
}

// A vertical paragraph against a panel corner may wrap around a character's
// head. A horizontal reading must fit above the illustration. Only inspect
// paper if the detector already sees two nearby edges of the same panel.
export function planPanelCaption(
  page: MangaPage,
  b: TranslationBlock,
  panels: CaptionPanels,
) {
  const target = printedParagraph(page, b);
  if (!target) return;
  const { box, face, length } = target;
  if (
    length < 8 ||
    length > 28 ||
    face < 12 ||
    box.w < 2.5 * face ||
    box.w > 5.5 * face ||
    box.h < 1.25 * box.w ||
    box.h > 2.5 * box.w
  )
    return;
  const panel = panels.detections.find(
    ({ label, score, box: [left, top, right, bottom] }) =>
      label === "panel" &&
      score >= 0.8 &&
      top <= box.y &&
      top >= box.y - face * 1.2 &&
      bottom >= box.y + box.h &&
      left <= box.x &&
      right >= box.x + box.w &&
      Math.min(box.x - left, right - box.x - box.w) <= face,
  );
  if (!panel) return;
  const dx = Math.ceil(face * 1.55),
    dy = Math.ceil(face * 1.25);
  const x = Math.floor(box.x - dx),
    y = Math.floor(box.y - dy);
  const width = Math.ceil(box.x + box.w + dx) - x,
    height = Math.ceil(box.y + box.h) - y;
  if (!captionDisplayArea(page, b, { x, y, w: width, h: height })) return;
  return { sample: { x, y, width, height }, box, face, panel };
}

type Plan = NonNullable<ReturnType<typeof planPanelCaption>>;

function tones(pixels: Buffer, count: number) {
  if (pixels.length !== count * 4) return;
  const ink = new Uint8Array(count),
    paper = new Uint8Array(count);
  for (let n = 0; n < count; n++) {
    const i = n * 4;
    const lo = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
    const hi = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
    if (pixels[i + 3] !== 255 || hi - lo > 10) return;
    ink[n] = Number(hi <= 120);
    paper[n] = Number(lo >= 233);
  }
  return { ink, paper };
}

function printedEdges(plan: Plan, ink: Uint8Array) {
  const {
    sample: { x, y, width },
    box,
    panel,
    face,
  } = plan;
  const left = Math.round(box.x - x),
    right = Math.round(box.x + box.w - x),
    dy = Math.round(box.y - y);
  let top = -1;
  for (let row = 0; row < dy; row++) {
    let count = 0;
    for (let u = left; u < right; u++) count += ink[row * width + u];
    if (count >= 0.85 * (right - left)) top = row;
  }
  if (top < 0 || Math.abs(y + top - panel.box[1]) > 0.4 * face) return;
  if (printedWall(plan, ink, left, right, top)) return { left, right, dy, top };
}

function printedWall(
  plan: Plan,
  ink: Uint8Array,
  left: number,
  right: number,
  top: number,
) {
  const {
    sample: { x, width, height },
    panel,
    face,
  } = plan;
  const walls = [];
  for (let u = 0; u < width; u++) {
    if (u > left && u < right) continue;
    let count = 0;
    for (let v = top; v < height; v++) count += ink[v * width + u];
    if (count >= 0.73 * (height - top)) walls.push(x + u);
  }
  return (
    !!walls.length &&
    walls[walls.length - 1] - walls[0] <= face * 0.5 &&
    Math.min(
      Math.abs(walls[0] - panel.box[0]),
      Math.abs(walls[0] - panel.box[2]),
    ) <=
      0.4 * face
  );
}

// Follow only the continuous paper through the centre. Stop at the first
// interruption, and require a broad sweep of ink just below it. Dust, an
// isolated residual glyph or uniformly blank paper should not shift a line.
function cornerPaper(plan: Plan, pixels: Buffer) {
  const {
    sample: { width, height },
    box,
  } = plan;
  const image = tones(pixels, width * height);
  if (!image) return;
  const { paper, ink } = image;
  const edges = printedEdges(plan, ink);
  if (!edges) return;
  const { left, right, dy } = edges;
  const { first, base, mask } = paperAboveArt(plan, paper, edges);
  if (first > dy || base < dy + 0.35 * box.h || base > dy + 0.8 * box.h) return;
  if (intrusion(plan, ink, base, left, right)) return mask;
}

function paperAboveArt(
  plan: Plan,
  paper: Uint8Array,
  edges: NonNullable<ReturnType<typeof printedEdges>>,
) {
  const {
    sample: { width, height },
    box,
  } = plan;
  const { left, right, top } = edges;
  const mid = Math.round((left + right) / 2);
  const mask = new Uint8Array(paper.length);
  let base = top + 1,
    first = height;
  for (; base < height; base++) {
    const offset = base * width;
    let l = mid,
      r = mid;
    while (l > 0 && paper[offset + l - 1]) l--;
    while (r < width && paper[offset + r]) r++;
    if (r - l < 0.83 * box.w) {
      if (first < height) break;
      continue;
    }
    first = Math.min(first, base);
    mask.fill(1, offset + l, offset + r);
  }
  return { first, base, mask };
}

function intrusion(
  plan: Plan,
  ink: Uint8Array,
  base: number,
  left: number,
  right: number,
) {
  const {
    sample: { width, height },
    face,
    box,
  } = plan;
  let marks = 0,
    lo = width,
    hi = 0;
  for (
    let row = base;
    row < Math.min(height, base + Math.ceil(face * 0.8));
    row++
  )
    for (let u = left; u < right; u++)
      if (ink[row * width + u]) {
        marks++;
        lo = Math.min(lo, u);
        hi = Math.max(hi, u);
      }
  return marks >= box.w * 0.5 && hi - lo >= box.w * 0.35;
}

export function measurePanelCaption(
  page: MangaPage,
  b: TranslationBlock,
  image: Electron.NativeImage,
  panels: CaptionPanels,
  paddingRatio?: number,
) {
  const plan = planPanelCaption(page, b, panels);
  if (!plan) return;
  const { sample, face, box } = plan;
  const mask = cornerPaper(plan, image.crop(sample).toBitmap());
  if (!mask) return;
  const { x, y, width, height } = sample;
  // This paper has no enclosing balloon. Reserve clearance at every printed
  // edge in type units rather than insetting the same contour twice.
  const inset = Math.max(
    2,
    Math.round(face * resolveBubbleLayoutPaddingRatio(paddingRatio)),
  );
  const [region] = extractPromptedMaskRegions({
    mask: erodeBinaryMask(mask, width, height, inset),
    width,
    height,
    cropX: x,
    cropY: y,
    promptBoxes: [],
    minimumArea: Math.max(
      0.4 * box.w * box.h,
      MIN_READABLE_FONT_SIZE_PX ** 2 * b.lineHeight * b.translatedText.length,
    ),
  });
  if (
    !region ||
    region.height < box.h * 0.4 ||
    region.width < box.w * 0.9 ||
    region.width > box.w * 1.6
  )
    return;
  return buildBubbleShapeProfile({
    regions: [region],
    pageWidth: page.width,
    pageHeight: page.height,
    textBounds: box,
    renderDirection: "horizontal",
    sourceDirection: "vertical",
    confidence: Number(b.sourceFontSizeConfidence),
    modelId: "koharu-text+panel-caption-v1",
    sourceImageRevision: panels.revision(b),
    insetPx: inset,
    regionGapPx: 0,
    paddingRatio: 0,
  });
}

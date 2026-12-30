import { bboxToPixels } from "../../shared/geometry";
import type { MangaPage } from "../../shared/libraryTypes";
import type { BBox, TranslationBlock } from "../../shared/textTypes";
import type { BubbleLayoutBlockPatch } from "../inpainting/bubbleLayoutRunnerPatches";
import type { BlockBubbleCandidate } from "./bubbleBlockAssociation";
import { erodeBinaryMask } from "./bubbleDistanceTransform";
import { extractPromptedMaskRegions } from "./bubbleMaskComponents";
import { buildBubbleShapeProfile } from "./bubbleShapeProfileBuilder";
import {
  maskRow,
  type ComicPageDetection,
  type KoharuInstanceMask,
} from "./contracts";
import { planCaptionEnding } from "./workflowCaptionRows";
import { planCaptionBand } from "./workflowCaptionBand";
import {
  printedAside,
  measureCaptionInset,
  planCaptionInset,
} from "./workflowCaptionInset";
import {
  measurePanelCaption,
  planPanelCaption,
  type CaptionPanels,
} from "./workflowPanelCaption";

type CaptionEnding = NonNullable<ReturnType<typeof planCaptionEnding>> & {
  block: TranslationBlock;
  previous: { blockId: string };
};
type Inset = {
  block: TranslationBlock;
  previous: { blockId: string };
  panels?: CaptionPanels;
  margin?: Parameters<typeof measureCaptionInset>[3];
};

// Check every final background pixel, including a guard band. A single
// printed border, non-opaque pixel or visible tone transition is a veto.
function onPlainPaper(
  page: MangaPage,
  note: CaptionEnding,
  image: Electron.NativeImage,
) {
  // A reviewed effect or a moved block can occupy the margin while the
  // background is loading, without changing the detection receipt.
  if (!planCaptionEnding(page, note.block)) return;
  const { sample, renderBbox } = note;
  const pixels = image.crop(sample).toBitmap();
  if (pixels.length !== sample.width * sample.height * 4) return;
  const dark = pixels[0] <= 16;
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i],
      b = pixels[i + 1],
      c = pixels[i + 2];
    const lo = Math.min(a, b, c),
      hi = Math.max(a, b, c);
    if (pixels[i + 3] !== 255 || hi - lo > 8 || (dark ? hi > 16 : lo < 239))
      return;
  }
  return { renderBbox, renderBboxSpace: "normalized_1000" as const };
}

type Claim = {
  block: TranslationBlock;
  owners: number;
  source: BBox;
  gap: number;
  detection: ComicPageDetection;
  mask: KoharuInstanceMask;
};
type Note = Claim & {
  main: BBox;
  previous: BubbleLayoutBlockPatch;
  side: number;
  area: number;
};
type Patches = ReadonlyMap<string, BubbleLayoutBlockPatch>;
type Claims = ReadonlyMap<TranslationBlock, readonly BlockBubbleCandidate[]>;

function centreX(b: BBox) {
  return b.x + b.w / 2;
}
function outside(page: MangaPage, c: Claim, x: number, y: number) {
  const { mask, detection } = c;
  const [left, top, right, bottom] = detection.box;
  if (x < left || x >= right || y < top || y >= bottom) return true;
  const row = Math.round(maskRow(mask, y, page.height)),
    col = Math.floor((x * mask.width) / page.width);
  return mask.logits[row * mask.width + col] <= 0;
}
// Probe the detector at fixed resolution so large pages cost no more.
// The central half distinguishes an exterior note from border overshoot.
function support(page: MangaPage, c: Claim) {
  const box = c.source;
  let ink = 0,
    centre = 0;
  for (let y = 0; y < 12; y++)
    for (let x = 0; x < 12; x++) {
      const px = box.x + (box.w * (x + 0.5)) / 12,
        py = box.y + (box.h * (y + 0.5)) / 12;
      if (outside(page, c, px, py)) continue;
      ink++;
      if (x >= 3 && x < 9) centre++;
    }
  return { part: ink / 144, centre: centre / 72 };
}
function measuredNote({ block, source }: Claim) {
  return (
    source.w >= 24 &&
    source.h >= 1.4 * source.w &&
    source.h <= 640 &&
    Number(block.sourceFontSizeConfidence) >= 0.5 &&
    Number(block.sourceFontFacePx) > 0 &&
    block.translatedText.replace(/[^가-힣]/gu, "").length >= 4
  );
}

function classify(page: MangaPage, first: Claim, second: Claim) {
  const a = support(page, first),
    b = support(page, second);
  const [light, main, inside, strong] =
    a.part < b.part ? [first, second, a, b] : [second, first, b, a];
  if (inside.part > 0.25 || inside.centre > 0.15 || strong.part < 0.8) return;
  return { light, main };
}

function pairedTarget(
  page: MangaPage,
  first: Claim,
  second: Claim,
  patches: Patches,
): Note | Inset | undefined {
  const pair = classify(page, first, second);
  if (!pair) return;
  const { light, main } = pair,
    { block, source } = light;
  const previous = patches.get(block.id),
    baseline = previous?.bubbleLayout,
    other = patches.get(main.block.id)?.renderBbox;
  if (!previous?.renderBbox || baseline?.regions.length !== 1 || !other) return;
  const side = Math.sign(centreX(source) - centreX(main.source));
  const old = bboxToPixels(previous.renderBbox, page.width, page.height);
  if (!measuredNote(light))
    return printedAside(page, block, source, main.source, old, previous);
  const area =
    old.w *
    old.h *
    baseline.regions[0].spans.reduce(
      (s, r) => s + (r.inlineEnd - r.inlineStart) * (r.blockEnd - r.blockStart),
      0,
    );
  if (
    (centreX(source) - centreX(old)) * side < 0.25 * source.w ||
    area > 0.62 * source.w * source.h
  )
    return;
  return {
    ...light,
    main: bboxToPixels(other, page.width, page.height),
    previous,
    side,
    area,
  };
}

function unresolvedClaim(
  block: TranslationBlock,
  all: readonly BlockBubbleCandidate[],
): Claim | undefined {
  if (all.length !== 1 || block.sourceDirection !== "vertical") return;
  const { ownershipPartition: p, bubbleDetection: d } = all[0];
  if (
    !p ||
    (p.ownerCount !== 2 && p.ownerCount !== 3) ||
    p.scope !== "full" ||
    p.maskOwnership ||
    !(p.gapPx > 0) ||
    !d.mask
  )
    return;
  return {
    block,
    owners: p.ownerCount,
    detection: d,
    mask: d.mask,
    source: p.ownerBox,
    gap: Math.max(3, Math.ceil(p.gapPx)),
  };
}

function unclaimedPaper(
  page: MangaPage,
  block: TranslationBlock,
  claim?: Claim,
  panels?: CaptionPanels,
  band?: Inset | false,
) {
  if (!claim) {
    const end = planCaptionEnding(page, block);
    if (end) return { ...end, block, previous: { blockId: block.id } };
    if (panels && planPanelCaption(page, block, panels))
      return { block, panels, previous: { blockId: block.id } };
  }
  if (!planCaptionInset(page, block)) return band;
  if (claim) {
    const ink = support(page, claim);
    if (ink.centre >= 0.1 || ink.part >= 0.1) return;
  }
  return { block, previous: { blockId: block.id } };
}

// A rectangular assignment can force an exterior aside into the narrowest part
// of a balloon. Actual contour ownership is stronger and is never overridden.
export function findExteriorNotes(
  page: MangaPage,
  claims: Claims,
  patches: BubbleLayoutBlockPatch[],
  eligible: (b: TranslationBlock, band?: boolean) => boolean,
  panels?: CaptionPanels,
) {
  const pairs = new Map<ComicPageDetection, Claim[]>();
  const notes: (Note | CaptionEnding | Inset)[] = [];
  for (const [block, all] of claims) {
    const claim = unresolvedClaim(block, all);
    if (all.length && !claim) continue;
    const band = !all.length && planCaptionBand(page, block);
    if (!eligible(block, Boolean(band))) continue;
    const note = unclaimedPaper(page, block, claim, panels, band);
    if (note && !patches.some((p) => p.blockId === block.id)) notes.push(note);
    if (!claim || claim.owners !== 2) continue;
    const list = pairs.get(claim.detection) ?? [];
    list.push(claim);
    pairs.set(claim.detection, list);
  }
  if (pairs.size) appendPairedNotes(page, pairs, patches, notes);
  return notes;
}

function appendPairedNotes(
  page: MangaPage,
  pairs: ReadonlyMap<ComicPageDetection, Claim[]>,
  patches: BubbleLayoutBlockPatch[],
  notes: (Note | CaptionEnding | Inset)[],
) {
  const byId = new Map(patches.map((p) => [p.blockId, p]));
  for (const pair of pairs.values()) {
    if (pair.length !== 2) continue;
    const note = pairedTarget(page, pair[0], pair[1], byId);
    if (note) notes.push(note);
  }
}

function limits(page: MangaPage, n: Note) {
  const b = n.source;
  const dx = Math.min(48, b.w * 0.25),
    inset = Math.max(3, Math.ceil(0.04 * b.w));
  // The distance transform also removes the inset at the crop boundary.
  // Reserve the rest of the shared gap only once.
  const gutter = Math.max(3, n.gap - inset);
  const l = Math.ceil(
    n.side > 0
      ? Math.max(b.x, n.main.x + n.main.w + gutter)
      : Math.max(0, b.x - dx),
  );
  const r = Math.floor(
    n.side > 0
      ? Math.min(page.width, b.x + b.w + dx)
      : Math.min(b.x + b.w, n.main.x - gutter),
  );
  return { l, r, inset };
}
function room(page: MangaPage, n: Note) {
  const b = n.source,
    { l, r, inset } = limits(page, n);
  const y = Math.max(0, Math.floor(b.y)),
    height = Math.min(page.height - y, Math.ceil(b.h)),
    width = r - l;
  const inner = Math.round(centreX(n.main));
  const seed = Math.round(b.x + b.w * (0.5 + n.side * 0.15));
  if (
    ![l, width, y, height, seed, inner, inset].every(Number.isSafeInteger) ||
    height < 16 ||
    width < 0.6 * b.w ||
    seed <= l ||
    seed >= r
  )
    return;
  if (
    inner < 0 ||
    inner >= page.width ||
    (seed - inner) * n.side <= 0 ||
    Math.abs(seed - inner) > 3 * b.w
  )
    return;
  return { x: l, y, width, height, inner, seed, inset };
}
type Cell = NonNullable<ReturnType<typeof room>>;
type Paper = Cell & { pixels: Buffer; left: number; stride: number };

function field(image: Electron.NativeImage, c: Cell): Paper | undefined {
  const left = Math.min(c.x, c.inner),
    end = Math.max(c.x + c.width, c.inner + 1),
    stride = end - left;
  const pixels = image
    .crop({ x: left, y: c.y, width: stride, height: c.height })
    .toBitmap();
  return pixels.length === stride * c.height * 4
    ? { ...c, pixels, left, stride }
    : undefined;
}

function tone(p: Paper, x: number, y: number) {
  const i = 4 * (p.stride * y + x - p.left),
    v = p.pixels;
  if (v[i + 3] !== 255) return;
  const dark = Math.max(v[i], v[i + 1], v[i + 2]);
  if (dark <= 125) return dark;
  const light = Math.min(v[i], v[i + 1], v[i + 2]);
  return light >= 235 ? light : 180;
}
// A white spot beside a caption does not prove a second writing surface.
// Require a continuous printed edge between the surviving paper regions.
function separated(p: Paper, side: number) {
  let last = Infinity,
    count = 0;
  for (let r = 0; r < p.height; r++) {
    let x = p.seed;
    while ((x - p.inner) * side > 0 && (tone(p, x, r) ?? 255) > 125) x -= side;
    if (
      x === p.inner ||
      (tone(p, p.seed, r) ?? 0) < 235 ||
      (tone(p, p.inner, r) ?? 0) < 235
    ) {
      count = 0;
      last = Infinity;
      continue;
    }
    count = Math.abs(x - last) <= Math.max(3, p.inset) ? count + 1 : 1;
    if (count >= p.height * 0.5) return true;
    last = x;
  }
  return false;
}

function trimPaperRow(line: Uint8Array, mid: number) {
  let left = mid,
    right = mid;
  while (left > 0 && line[left - 1]) left--;
  while (right < line.length && line[right]) right++;
  if (!line[mid] || right - left < line.length * 0.42) line.fill(0);
  else {
    line.fill(0, 0, left);
    line.fill(0, right);
  }
}

function paperMask(p: Paper, page: MangaPage, n: Note) {
  const { x, y, width, height, seed, inset } = p;
  const mask = new Uint8Array(width * height);
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      if (
        (tone(p, x + col, row) ?? 0) >= 235 &&
        outside(page, n, x + col + 0.5, y + row + 0.5)
      )
        mask[row * width + col] = 1;
    }
  const safe = erodeBinaryMask(mask, width, height, inset),
    mid = seed - x;
  for (let r = 0; r < height; r++) {
    const line = safe.subarray(r * width, (r + 1) * width);
    trimPaperRow(line, mid);
  }
  return safe;
}
export function measureExteriorNote(
  page: MangaPage,
  n: Note | CaptionEnding | Inset,
  image: Electron.NativeImage,
  paddingRatio?: number,
) {
  const size = image.getSize();
  if (size.width !== page.width || size.height !== page.height) return;
  if ("sample" in n) return onPlainPaper(page, n, image);
  if ("panels" in n && n.panels)
    return measurePanelCaption(page, n.block, image, n.panels, paddingRatio);
  if (!("source" in n))
    return measureCaptionInset(page, n.block, image, n.margin);
  return measurePairedNote(page, n, image, paddingRatio);
}

function measurePairedNote(
  page: MangaPage,
  n: Note,
  image: Electron.NativeImage,
  paddingRatio?: number,
) {
  const cell = room(page, n),
    layout = n.previous.bubbleLayout;
  if (!cell || !layout?.sourceImageRevision) return;
  const paper = field(image, cell);
  if (!paper || !separated(paper, n.side)) return;
  const [region] = extractPromptedMaskRegions({
    mask: paperMask(paper, page, n),
    width: cell.width,
    height: cell.height,
    cropX: cell.x,
    cropY: cell.y,
    promptBoxes: [],
    minimumArea: Math.max(n.area * 1.25, n.source.w * n.source.h * 0.5),
  });
  if (!region || region.height < n.source.h * 0.65) return;
  return buildBubbleShapeProfile({
    regions: [region],
    pageWidth: page.width,
    pageHeight: page.height,
    textBounds: n.source,
    renderDirection: "horizontal",
    sourceDirection: "vertical",
    confidence: layout.confidence,
    modelId: layout.modelId + "+exterior-note-v1",
    sourceImageRevision: layout.sourceImageRevision,
    insetPx: cell.inset,
    regionGapPx: 0,
    paddingRatio: n.block.bubbleLayoutPaddingRatio ?? paddingRatio,
  });
}

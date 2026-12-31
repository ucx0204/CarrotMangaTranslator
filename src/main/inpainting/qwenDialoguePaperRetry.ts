import {
  paperOwner,
  tryPaperSupport,
} from "../runtimeSupport/nativePrintNoise";
import { tryPaperShadow, tryLostPaperInk } from "../runtimeSupport/nativePaper";
import { measureIdeogramRubyPaper } from "./ideogramRubyPaper";
import { measureGrainDialoguePaper } from "./grainDialoguePaper";
import { measureQwenRimPaper } from "./qwenRimDialoguePaper";
import { probeCaptionRules } from "./framedDialoguePaper";
import {
  automaticQwenDialogue,
  wholeUneditedPage,
  originalQwenPage,
  type PaperSelection,
  type Reading,
  type DialogueSource as Options,
} from "./qwenAutomaticDialogue";
import type { MangaPage } from "../../shared/libraryTypes";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import { workflowRegionKey } from "../../shared/pageWorkflowPolicy";
import type { TranslationBlock } from "../../shared/textTypes";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  buildKoharuTypographyCompositeMask,
  nativeKoharuTextInstance,
  hasNativeKoharuInk,
  readWindowMaskPixel as has,
} from "./koharuTypographyMask";
import {
  bboxToPixelRect,
  resolveBlockSourceBboxInPixels,
  expandRect,
  unionRects,
  type PixelRect,
  pointInRect,
  rectsTouchOrOverlap,
} from "./maskGeometry";
import { registerBalloonEllipsis } from "./qwenBalloonEllipsis";
type Gradient = InpaintingWindowMask & { pixels: Uint8Array };
type Probe = (bounds: PixelRect, word?: PixelRect) => Gradient | undefined;

/** A distant bank can sample a balloon shadow and project grey onto intact
 * white paper. Only retry a measured gradient, before applying normal ownership
 * and unselected-text protection to the resulting patch. */
export function retryDialoguePaper(
  wide: Gradient | undefined,
  options: PaperSelection,
  block: TranslationBlock,
  word: PixelRect,
  probe: Probe,
) {
  const frameFor = (r: Rect) => expandRect(r, options.width, options.height, 8);
  const near = (inner = word) =>
    probe(frameFor(unionRects(word, inner)), inner);
  if (!wide) {
    const closest = near();
    if (closest) return closest;
    const frame = expandRect(word, options.width, options.height, 10);
    const sample = probe(frame);
    const measured = probeCaptionRules(options, block, word, sample, near);
    if (measured) return measured;
    const column = () => registerColumn(options, block, word, frame);
    const ruby = measureIdeogramRubyPaper(options, block, word, frame, column);
    if (ruby || !automaticQwenDialogue(options, block)) return ruby;
    const grain = measureGrainDialoguePaper(
      options,
      block,
      word,
      frame,
      column,
      registerDialoguePaperInk,
    );
    if (grain) return grain;
    return measureQwenRimPaper(options, block, frame, (kind) => {
      const valid =
        kind === "short"
          ? !hasNeighbor(options, block.id, frame)
          : original(options, block, word);
      return valid ? detection(options, word, frame) : undefined;
    });
  }
  const owner = retryOwner(options, block, word, wide);
  if (!owner) return wide;
  const candidate = near();
  if (
    !candidate ||
    darkenedPixels(candidate, options, word) !== 0 ||
    losesInk(wide, candidate, options)
  )
    return wide;
  return verifiedWhitePaper(wide, candidate, options, block, word, owner)
    ? candidate
    : wide;
}

function registerColumn(
  o: PaperSelection,
  b: TranslationBlock,
  word: PixelRect,
  frame: PixelRect,
) {
  if (!original(o, b, frame)) return;
  const marks = detection(o, word, frame);
  if (!marks) return;
  const scope = bboxToPixelRect(b.bbox, o.page, "center");
  const [l, t, r, bottom] = marks.box;
  return {
    box: [
      Math.max(l, scope.x),
      Math.max(t, scope.y),
      Math.min(r, scope.x + scope.w),
      Math.min(bottom, scope.y + scope.h),
    ],
    detected: (x: number, y: number) => has(marks.text, x, y),
  };
}

function retryOwner(
  options: Options,
  block: TranslationBlock,
  word: PixelRect,
  wide: Gradient,
) {
  const owner = options.sourceEraseConstraintsByBlock?.[block.id];
  if (
    !owner ||
    !options.typographySegmentation ||
    block.bubbleLayout?.origin !== "detected" ||
    block.inpaintExcluded
  )
    return;
  const grey = darkenedPixels(wide, options, word);
  if (grey < Math.max(24, 0.005 * word.w * word.h)) return;
  if (
    block.workflowOrigin?.geometryKey ===
      workflowRegionKey(options.page, block) &&
    !hasNeighbor(options, block.id, word)
  )
    return owner;
}

export function hasNeighbor({ page }: Options, id: string, word: Rect) {
  const gutter = expandRect(word, page.width, page.height, 2);
  return page.blocks.some(
    (block) =>
      block.id !== id &&
      rectsTouchOrOverlap(gutter, resolveBlockSourceBboxInPixels(block, page)),
  );
}

function verifiedWhitePaper(
  wide: Gradient,
  near: Gradient,
  options: Options,
  block: TranslationBlock,
  word: PixelRect,
  owner: InpaintingWindowMask,
) {
  const { bitmap, width } = options;
  const { bounds, pixels, data } = near;
  let dots: Uint8Array | undefined;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const t = 3 * i;
    if (Math.min(pixels[t], pixels[t + 1], pixels[t + 2]) < 248) return false;
    const x = bounds.x + (i % bounds.w);
    const y = bounds.y + Math.floor(i / bounds.w);
    if (wide.data[(y - wide.bounds.y) * wide.bounds.w + x - wide.bounds.x])
      continue;
    if (!pointInRect({ x, y }, word)) return false;
    const p = 4 * (y * width + x);
    if (Math.min(bitmap[p], bitmap[p + 1], bitmap[p + 2]) >= 240) continue;
    dots ??= confirmedDots(options, block, word, owner);
    if (!dots?.[(y - word.y) * word.w + x - word.x]) return false;
  }
  return true;
}

/** Permit only the confirmed dot train and its antialiased fringe. */
function confirmedDots(
  {
    page,
    bitmap,
    width,
    height,
    typographySegmentation: segmentation,
  }: Options,
  block: TranslationBlock,
  sourceRect: PixelRect,
  owner: InpaintingWindowMask,
) {
  if (!segmentation || !/[…⋯︙]|\.{3}/u.test(block.sourceText)) return;
  let dots: InpaintingWindowMask | undefined;
  buildKoharuTypographyCompositeMask({
    page,
    block,
    sourceRect,
    width,
    height,
    segmentation,
    ownedRegionMask: owner,
    coreDilationPx: 0,
    featherPx: 0,
    completeOutline(instance, hits) {
      if (hits.length === 1 && hits[0].label === "text")
        dots = registerBalloonEllipsis(
          bitmap,
          width,
          instance,
          sourceRect,
          owner,
          2,
        );
      return undefined;
    },
  });
  return dots?.data;
}

type Mask = InpaintingWindowMask;
type Rect = PixelRect;
type Field = Reading & {
  owner: Mask;
  text: Mask;
  peers: Mask[];
  box: number[];
};

function original(o: PaperSelection, b: TranslationBlock, r: Rect) {
  const { page } = o;
  return (
    wholeUneditedPage(o) &&
    !hasNeighbor(o, b.id, r) &&
    (!automaticQwenDialogue(o, b) || originalQwenPage(page)) &&
    b.workflowOrigin?.geometryKey === workflowRegionKey(page, b)
  );
}

// The detector can split a distant sound into two boxes that reach the
// dialogue. Both centres and all their actual ink must miss the full sample.
function distantSoundPair(
  sounds: KoharuTypographySegmentation["detections"],
  page: MangaPage,
  frame: Rect,
) {
  if (sounds.length !== 2) return false;
  return sounds.every((sound) => {
    const [l, t, r, b] = sound.box;
    return (
      !pointInRect({ x: (l + r) / 2, y: (t + b) / 2 }, frame) &&
      !hasNativeKoharuInk(sound, page, frame) &&
      hasNativeKoharuInk(sound, page)
    );
  });
}

function matchesBox(
  d: KoharuTypographySegmentation["detections"][number],
  word: Rect,
  tight?: Rect,
) {
  const { x, y, w, h } = tight ?? word;
  const [l, t, r, b] = d.box;
  const gaps = [x - l, y - t, r - x - w, b - y - h];
  if (tight && (d.score < 0.9 || Math.min(...gaps) < 0)) return false;
  return d.score >= 0.6 && Math.max(...gaps.map(Math.abs)) <= 16;
}
export function detection(o: Options, word: Rect, frame: Rect, tight?: Rect) {
  const { page, width, height, typographySegmentation: sg } = o;
  if (!sg || sg.imageWidth !== width || sg.imageHeight !== height) return;
  const hits = sg.detections.filter(
    ({ box: [x, y, r, t] }) =>
      x < word.x + word.w + 3 &&
      r > word.x - 3 &&
      y < word.y + word.h + 3 &&
      t > word.y - 3,
  );
  const types = hits.filter((d) => d.label === "text");
  if (types.length !== 1 || !matchesBox(types[0], word, tight)) return;
  const text = nativeKoharuTextInstance(types[0], page);
  if (!text) return;
  const peers: Mask[] = [];
  const sounds = hits.filter((d) => d.label === "onomatopoeia");
  if (sounds.length > 1) {
    if (!distantSoundPair(sounds, page, frame)) return;
    return { text, peers, box: types[0].box };
  }
  for (const d of sounds) {
    const [x, y, right, end] = d.box;
    const sound = nativeKoharuTextInstance(
      {
        ...d,
        box: [
          Math.max(word.x - 8, x),
          Math.max(word.y - 8, y),
          Math.min(word.x + word.w + 8, right),
          Math.min(word.y + word.h + 8, end),
        ],
      },
      page,
      "onomatopoeia",
    );
    if (!sound) return;
    peers.push(sound);
  }
  return { text, peers, box: types[0].box };
}

function corroborated(
  { text, word: r, bitmap, width, sample: { ink, bounds: b } }: Field,
  threshold: number,
) {
  let dark = 0,
    detected = 0;
  for (let y = r.y; y < r.y + r.h; y++) {
    let i = (y - b.y) * b.w + r.x - b.x,
      p = 4 * (y * width + r.x);
    for (let x = r.x; x < r.x + r.w; x++, i++, p += 4) {
      if (!ink[i] || bitmap[p + 1] >= 150) continue;
      dark++;
      detected += has(text, x, y);
    }
  }
  return detected >= threshold * dark;
}
// Keep the entire transform cell and a three-pixel gutter inside this
// dialogue's original write constraints. No neighboring owner can contribute.
function owned(s: Field, x: number, y: number) {
  const gutter = 3,
    span = 8 + 2 * gutter;
  for (let j = 0; j < span * span; j++) {
    const u = x - gutter + (j % span),
      v = y - gutter + Math.floor(j / span);
    if (!has(s.owner, u, v)) return false;
    for (const peer of s.peers) if (has(peer, u, v)) return false;
  }
  return true;
}
function near(
  { sample: { bounds: b, ink }, bitmap, width, text }: Field,
  x: number,
  y: number,
) {
  for (let v = y - 8; v <= y + 8; v++) {
    let i = (v - b.y) * b.w + x - 8 - b.x,
      t = 4 * (v * width + x - 8);
    for (let u = x - 8; u <= x + 8; u++, i++, t += 4) {
      if (ink[i] && bitmap[t + 1] < 140 && has(text, u, v)) return true;
    }
  }
  return false;
}

/** Bind a fresh automatic reading to a single native instance. Keep the
 * original text and peer ownership tests together for the whole repair. */
export function registerDialoguePaperInk(
  o: PaperSelection,
  b: TranslationBlock,
  raw: Reading,
  tight?: Rect,
) {
  if (!original(o, b, raw.word)) return;
  const marks = detection(o, raw.word, raw.sample.bounds, tight);
  const owners = o.sourceEraseConstraintsByBlock;
  if (!marks || !owners) return;
  const owner = owners[b.id];
  if (!owner) return;
  marks.peers.push(
    ...Object.keys(owners)
      .filter((id) => id !== b.id)
      .map((id) => owners[id]),
  );
  const field = { ...raw, ...marks, owner };
  const approved =
    tryPaperSupport(field, !!tight) ?? corroborated(field, tight ? 0.93 : 0.8);
  if (!approved) return;
  return {
    box: field.box,
    detected: (x: number, y: number) =>
      b.textRole !== "sound" && has(field.text, x, y),
    owns: paperOwner(field, owned),
    near: (x: number, y: number) => near(field, x, y),
  };
}

export function darkenedPixels(
  { bounds, pixels }: Gradient,
  { bitmap, width }: Pick<Options, "bitmap" | "width">,
  word: PixelRect,
) {
  const native = tryPaperShadow(bitmap, width, bounds, pixels, word);
  if (native !== undefined) return native;
  let white = 0,
    grey = 0;
  for (let y = word.y; y < word.y + word.h; y++) {
    let at = 4 * (y * width + word.x);
    let i = 3 * ((y - bounds.y) * bounds.w + word.x - bounds.x);
    for (let x = 0; x < word.w; x++, at += 4, i += 3) {
      if (bitmap[at + 3] !== 255) return -1;
      if (Math.min(bitmap[at], bitmap[at + 1], bitmap[at + 2]) < 248) continue;
      white++;
      if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 236) grey++;
    }
  }
  return white > 0.5 * word.w * word.h ? grey : -1;
}

export function losesInk(
  wide: InpaintingWindowMask,
  near: InpaintingWindowMask,
  { bitmap, width }: Pick<Options, "bitmap" | "width">,
) {
  const native = tryLostPaperInk(bitmap, width, wide, near);
  if (native !== undefined) return native;
  return wide.data.some((on, i) => {
    if (!on) return false;
    const x = wide.bounds.x + (i % wide.bounds.w);
    const y = wide.bounds.y + Math.floor(i / wide.bounds.w);
    if (has(near, x, y)) return false;
    const p = 4 * (y * width + x);
    return Math.min(bitmap[p], bitmap[p + 1], bitmap[p + 2]) < 245;
  });
}

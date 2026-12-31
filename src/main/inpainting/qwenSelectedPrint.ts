import { recoverCaptionEdge } from "./qwenVerticalCaptionStock";
import {
  measureLargeSoundInk,
  measuredSoundKeyline,
  visibleSoundKeyline,
} from "./qwenHollowSound";
import { measureSelectedCaption } from "./qwenCaptionStock";
import {
  recoverQwenFolio,
  recoverQwenIsolatedMark,
} from "./qwenPrintedKeyline";
import { enclosedParts, measureSmallSelectedSound } from "./qwenSmallSound";
import { measureSelectedSignType } from "./qwenSignType";
import { recoverQwenDisplayMask } from "./qwenUndetectedDisplay";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import { expandRect, mergeMaskIntoPage, type PixelRect } from "./maskGeometry";
import { nativeLuminance } from "./qwenOutlinedLettering";
import { printMaskGrid } from "./qwenPrintedPigment";
import {
  intersectWindowMask,
  projectWindowMask,
} from "./bubbleLayoutConstraintMask";
import { unionWindowMasks } from "./koharuTypographyMask";

/** Measure the selected print on the original when the local detector
 * supplies no instance. Prefer the specific reading and stock evidence. */
export function recoverUndetectedPrint(
  bitmap: Buffer,
  options: Parameters<typeof measureSelectedCaption>[1],
  reading: string,
) {
  const rect = options.sourceRect;
  return (
    measureSelectedSignType(bitmap, options.width, rect, reading) ??
    measureSmallSelectedSound(bitmap, options, rect, reading) ??
    measureSelectedCaption(bitmap, options) ??
    recoverQwenFolio(bitmap, options, rect, reading) ??
    recoverQwenDisplayMask(bitmap, options, rect) ??
    recoverQwenIsolatedMark(bitmap, options, rect)
  );
}

/** The OCR box may include a last handwritten column beyond the detector
 * mask. Complete touching, equally inked letters on that edge of the selection. */
export function completeSelectedCaptionColumn(
  bitmap: Buffer,
  size: { width: number; height: number },
  selection: PixelRect,
  instance: InpaintingWindowMask,
) {
  if (selection.w < 36 || selection.h < 1.15 * selection.w) return;
  const inset = instance.bounds.x - selection.x;
  if (inset < Math.max(5, 0.045 * selection.w) || inset > 0.32 * selection.w)
    return;
  const bounds = expandRect(selection, size.width, size.height, 12);
  const gray = nativeLuminance(bitmap, size.width, bounds);
  const raw = projectWindowMask(instance, bounds);
  return recoverCaptionEdge(gray, raw, bounds, selection, instance.bounds.x);
}

/** Large vertical sound lettering can cover hair and clothing. The separate
 * printed strokes have matching white keylines visible against that artwork. */
export function measureLargeOutlinedSound(
  bitmap: Buffer,
  page: { width: number; height: number },
  rect: PixelRect,
  text: string,
) {
  if (!/^[ぁ-ゖァ-ヺー]{2,7}$/u.test(text)) return;
  if (
    rect.w < 72 ||
    rect.h < 155 ||
    rect.h < 1.15 * rect.w ||
    rect.w * rect.h > 220_000
  )
    return;
  const bounds = expandRect(rect, page.width, page.height, 16);
  const gray = nativeLuminance(bitmap, page.width, bounds);
  const local = { ...rect, x: rect.x - bounds.x, y: rect.y - bounds.y };
  const kinds = ["hollow", "solid"] as const;
  for (const kind of kinds) {
    const mask = measureLargeSoundInk(kind, gray, bounds, local, text.length);
    if (!mask) continue;
    const distance = printMaskGrid(bounds.w, bounds.h).distance(mask);
    const radius = measuredSoundKeyline(gray, distance, bounds);
    if (radius) {
      const data = Uint8Array.from(distance, (v) => Number(v <= radius));
      return {
        bounds,
        data,
        compositeOutline: visibleSoundKeyline(gray, bounds, data),
        soundReading: text,
        measuredSoundOutline: true,
      };
    }
  }
}

type Part = ReturnType<typeof enclosedParts>[number];
type Mark = Part & { owned: number };
type Field = { gray: Uint8Array; bounds: PixelRect; rect: PixelRect };

/** A vertical effect may have an incomplete dakuten or a missing last stroke
 * of small tsu. Require the companion strokes in the actual selection and a
 * separate white keyline around each member before extending the mask. */
export function completeKeylinedKana(
  bitmap: Buffer,
  size: { width: number; height: number },
  rect: PixelRect,
  selected: InpaintingWindowMask,
  reading: string,
  constraint?: InpaintingWindowMask | null,
) {
  if (
    !/^[\p{Script=Katakana}]{1,4}ッ$/u.test(reading) ||
    rect.h < 145 ||
    rect.h > 550 ||
    rect.w < 45 ||
    rect.w > 335 ||
    rect.h < 1.23 * rect.w
  )
    return;
  const bounds = expandRect(rect, size.width, size.height, 12);
  const field = {
    bounds,
    rect,
    gray: nativeLuminance(bitmap, size.width, bounds),
  };
  const strokes = enclosedParts(field, 130, false, -2);
  const parts = strokes
    .filter(
      ({ rect: r, area }) =>
        r.h >= 0.052 * rect.h &&
        r.h <= 0.32 * rect.h &&
        r.w >= 4 &&
        r.w <= r.h &&
        area >= 0.16 * r.w * r.h,
    )
    .map((p) => ({ ...p, owned: ownership(p, selected, bounds) }));
  const tail = terminalStroke(field, parts);
  const missing = [tail?.[2]];
  if (reading[0].normalize("NFD").endsWith("\u3099"))
    missing.push(missingAccent(field, parts));
  const additions = missing.filter((p): p is Mark => Boolean(p));
  if (!additions.length) return;
  const supplement = paddedPrintFaces(bounds, additions, 6);
  const word = registeredKanaWord(field, reading, tail, strokes, selected);
  const registered =
    word && constraint
      ? intersectWindowMask(word, unionWindowMasks(constraint, supplement))
      : word;
  return { ...supplement, registered };
}

/** A voiced syllable, small yo, and small tsu form three separate rows. The
 * middle character has three matching crossbars. Their measured faces, together
 * with the terminal triplet, distinguish the ink from an overlapping panel. */
function contractedKanaFaces(
  parts: Part[],
  field: Field,
  confirmed: (p: Part) => boolean,
) {
  const { bounds, rect } = field;
  const heads = parts.filter(
    ({ rect: r, area }) =>
      r.h >= 0.46 * rect.h &&
      r.h <= 0.72 * rect.h &&
      r.w >= 0.52 * rect.w &&
      r.w <= 0.99 * rect.w &&
      r.y + bounds.y <= rect.y + 0.14 * rect.h &&
      area > 0.12 * r.w * r.h &&
      area < 0.47 * r.w * r.h,
  );
  if (heads.length !== 1) return;
  const head = heads[0].rect;
  const middle = parts.filter(
    (p) =>
      p.rect.y >= head.y + 0.72 * head.h &&
      p.rect.y <= head.y + 1.16 * head.h &&
      p.rect.h >= 0.11 * rect.h &&
      p.rect.h <= 0.25 * rect.h &&
      p.rect.w >= 0.17 * rect.w &&
      p.rect.w <= 0.45 * rect.w &&
      threeCrossbars(p),
  );
  const accents = parts.filter(
    ({ rect: r }) =>
      r.x >= head.x + 0.72 * head.w &&
      r.x <= head.x + 1.17 * head.w &&
      r.y >= head.y - 0.12 * head.h &&
      r.y <= head.y + 0.26 * head.h &&
      r.h >= 0.36 * head.h &&
      r.h <= 0.69 * head.h &&
      r.w >= 0.16 * r.h &&
      r.w <= 0.66 * r.h,
  );
  if (middle.length !== 1 || accents.length < 1 || accents.length > 2) return;
  const faces = [...heads, ...accents, ...middle];
  if (faces.every(confirmed)) return faces;
}

function threeCrossbars(p: Part) {
  const { w, h } = p.rect;
  return [0.35, 0.5, 0.6].every((fraction) => {
    let starts = 0,
      on = false,
      filled = 0;
    const x = Math.floor(w * fraction);
    for (let y = 0; y < h; y++) {
      const next = Boolean(p.data[y * w + x]);
      if (next && !on) starts++;
      if (next) filled++;
      on = next;
    }
    return starts === 3 && filled >= 0.21 * h && filled <= 0.66 * h;
  });
}

function registeredKanaWord(
  field: Field,
  reading: string,
  tail: ReturnType<typeof terminalStroke>,
  strokes: Part[],
  selected: InpaintingWindowMask,
) {
  if (!tail || !/^.\u3099ョッ$/u.test(reading.normalize("NFD"))) return;
  const faces = contractedKanaFaces(
    strokes,
    field,
    (p) =>
      ownership(p, selected, field.bounds) >= 0.82 && outlined(field, p, 0),
  );
  if (faces) return paddedPrintFaces(field.bounds, [...faces, ...tail], 7.25);
}

function paddedPrintFaces(bounds: PixelRect, parts: Part[], radius: number) {
  const ink = new Uint8Array(bounds.w * bounds.h);
  for (const p of parts) mergeMaskIntoPage(ink, bounds.w, p.rect, p.data);
  return {
    bounds,
    data: Uint8Array.from(
      printMaskGrid(bounds.w, bounds.h).distance(ink),
      (d) => Number(d <= radius),
    ),
  };
}

function ownership(p: Part, mask: InpaintingWindowMask, bounds: PixelRect) {
  const left = bounds.x + p.rect.x - mask.bounds.x,
    top = bounds.y + p.rect.y - mask.bounds.y;
  let hits = 0;
  p.data.forEach((v, i) => {
    if (!v) return;
    const x = left + (i % p.rect.w),
      y = top + Math.floor(i / p.rect.w);
    if (x >= 0 && x < mask.bounds.w && y >= 0 && y < mask.bounds.h)
      hits += Number(Boolean(mask.data[y * mask.bounds.w + x]));
  });
  return hits / p.area;
}

function outlined({ gray, bounds }: Field, p: Part, minimumInk = 0.08) {
  const view = expandRect(p.rect, bounds.w, bounds.h, 9);
  const core = new Uint8Array(view.w * view.h);
  mergeMaskIntoPage(
    core,
    view.w,
    { ...p.rect, x: p.rect.x - view.x, y: p.rect.y - view.y },
    p.data,
  );
  const distance = printMaskGrid(view.w, view.h).distance(core);
  let ring = 0,
    white = 0,
    far = 0,
    ink = 0;
  for (let i = 0; i < distance.length; i++) {
    const v =
      gray[
        (view.y + Math.floor(i / view.w)) * bounds.w + view.x + (i % view.w)
      ];
    if (distance[i] >= 2 && distance[i] <= 3.6) {
      ring++;
      white += Number(v >= 215);
    }
    if (distance[i] >= 5 && distance[i] <= 8) {
      far++;
      ink += Number(v < 175);
    }
  }
  return ring >= 32 && white / ring >= 0.83 && ink / far >= minimumInk;
}

function missingAccent(field: Field, parts: Mark[]) {
  const { bounds, rect } = field;
  const upper = parts.filter(
    ({ rect: p }) =>
      p.y + bounds.y <= rect.y + 0.14 * rect.h &&
      p.x + bounds.x >= rect.x + 0.36 * rect.w &&
      p.h >= 0.115 * rect.h &&
      p.w <= 0.79 * p.h,
  );
  const targets = upper.filter(
    (b) =>
      b.owned < 0.53 &&
      upper.some(
        (a) =>
          a.owned >= 0.8 && pairedAccent(a.rect, b.rect) && outlined(field, a),
      ),
  );
  if (targets.length === 1 && outlined(field, targets[0])) return targets[0];
}

function pairedAccent(a: PixelRect, b: PixelRect) {
  const gap = b.x - a.x - a.w,
    em = a.h;
  return (
    gap >= 0 &&
    gap <= 0.42 * em &&
    b.h >= 0.78 * em &&
    b.h <= 1.25 * em &&
    Math.abs(a.y - b.y) <= 0.2 * em &&
    Math.abs(a.y + em - b.y - b.h) <= 0.22 * em &&
    b.w >= 0.28 * a.w &&
    b.w <= 1.38 * a.w
  );
}

function terminalStroke(field: Field, parts: Mark[]) {
  const { rect, bounds } = field;
  const low = parts.filter(
    ({ rect: p }) => p.y + bounds.y >= rect.y + 0.66 * rect.h,
  );
  const taps = low.filter(
    ({ rect: p, owned }) =>
      owned >= 0.78 &&
      p.w <= 0.61 * p.h &&
      p.h <= 0.16 * rect.h &&
      p.w >= 0.18 * p.h,
  );
  const pairs = taps.flatMap((a) =>
    taps.filter((b) => pairedTaps(a.rect, b.rect)).map((b) => [a, b]),
  );
  if (pairs.length !== 1) return;
  const [a, b] = pairs[0];
  const targets = low.filter(
    (p) => p.owned < 0.53 && followsTaps(b.rect, p.rect) && risesRight(p),
  );
  if (
    targets.length === 1 &&
    [a, b, targets[0]].every((p) => outlined(field, p))
  )
    return [a, b, targets[0]] as const;
}

function pairedTaps(a: PixelRect, b: PixelRect) {
  const gap = b.x - a.x - a.w;
  return (
    gap >= 0 &&
    gap <= 1.7 * a.w &&
    Math.abs(a.y - b.y) <= 0.25 * a.h &&
    b.h >= 0.73 * a.h &&
    b.h <= 1.31 * a.h &&
    b.w >= 0.62 * a.w &&
    b.w <= 1.55 * a.w
  );
}

function followsTaps(b: PixelRect, t: PixelRect) {
  return (
    t.h >= 1.16 * b.h &&
    t.h <= 2.35 * b.h &&
    t.w >= 0.46 * t.h &&
    t.w <= 1.2 * t.h &&
    t.x >= b.x - 0.8 * b.w &&
    t.x <= b.x + 1.7 * b.w &&
    t.y >= b.y + 0.12 * b.h &&
    t.y <= b.y + 0.9 * b.h
  );
}

function risesRight(p: Part) {
  const { w, h } = p.rect;
  let top = 0,
    bottom = 0,
    nt = 0,
    nb = 0;
  for (let i = 0; i < p.data.length; i++) {
    if (!p.data[i]) continue;
    const row = Math.floor(i / w);
    if (row < 0.27 * h) {
      top += i % w;
      nt++;
    } else if (row >= 0.73 * h) {
      bottom += i % w;
      nb++;
    }
  }
  return top / nt - bottom / nb >= 0.4 * w;
}

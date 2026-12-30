import { adjoiningPanel, panelShoulder } from "./balloonPanelShoulder";
import { traceBalloonPen } from "./balloonPenProfile";
import type { TranslationBlock } from "../../shared/textTypes";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  expandRect,
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect as Rect,
} from "./maskGeometry";
import { freshAutomaticReading } from "./sharedBalloonPaper";
import { detectedPieces } from "./crossingDialogueInk";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel as read,
} from "./koharuTypographyMask";
import { neutralCrop } from "./neutralBitmap";
import { cropBitmapFromPage } from "./imageRaster";
import { distanceToMask } from "./pageMaskComposite";
import { contourEnds, contourArc, type Endpoint } from "./dialogueContourTrace";
import { paperColor } from "./flatDialoguePaper";

type Input = Parameters<typeof freshAutomaticReading>[0];
type Arc = NonNullable<ReturnType<typeof contourArc>>;
function observed(o: Input, word: Rect, corner?: Rect) {
  const s = o.typographySegmentation;
  if (!s || s.imageWidth !== o.width || s.imageHeight !== o.height) return;
  const region = expandRect(word, o.width, o.height, 5);
  const hits = s.detections.filter(
    ({ box: [x, y, r, b], label }) =>
      ["text", "onomatopoeia", "bubble"].includes(label) &&
      !(
        corner &&
        label === "text" &&
        Math.max(
          Math.abs(x - corner.x),
          Math.abs(y - corner.y),
          Math.abs(r - corner.x - corner.w),
          Math.abs(b - corner.y - corner.h),
        ) < 6
      ) &&
      rectsTouchOrOverlap(region, { x, y, w: r - x, h: b - y }),
  );
  const letter = hits.find((t) => t.label === "text"),
    surface = hits.find((t) => t.label === "bubble");
  if (
    hits.length !== 2 ||
    !letter ||
    !surface ||
    !(letter.score >= 0.25) ||
    !(surface.score >= 0.74)
  )
    return;
  const [x, y, r, b] = letter.box;
  const d = [x - word.x, y - word.y, r - word.x - word.w, b - word.y - word.h];
  if (!d.every((v) => Math.abs(v) <= 6)) return;
  const print = nativeKoharuTextInstance(letter, o.page),
    balloon = nativeKoharuTextInstance(surface, o.page, "bubble");
  if (print && balloon) return { print, balloon };
}
function mostlyOutside(mask: Mask, r: Rect) {
  const { x, y, w, h } = r;
  let inside = 0;
  for (let v = 0; v < 10; v++)
    for (let u = 0; u < 5; u++)
      inside += read(
        mask,
        x + Math.floor((w * (u + 0.5)) / 5),
        y + Math.floor((h * (v + 0.5)) / 10),
      );
  return inside > 0 && inside < 32;
}
function upright(b: TranslationBlock, word: Rect, em?: number): em is number {
  return (
    b.sourceDirection === "vertical" &&
    !!em &&
    em >= 12 &&
    em <= 52 &&
    word.w >= 20 &&
    word.w <= 107 &&
    word.h >= 1.5 * word.w &&
    word.h <= 260 &&
    /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]{2}/u.test(
      b.sourceText,
    )
  );
}
function freshOwner(o: Input, b: TranslationBlock, word: Rect) {
  const owner = o.sourceEraseConstraintsByBlock?.[b.id];
  if (
    !owner ||
    !mostlyOutside(owner, word) ||
    owner.outlinedReading ||
    owner.clippedReading ||
    owner.splitReading ||
    owner.captionPaper ||
    o.typographySegmentation?.contextualText?.has(b.id) ||
    !freshAutomaticReading(o, b, word)
  )
    return;

  return owner;
}
function shared(o: Input, q: TranslationBlock, id: string) {
  return o.sharedInpaintGroupIdsByBlock?.[q.id]?.includes(id);
}
function coveredCorner(
  o: Input,
  q: TranslationBlock,
  id: string,
  word: Rect,
  rect: Rect,
) {
  const w =
      Math.min(rect.x + rect.w, word.x + word.w) - Math.max(rect.x, word.x),
    h = Math.min(rect.y + rect.h, word.y + word.h) - Math.max(rect.y, word.y);
  return (
    w <= 0.28 * word.w &&
    h <= 0.16 * word.h &&
    o.sourceEraseConstraintsByBlock?.[q.id] &&
    shared(o, q, id) &&
    freshAutomaticReading(o, q, rect)
  );
}
function neighbours(o: Input, b: TranslationBlock, word: Rect, id: string) {
  const peers: Rect[] = [],
    others: Mask[] = [];
  let linked = false;
  const panel = adjoiningPanel(o.typographySegmentation, word);
  let corner: Rect | undefined;
  for (const q of o.page.blocks) {
    if (q.id === b.id) continue;
    const other = o.sourceEraseConstraintsByBlock?.[q.id],
      rect = sourceBox(q, o.page);
    if (rectsTouchOrOverlap(rect, word)) {
      if (!panel || corner || !coveredCorner(o, q, id, word, rect)) return;
      corner = rect;
    }
    peers.push(rect);
    if (!other) continue;
    if (rectsTouchOrOverlap(other.bounds, word)) others.push(other);
    if (shared(o, q, id)) linked = true;
  }
  if (linked) return { peers, others, panel, corner };
}

function eligible(o: Input, b: TranslationBlock, word: Rect) {
  const group = o.sharedInpaintGroupIdsByBlock?.[b.id],
    em = b.sourceFontFacePx;
  if (group?.length !== 1 || !upright(b, word, em)) return;
  const owner = freshOwner(o, b, word);
  if (!owner) return;
  const margins = neighbours(o, b, word, group[0]);
  if (margins) return { ...margins, em, owner };
}
function stamped(o: Input, b: TranslationBlock, word: Rect) {
  const joint = eligible(o, b, word);
  if (!joint) return;
  const stamp = observed(o, word, joint.corner);
  if (!stamp) return;
  const { bitmap, page } = o,
    { owner, peers, others, em } = joint;
  const bounds = expandRect(word, o.width, o.height, Math.ceil(1.8 * em));
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const paper = paperColor({
    original: bitmap,
    stride: o.width,
    bounds,
    word,
    maxChroma: 0,
  });
  if (!paper?.every((v) => v === 255)) return;
  const face = detectedPieces(
    { word, page, bitmap, reading: b.sourceText, owner, peers },
    stamp.print,
    bounds,
  );
  if (!face) return;
  const size = { width: bounds.w, height: bounds.h };
  const local = { ...word, x: word.x - bounds.x, y: word.y - bounds.y };
  return {
    ...stamp,
    panel: joint.panel,
    corner: joint.corner,
    gray,
    bounds,
    owner,
    others,
    data: face.data,
    local,
    em,
    size,
  };
}
type Field = NonNullable<ReturnType<typeof stamped>>;
function unclipped(dark: number, match: number, inside: number, ring: number) {
  return (
    dark > 125 &&
    match >= 0.925 * dark &&
    inside >= 0.02 * dark &&
    inside <= 0.48 * dark &&
    ring > 0.36 * dark
  );
}
function confirmed(t: Field) {
  const { gray, data, bounds: r } = t;
  const ink = data.map((v, i) => Number(v && gray[i] < 130));
  const gap = distanceToMask(ink, r.w, r.h);
  let specks = 0,
    ring = 0,
    dark = 0,
    match = 0,
    inside = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w);
    if (
      !pointInRect({ x: x - r.x, y: y - r.y }, t.local) ||
      t.others.some((m) => read(m, x, y))
    )
      return;
    if (ink[i]) {
      dark++;
      match += read(t.print, x, y);
      inside += read(t.owner, x, y);
    }
    if (gap[i] > 1.5 && gray[i] < 175) return;
    if (gap[i] > 2) {
      if (gray[i] < 220) return;
      specks += Number(gray[i] < 238);
      ring++;
    }
  }
  if (specks > (t.panel ? 0.055 : 0) * ring) return;
  return unclipped(dark, match, inside, ring);
}

function letterCoverage(t: Field, n: number, hits: number, selected: number) {
  return (
    hits > 0.25 * n || (!!t.panel && hits > 0.15 * n && selected > 0.76 * n)
  );
}
function support(t: Field, arc: Arc, gap: Float32Array) {
  const { bounds: r } = t,
    offset = Math.min(1.7 * t.em, t.local.w * 0.5);
  let a = 0,
    b = 0,
    hits = 0,
    selected = 0;
  for (const p of arc.points) {
    const x = Math.round(p.x),
      y = Math.round(p.y);
    if (!pointInRect({ x, y }, t.local) || gap[y * r.w + x] > 6) return false;
    if (
      t.gray[y * r.w + x] < 195 &&
      !t.data[y * r.w + x] &&
      Math.min(
        Math.hypot(x - arc.p.x, y - arc.p.y),
        Math.hypot(x - arc.q.x, y - arc.q.y),
      ) > 4
    )
      return false;
    const k = (d: number) =>
      read(
        t.balloon,
        r.x + Math.round(p.x - arc.dy * d),
        r.y + Math.round(p.y + arc.dx * d),
      );
    a += k(offset);
    b += k(-offset);
    hits += read(t.print, x + r.x, y + r.y);
    selected += t.data[y * r.w + x];
  }
  const n = arc.points.length;
  return (
    Math.max(a, b) > 0.89 * n &&
    Math.min(a, b) < 0.1 * n &&
    letterCoverage(t, n, hits, selected) &&
    selected > 0.48 * n
  );
}
function paired(t: Field, p: Endpoint, q: Endpoint, gap: Float32Array) {
  const dist = Math.hypot(p.x - q.x, p.y - q.y);
  if (
    dist < 1.35 * t.em ||
    dist > 5 * t.em ||
    Math.min(p.width, q.width) < 0.82 * Math.max(p.width, q.width)
  )
    return;
  const arc = contourArc(p, q, dist);
  if (arc && support(t, arc, gap)) return arc;
}
function findGap(source: Field, o: Input) {
  const tips = exposedEnds(source, o);
  if (tips.length === 1 && source.panel && confirmed(source))
    return atPanel(source, tips[0]);
  if (source.corner || tips.length < 2 || tips.length > 10) return;
  const t = { ...source, panel: undefined };
  if (!confirmed(t)) return;
  return matchingPair(t, tips);
}
function exposedEnds(t: Field, o: Input) {
  const { size, local, em } = t;
  const crop = cropBitmapFromPage(o.bitmap, o.width, t.bounds);
  for (let i = 0; i < t.data.length; i++)
    if (t.data[i]) crop.fill(255, 4 * i, 4 * i + 3);
  return contourEnds(crop, size, local, em).filter(
    (p) =>
      p.length >= 10 &&
      p.noise < 0.15 &&
      p.width >= 1.2 &&
      p.width <= 5.5 &&
      p.shade < 60,
  );
}
function matchingPair(t: Field, tips: Endpoint[]) {
  const gap = distanceToMask(t.data, t.size.width, t.size.height);
  let chosen;
  for (const [i, p] of tips.entries())
    for (const q of tips.slice(i + 1)) {
      const arc = paired(t, p, q, gap);
      if (!arc) continue;
      if (chosen) return;
      chosen = arc;
    }
  if (chosen) return { t, arc: chosen, sample: traceBalloonPen(t, chosen) };
}
function atPanel(t: Field, p: Endpoint) {
  const q = panelShoulder(t, p);
  if (!q) return;
  const gap = distanceToMask(t.data, t.size.width, t.size.height);
  const arc = paired(t, p, q.tip, gap);
  if (!arc) return;
  const path = contourArc(p, q.arm, Math.hypot(p.x - q.arm.x, p.y - q.arm.y));
  const brush = path && traceBalloonPen({ ...t, gray: q.gray }, path);
  if (brush)
    return { t, arc, sample: (i: number) => (q.permits(i) ? brush(i) : 255) };
}

function draw({ t, arc, sample }: NonNullable<ReturnType<typeof findGap>>) {
  if (!sample) return;
  const { bounds: r, local: l } = t,
    data = t.data.slice();
  const pixels = new Uint8Array(3 * data.length).fill(255);
  for (let j = 0; j < l.w * l.h; j++) {
    const x = l.x + (j % l.w),
      y = l.y + Math.floor(j / l.w),
      i = y * r.w + x,
      shade = sample(i);
    if (shade >= 255) continue;
    if (t.corner && pointInRect({ x: x + r.x, y: y + r.y }, t.corner)) return;
    if (!data[i]) {
      if (t.gray[i] <= shade) continue;
      if (t.others.some((m) => read(m, r.x + x, r.y + y))) return;
      if (
        t.gray[i] < (t.panel ? 220 : 235) &&
        Math.min(
          Math.hypot(x - arc.p.x, y - arc.p.y),
          Math.hypot(x - arc.q.x, y - arc.q.y),
        ) > 7
      )
        return;
    }
    data[i] = 1;
    pixels.fill(shade, 3 * i, 3 * i + 3);
  }
  return { data, bounds: r, pixels };
}
// A selected aside can sit mostly outside its detected balloon. Keep its
// detector and partition separate: require independently traced, white-rimmed
// glyphs and a single uninterrupted pen supported on both sides of the gap.
export function overhangingDialoguePaper(o: Input, b: TranslationBlock) {
  if (
    !o.sharedInpaintGroupIdsByBlock ||
    o.width !== o.page.width ||
    o.height !== o.page.height
  )
    return;
  const word = sourceBox(b, o.page);
  if (
    Math.min(
      word.x,
      word.y,
      o.width - word.x - word.w,
      o.height - word.y - word.h,
    ) < 8
  )
    return;
  const t = stamped(o, b, word);
  if (!t) return;
  const arc = findGap(t, o);
  if (arc) return draw(arc);
}

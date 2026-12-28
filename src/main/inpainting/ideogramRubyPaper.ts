import {
  automaticQwenDialogue,
  type DialogueSelection,
} from "./qwenAutomaticDialogue";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import type { TranslationBlock } from "../../shared/textTypes";
import type { PixelRect as Rect } from "./maskGeometry";
import { measurePaperInk } from "./flatDialoguePaper";

type Part = ReturnType<typeof measurePaperInk>["parts"][number];
type Raster = { bitmap: Buffer; width: number };
type PaperSelection = Raster &
  DialogueSelection & {
    typographySegmentation?: KoharuTypographySegmentation;
    sourceEraseConstraintsByBlock?: Readonly<Record<string, { bounds: Rect }>>;
  };
type Reading = {
  box: readonly number[];
  detected: (x: number, y: number) => number;
};
type Column = Reading & {
  word: Rect;
  frame: Rect;
  tone: Uint8Array;
  pitch: number;
  reading: string[];
};

function fullDialoguePage(o: PaperSelection, b: TranslationBlock) {
  return (
    o.conditionOnTypography &&
    o.mode === "flux-region" &&
    o.blockId === undefined &&
    !o.excludedBlockIds?.length &&
    !o.page.soundEffectReview?.regions.length &&
    !o.page.soundEffectReview?.manualRegions?.length &&
    unassignedDialogue(b, o)
  );
}

function unassignedDialogue(b: TranslationBlock, o: PaperSelection) {
  return (
    b.textRole === "ordinary" &&
    !b.bubbleLayout &&
    !b.generatedLettering &&
    !b.rotationDeg &&
    !o.bubbleLayoutConstraintBlockIds?.includes(b.id) &&
    !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length &&
    !o.typographySegmentation?.contextualText?.has(b.id)
  );
}

function meetsConfidence(value: number | undefined, minimum = 0.75) {
  return value !== undefined && value >= minimum && value <= 1;
}

function isolatedText(o: PaperSelection, b: TranslationBlock, r: Rect) {
  const x1 = r.x + r.w,
    y1 = r.y + r.h;
  const touch = (x: number, y: number, e: number, f: number) =>
    x < x1 && y < y1 && e > r.x && f > r.y;
  const owners = o.sourceEraseConstraintsByBlock ?? {};
  if (
    owners[b.id] ||
    Object.values(owners).some(({ bounds: p }) =>
      touch(p.x, p.y, p.x + p.w, p.y + p.h),
    )
  )
    return false;
  const near = o.typographySegmentation?.detections.filter(
    (d) => d.label !== "panel" && touch(...d.box),
  );
  return (
    near?.length === 1 &&
    near[0].label === "text" &&
    meetsConfidence(near[0].score)
  );
}

function measuredColumn(b: TranslationBlock, word: Rect) {
  if (
    b.sourceDirection !== "vertical" ||
    !meetsConfidence(b.sourceFontSizeConfidence, 0.65) ||
    !meetsConfidence(b.confidence)
  )
    return;
  const reading = b.sourceText.trim();
  if (
    !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{4,20}$/u.test(
      reading,
    )
  )
    return;
  const letters = Array.from(reading);
  const pitch = word.h / letters.length,
    em = b.sourceFontFacePx ?? 0;
  if (
    pitch < 16 ||
    pitch > 72 ||
    word.w < 1.4 * pitch ||
    word.w > 2.2 * pitch ||
    !Number.isFinite(em) ||
    Math.abs(em - pitch) > 0.2 * pitch
  )
    return;
  return { pitch, reading: letters };
}

function opaqueGray(o: Raster, r: Rect) {
  const out = new Uint8Array(r.w * r.h);
  for (let i = 0; i < out.length; i++) {
    const p = 4 * ((r.y + Math.floor(i / r.w)) * o.width + r.x + (i % r.w));
    const g = o.bitmap[p + 1];
    if (o.bitmap[p + 3] !== 255 || o.bitmap[p] !== g || o.bitmap[p + 2] !== g)
      return;
    out[i] = g;
  }
  return out;
}

function inReading(
  { box: [l, t, right, bottom] }: Column,
  x: number,
  y: number,
) {
  return x + 0.5 >= l && y + 0.5 >= t && x + 0.5 < right && y + 0.5 < bottom;
}
// Only an unselected component connected to the outside of the sample
// may graze the OCR box. Any other cut or unclassified stroke vetoes the page patch.
function printed(s: Column, p: Part) {
  const { frame, word, detected, tone } = s,
    r = p.rect;
  let hits = 0,
    owned = 0,
    black = 0;
  const pixels: number[] = [];
  p.data.forEach((on, i) => {
    if (!on) return;
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w),
      k = y * frame.w + x;
    const u = x + frame.x - word.x,
      v = y + frame.y - word.y;
    owned += Number(u >= 0 && v >= 0 && u < word.w && v < word.h);
    hits += detected(x + frame.x, y + frame.y);
    black += Number(tone[k] < 145);
    pixels.push(k);
  });
  if (!owned && !hits) return;
  if (
    !hits &&
    owned < 0.05 * p.area &&
    Math.min(r.x, r.y, frame.w - r.x - r.w, frame.h - r.y - r.h) === 0
  )
    return;
  if (owned !== p.area || black < 0.34 * p.area) return false;
  const x = frame.x + r.x - word.x,
    y = frame.y + r.y - word.y;
  return { pixels, x, y, w: r.w, h: r.h, hits };
}
type Letter = Exclude<ReturnType<typeof printed>, false | undefined>;
function letterBody(a: Letter, step: number) {
  const size = a.w * a.h;
  return (
    Math.min(a.w, a.h) >= 0.6 * step &&
    Math.max(a.w, a.h) <= 1.1 * step &&
    a.pixels.length >= 0.2 * size &&
    a.pixels.length <= 0.88 * size &&
    a.hits >= 0.8 * a.pixels.length
  );
}
// Require one detected body per source character. Each smaller group
// must sit beside a Han character and contain some independently detected
// ink, even if the instance missed a whole character at the end of the ruby.
function alignment(s: Column, letters: Letter[]) {
  const { pitch: d, reading } = s;
  const main = letters
    .filter((p) => letterBody(p, d))
    .sort((a, b) => a.y - b.y);
  if (main.length !== reading.length) return;
  const axis = main[0].x + main[0].w / 2;
  const good = main.every(
    (p, i) =>
      Math.abs(p.y + p.h / 2 - (i + 0.5) * d) <= 0.15 * d &&
      Math.abs(p.x + p.w / 2 - axis) <= 0.12 * d,
  );
  if (!good) return;
  const small = letters.filter((p) => !letterBody(p, d));
  const rows = new Map<number, Letter[]>();
  for (const p of small) {
    const index = Math.floor((p.y + p.h / 2) / d);
    if (!rubyShape(p, d, axis) || !/\p{Script=Han}/u.test(reading[index]))
      return;
    rows.set(index, [...(rows.get(index) ?? []), p]);
  }
  const groups = Array.from(rows.values());
  if (!groups.every((g) => verifiedRubyGroup(g, d))) return;
  return (
    groups.filter((g) => g.some((p) => p.hits >= 0.4 * p.pixels.length))
      .length >= 2
  );
}

function rubyShape(p: Letter, d: number, axis: number) {
  const offset = p.x + p.w / 2 - axis;
  return (
    offset >= 0.52 * d &&
    offset <= 0.94 * d &&
    Math.min(p.w, p.h) >= 0.1 * d &&
    Math.max(p.w, p.h) <= 0.55 * d &&
    p.pixels.length >= 0.14 * p.w * p.h &&
    p.pixels.length < 0.88 * p.w * p.h
  );
}

function verifiedRubyGroup(g: Letter[], d: number) {
  const span =
    Math.max(...g.map((p) => p.x + p.w)) - Math.min(...g.map((p) => p.x));
  const height =
    Math.max(...g.map((p) => p.y + p.h)) - Math.min(...g.map((p) => p.y));
  return (
    g.length <= 4 &&
    span >= 0.2 * d &&
    span <= 0.55 * d &&
    height >= 0.25 * d &&
    height <= 1.1 * d &&
    g.some((p) => p.hits > 0)
  );
}

function columnMask(s: Column) {
  const ink = new Uint8Array(s.tone.length);
  const letters: Letter[] = [];
  const { parts, distance } = measurePaperInk(
    s.frame,
    s.tone.map((g) => Number(g < 228)),
    1,
  );
  for (const p of parts) {
    const a = printed(s, p);
    if (a === false) return;
    if (a) letters.push(a);
  }
  if (!alignment(s, letters)) return;
  for (const a of letters) for (const i of a.pixels) ink[i] = 1;
  const complete = letters.every((p) => !p.hits || p.hits === p.pixels.length);
  return { dist: distance(ink), complete };
}
// Reserve a separate bank outside the four-pixel write radius. The
// darkest sample catches a crossing line even on otherwise white paper.
function paperShade(tone: Uint8Array, dist: Float32Array) {
  const bank = tone.filter((_, i) => dist[i] > 4 && dist[i] <= 6).sort();
  const color = bank[bank.length >> 1];
  if (
    bank.length >= 128 &&
    bank[0] >= 245 &&
    color >= 252 &&
    bank[Math.floor(bank.length * 0.03)] >= color - 3
  )
    return { color, smooth: bank[0] === bank[bank.length - 1] };
}

function repeatedInk(
  tone: Uint8Array,
  unclaimed: Uint8Array,
  i: number,
  width: number,
  color: number,
) {
  const length = color - tone[i] >= 8 ? 3 : 6;
  const same = (at: number) => unclaimed[at] && tone[i] === tone[at];
  for (const step of [1, width - 1, width, width + 1]) {
    let lo = 1,
      hi = 1;
    while (lo < length && same(i - lo * step)) lo++;
    while (hi < length && same(i + hi * step)) hi++;
    if (lo + hi - 1 >= length) return true;
  }
  return false;
}
// A dark tip beside detected ink can be a separate dot. Require support
// from the print or a continuing undetected stroke in its eight neighbours.
function isolatedDot(
  tone: Uint8Array,
  unclaimed: Uint8Array,
  i: number,
  w: number,
) {
  if (tone[i] >= 145) return false;
  let ink = 0,
    dark = 0;
  for (const step of [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1]) {
    const g = tone[i + step];
    if (g < 228) ink++;
    if (g < 145 && unclaimed[i + step]) return false;
    if (g < 145) dark++;
  }
  return ink < 4 && dark < 3;
}

// Test the whole visible run, including a line continuing past the fringe.
function continuousMark(s: Column, mask: Uint8Array, color: number) {
  const { frame, detected, tone } = s;
  const unclaimed = tone.map((v, i) =>
    Number(
      v < color - 2 &&
        !detected(frame.x + (i % frame.w), frame.y + Math.floor(i / frame.w)),
    ),
  );
  return mask.some(
    (on, i) =>
      on &&
      unclaimed[i] &&
      (isolatedDot(tone, unclaimed, i, frame.w) ||
        repeatedInk(tone, unclaimed, i, frame.w, color)),
  );
}

type Print = NonNullable<ReturnType<typeof columnMask>>;
type Shade = NonNullable<ReturnType<typeof paperShade>>;
// On perfectly uniform paper, accept continuous antialiasing only next to
// ink. A short isolated mark cannot establish the missing grey levels.
function measuredFringe(s: Column, { dist }: Print, { color, smooth }: Shade) {
  const { frame, tone } = s;
  const data = new Uint8Array(tone.length);
  const tones = new Set<number>();
  for (let i = 0; i < data.length; i++) {
    if (dist[i] > 4 || tone[i] >= color - 2) continue;
    const x = frame.x + (i % frame.w),
      y = frame.y + Math.floor(i / frame.w);
    if (!inReading(s, x, y)) return;
    if (smooth && dist[i] > 1.5) return;
    if ((color - tone[i]) * dist[i] > 48) return;
    if (smooth && dist[i]) tones.add(tone[i]);
    data[i] = 1;
  }
  if (tones.size && tones.size < 4) return;
  return data;
}

function paperPatch(s: Column, print: Print) {
  const { dist, complete } = print;
  const { frame, tone } = s;
  const paper = paperShade(tone, dist);
  if (!paper || (paper.smooth && !complete)) return;
  const data = measuredFringe(s, print, paper);
  if (!data) return;
  const { color, smooth } = paper;
  const unverified = smooth ? data.map((on, i) => (dist[i] ? on : 0)) : data;
  if (continuousMark(s, unverified, color)) return;
  const { parts: fringe } = measurePaperInk(
    frame,
    data.map((on, i) => Number(on && dist[i] > 1.5 && tone[i] < color - 5)),
    1,
  );
  if (fringe.some((p) => p.area > 5)) return;
  return { bounds: frame, data, pixels: new Uint8Array(3).fill(color) };
}
/** A vertical column on a narrow extension of white paper can have no
 * balloon owner. Verify the print and its surroundings before requesting
 * a masked direct restoration through the normal page compositor. */
export function measureIdeogramRubyPaper(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  frame: Rect,
  detect: () => Reading | undefined,
) {
  if (!o.measureIdeogramOutline && !automaticQwenDialogue(o, b)) return;
  if (
    !fullDialoguePage(o, b) ||
    frame.w * frame.h > 65_536 ||
    frame.w !== word.w + 20 ||
    frame.h !== word.h + 20
  )
    return;
  const column = measuredColumn(b, word);
  if (!column || !isolatedText(o, b, frame)) return;
  const detection = detect();
  if (!detection) return;
  const tone = opaqueGray(o, frame);
  if (!tone) return;
  const s = { ...column, word, frame, ...detection, tone };
  const print = columnMask(s);
  if (print) return paperPatch(s, print);
}

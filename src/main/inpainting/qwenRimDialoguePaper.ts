import type { TranslationBlock } from "../../shared/textTypes";
import {
  tryRimLetters,
  tryRimStock,
} from "../runtimeSupport/nativePaperRepair";
import {
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import { measureShortRim } from "./qwenShortRimPaper";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { readWindowMaskPixel as has } from "./koharuTypographyMask";
import {
  bboxToPixelRect,
  expandRect,
  rectsTouchOrOverlap,
  type PixelRect as Rect,
} from "./maskGeometry";
import {
  detached,
  hasLetterBody,
  measurePaperInk,
  paperColor,
  repeatedPaperMarks,
} from "./flatDialoguePaper";

type Grid = ReturnType<typeof measurePaperInk>;
type Part = Grid["parts"][number];
type Field = {
  frame: Rect;
  word: Rect;
  em: number;
  owner: Mask;
  text: Mask;
  tone: Uint8Array;
};
type Register = (
  kind: "ordinary" | "short",
) => { text: Mask; peers: Mask[] } | undefined;

// A projecting rim can enter the OCR rectangle and contaminate both pairs
// of paper samples. Only consider the remaining isolated, automatic reading.
function isolated(o: PaperSelection, b: TranslationBlock) {
  return (
    b.bubbleLayout?.origin === "detected" &&
    b.bubbleLayout.confidence >= 0.8 &&
    !b.curveLayout &&
    o.bubbleLayoutConstraintBlockIds?.includes(b.id) &&
    !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length &&
    !o.typographySegmentation?.contextualText?.has(b.id)
  );
}

function readable(word: Rect, frame: Rect, em: number) {
  return (
    em >= 12 &&
    em <= 64 &&
    Math.min(word.w, word.h) >= 24 &&
    frame.w * frame.h <= 90000 &&
    Math.max(word.w, word.h) >= 3 * em
  );
}

function neutralPaper(o: PaperSelection, frame: Rect, word: Rect, owner: Mask) {
  const { bitmap: original, width: stride } = o;
  const native = tryRimStock(original, stride, frame, word, owner);
  if (native !== undefined) return native;
  const color = paperColor({
    original,
    stride,
    bounds: frame,
    word,
    maxChroma: 0,
  });
  if (!color || color[1] < 252) return;
  const tone = new Uint8Array(frame.w * frame.h);
  let outside = 0;
  for (let i = 0; i < tone.length; i++) {
    const x = frame.x + (i % frame.w),
      y = frame.y + Math.floor(i / frame.w);
    const p = 4 * (y * stride + x),
      g = original[p + 1];
    if (original[p + 3] !== 255 || g !== original[p] || g !== original[p + 2])
      return;
    tone[i] = g;
    if (g < 140 && !has(owner, x, y)) outside++;
  }
  if (outside >= Math.max(word.w, word.h) / 2)
    return { tone, pixels: Uint8Array.from(color) };
}

function support(
  { frame, word: w, owner, text }: Field,
  p: Part,
  weight?: Float32Array,
) {
  const r = p.rect;
  let hits = 0,
    owned = 0,
    inside = 0,
    depth = 0,
    bold = 0;
  p.data.forEach((on, j) => {
    if (!on) return;
    const x = r.x + (j % r.w),
      y = r.y + Math.floor(j / r.w);
    const u = x + frame.x,
      v = y + frame.y;
    const d = Math.min(u - w.x, v - w.y, w.x + w.w - 1 - u, w.y + w.h - 1 - v);
    if (d < 0) return;
    inside++;
    depth = Math.max(depth, d);
    hits += has(text, u, v);
    owned += Number(!!has(owner, u, v));
    if (weight && weight[y * frame.w + x] >= 2) bold++;
  });
  return { hits, owned, inside, depth, bold };
}

// Small, thin pen marks beside a heavy column can belong to the drawing
// even when the native detector includes them. Keep them with the rim.
function sideMark({ word, frame, em }: Field, { rect: r, area }: Part) {
  const center = r.x + frame.x + r.w / 2;
  return (
    area <= em &&
    Math.max(r.w, r.h) <= 0.35 * em &&
    Math.abs(center - word.x - word.w / 2) > 0.3 * em
  );
}

function printed(s: Field, p: Part, h: ReturnType<typeof support>) {
  const { rect: r, area } = p;
  return (
    detached(r, s.frame, s.word) &&
    Math.max(r.w, r.h) <= 2.1 * s.em &&
    Math.min(r.w, r.h) <= 1.35 * s.em &&
    h.hits >= (hasLetterBody(p) ? 0.4 : 0.25) * area &&
    h.owned >= 0.4 * area
  );
}

function inkKind(
  s: Field,
  p: Part,
  h: ReturnType<typeof support>,
  heavy: boolean,
) {
  if (!h.inside) return "skip";
  if (h.inside < p.area) return h.depth <= s.em * 0.8 ? "rim" : undefined;
  if (p.area < 3 && !h.hits) return "skip";
  if (!printed(s, p, h)) return;
  if (!heavy) return "type";
  if (!h.bold && sideMark(s, p)) return "mark";
  if (h.bold >= 0.12 * p.area) return "type";
}

function columnWeight({ word: w, em }: Field, grid: Grid, rim: Uint8Array) {
  if (em >= 28 && w.w <= em * 2 && w.h >= w.w * 1.5)
    return grid.distance(rim.map((v) => 1 - v));
}

function separate(s: Field, grid: Grid, rim: Uint8Array) {
  const { word: w } = s;
  const weight = columnWeight(s, grid, rim);
  const letters: Part[] = [];
  let border = 0,
    unowned = 0,
    contact = 0,
    marks = 0,
    detected = 0,
    owned = 0;
  for (const p of grid.parts) {
    const h = support(s, p, weight);
    const kind = inkKind(s, p, h, !!weight);
    if (!kind) return;
    if (kind === "rim") {
      border += h.inside;
      unowned += h.inside - h.owned;
      contact += h.hits;
    } else if (kind === "mark") marks++;
    else if (kind === "type") {
      detected += h.hits;
      owned += h.owned;
      letters.push(p);
    }
  }
  if (weight ? marks < 3 || contact > 0.1 * border : contact > 0) return;
  if (border < 0.5 * Math.max(w.w, w.h) || unowned < 0.5 * border) return;
  return registered(s, letters, detected, owned, rim);
}

function registered(
  s: Field,
  letters: Part[],
  detected: number,
  owned: number,
  rim: Uint8Array,
) {
  const bodies = letters.filter(hasLetterBody);
  const area = letters.reduce((n, p) => n + p.area, 0),
    total = s.word.w * s.word.h;
  if (
    bodies.length < 5 ||
    letters.length > 6 * bodies.length ||
    area < 0.05 * total ||
    area > 0.35 * total ||
    detected < 0.9 * area ||
    owned < 0.94 * area ||
    repeatedPaperMarks(letters) ||
    letters.some((p) => isolatedMark(s, p, bodies))
  )
    return;
  const ink = new Uint8Array(rim.length);
  for (const { rect: r, data } of letters) {
    const x = r.x + s.frame.x - s.word.x,
      y = r.y + s.frame.y - s.word.y;
    if (Math.min(x, y, s.word.w - x - r.w, s.word.h - y - r.h) < 2) return;
    data.forEach((on, j) => {
      if (!on) return;
      const i = (r.y + Math.floor(j / r.w)) * s.frame.w + r.x + (j % r.w);
      ink[i] = 1;
      rim[i] = 0;
    });
  }
  return ink;
}

// A separated fleck or loop in an empty column can be artwork, even when
// the text instance spans the entire reading. Require a nearby larger body.
function isolatedMark({ em, frame }: Field, p: Part, bodies: Part[]) {
  if (p.area > 2 * em) return false;
  const near = expandRect(p.rect, frame.w, frame.h, Math.ceil(0.6 * em));
  return !bodies.some(
    (other) => other !== p && rectsTouchOrOverlap(other.rect, near),
  );
}

// Stock is only pasted inside the original owner. An unowned detector hit
// or a substantial clipped fringe invalidates the whole measurement.
function paperMask(
  s: Field,
  white: number,
  ink: Float32Array,
  rim: Float32Array,
) {
  const { word: w, frame: f } = s;
  const data = new Uint8Array(ink.length);
  const samples = paperSamples(s);
  let missing = 0;
  for (let y = w.y; y < w.y + w.h; y++) {
    let i = (y - f.y) * f.w + w.x - f.x;
    for (let x = w.x; x < w.x + w.w; x++, i++) {
      const g = s.tone[i],
        delta = Math.abs(g - white),
        a = ink[i],
        d = rim[i];
      const type = has(s.text, x, y),
        owned = has(s.owner, x, y);
      samples.read(a, d, type, owned, delta);
      if (owned && Math.min(a, d) >= 2.5 && g < 220) return;
      if (!eligible(a, d, g, delta, owned)) continue;
      if (!owned && (type || ++missing > 8)) return;
      data[i] = Number(!!owned);
    }
  }
  if (samples.consistent()) return data;
}

// Cross-check the stock on independent, unprinted gaps. A solid rectangle
// supplied as a text instance would leave no trustworthy reference here.
function paperSamples({ word: w, em }: Field) {
  const gap = Math.min(5.5, em * 0.23);
  let samples = 0,
    still = 0,
    light = 0,
    active = 0,
    near = 0,
    close = false;
  function read(
    a: number,
    d: number,
    type: number,
    owned: number,
    delta: number,
  ) {
    close ||= a === 0 && d <= 4;
    if (type) {
      active++;
      near += Number(a <= 3.5);
    } else if (owned && Math.min(a, d) >= gap) {
      samples++;
      still += Number(delta <= 1);
      light += Number(delta <= 5);
    }
  }
  return {
    read,
    consistent: () =>
      close &&
      samples >= 0.1 * w.w * w.h &&
      still >= 0.9 * samples &&
      light >= 0.965 * samples &&
      near >= 0.8 * active,
  };
}

function eligible(
  a: number,
  d: number,
  g: number,
  delta: number,
  owned: number,
) {
  if (a > 5.5 || d <= a + 0.6 || delta <= 1 || (d <= 2 && a > 0)) return false;
  return owned || (g < 220 && a <= 1.5);
}

export function measureQwenRimPaper(
  o: PaperSelection,
  b: TranslationBlock,
  frame: Rect,
  register: Register,
) {
  const owners = o.sourceEraseConstraintsByBlock;
  if (!owners) return;
  const owner = owners[b.id],
    em = b.sourceFontFacePx ?? 0;
  if (!owner || owner.outlinedReading || !isolated(o, b)) return;
  const word = bboxToPixelRect(b.bbox, o.page, "center");
  const field = { word, frame, owner, em };
  const patch =
    ordinaryRim(o, field, register) ?? shortRim(o, b, field, register);
  if (!patch) return;
  const peers = Object.keys(owners)
    .filter((id) => id !== b.id && rectsTouchOrOverlap(owners[id].bounds, word))
    .map((id) => owners[id]);
  if (
    peers.some((p) =>
      patch.data.some(
        (v, i) =>
          v &&
          has(p, frame.x + (i % frame.w), frame.y + Math.floor(i / frame.w)),
      ),
    )
  )
    return;
  return patch;
}

type Area = Pick<Field, "word" | "frame" | "owner" | "em">;
function ordinaryRim(o: PaperSelection, field: Area, register: Register) {
  const { word, frame, owner, em } = field;
  if (!readable(word, frame, em)) return;
  const sample = neutralPaper(o, frame, word, owner);
  if (!sample) return;
  const marks = register("ordinary");
  if (!marks || marks.peers.length) return;
  const s = { ...field, text: marks.text, tone: sample.tone };
  const data = measureInk(s, sample.pixels[1]);
  if (data) return { bounds: frame, data, pixels: sample.pixels };
}

function shortRim(
  o: PaperSelection,
  b: TranslationBlock,
  field: Area,
  register: Register,
) {
  const patch = measureShortRim(o, b, field, (tone) => {
    const marks = register("short");
    if (!marks || marks.peers.length) return;
    const s = { ...field, tone, text: marks.text };
    return {
      support: (p) => support(s, p),
      detects: (x, y) => has(s.text, x, y),
      owns: (x, y) => has(s.owner, x, y),
    };
  });
  if (patch && translatedQwenPage(o, bboxToPixelRect)) return patch;
}

function measureInk(s: Field, white: number) {
  const native = tryRimLetters(s, white);
  if (native !== undefined) return native;
  const rim = s.tone.map((v) => Number(v < 140));
  const grid = measurePaperInk(s.frame, rim, 1);
  if (grid.parts.length > 320) return;
  const ink = separate(s, grid, rim);
  if (!ink) return;
  return paperMask(s, white, grid.distance(ink), grid.distance(rim));
}

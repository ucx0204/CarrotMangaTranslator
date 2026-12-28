import type { CaptionEdit } from "./qwenCaptionPaper";
import type { MangaPage } from "../../shared/libraryTypes";
import type { MeasuredPaperPatch } from "./qwenPaperGradient";
import type { TranslationBlock } from "../../shared/textTypes";
import type { PixelRect as Rect } from "./maskGeometry";
import {
  automaticDialogueSelection,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import {
  detached,
  hasLetterBody,
  measurePaperInk,
  paperColor,
} from "./flatDialoguePaper";
import { isStandaloneEllipsis } from "./qwenBalloonEllipsis";
import { neutralCrop } from "./screenedSoundPaper";

type Part = ReturnType<typeof measurePaperInk>["parts"][number];
type Scope = { center: Rect; text: Uint8Array; print: Uint8Array };
type Layout = { em: number; count: number; pause: boolean; pitch: number };
type Field = Layout & Scope & { bounds: Rect; gray: Uint8Array; white: number };

function singleColumn(word: Rect, em: number) {
  return (
    em >= 18 &&
    em <= 64 &&
    word.w >= 0.85 * em &&
    word.w <= 1.5 * em &&
    word.h > 2 * word.w &&
    word.w * word.h <= 24576
  );
}

function column(b: TranslationBlock, word: Rect) {
  const em = b.sourceFontFacePx ?? 0;
  if (
    b.sourceDirection !== "vertical" ||
    (b.sourceFontSizeConfidence ?? 0) < 0.7 ||
    !singleColumn(word, em)
  )
    return;
  const match = /^([\p{L}\p{N}]{3,12})(…|⋯|︙|\.{3})?$/u.exec(
    b.sourceText.trim(),
  );
  if (!match) return;
  const pause = !!match[2],
    count = Array.from(match[1]).length;
  const pitch = word.h / (count + Number(pause));
  if (pitch >= 0.8 * em && pitch <= 1.25 * em)
    return { em, count, pause, pitch };
}

function visit(p: Part, frame: Rect, read: (i: number) => void) {
  const { rect: r, data } = p;
  for (let k = 0; k < data.length; k++)
    if (data[k]) read((r.y + Math.floor(k / r.w)) * frame.w + r.x + (k % r.w));
}

function classify(s: Field, p: Part) {
  const { bounds: f, center: w, pitch, count, pause, em, gray, text } = s;
  const { rect: r, area } = p;
  let hits = 0,
    min = 255;
  visit(p, f, (i) => {
    hits += text[i];
    min = Math.min(min, gray[i]);
  });
  if (!hits) return;
  const x = r.x + r.w / 2 + f.x - w.x,
    y = r.y + r.h / 2 + f.y - w.y;
  if (
    pause &&
    y > pitch * count &&
    Math.abs(x - w.w / 2) < pitch * 0.2 &&
    min < 64
  )
    return { hits, dot: true };
  if (
    hits >= area * (pause ? 0.6 : 0.95) &&
    hasLetterBody(p) &&
    detached(r, f, w) &&
    min < 45 &&
    area >= 0.7 * em
  )
    return { hits, dot: false };
}

// Require a gap between registered characters with surviving rule ink
// across both margins. Never reconstruct that rule from the text mask.
function crossing({ bounds: f, center: w }: Field, rest: Uint8Array) {
  const margin = Math.floor(w.w / 5);
  for (let y = Math.floor(w.h / 4); y < w.h * 0.75; y++) {
    let n = 0,
      left = 0,
      right = 0;
    for (let x = 0; x < w.w; x++) {
      const k = (w.y + y - f.y) * f.w + w.x + x - f.x;
      if (!rest[k] && !rest[k - f.w] && !rest[k + f.w]) continue;
      left += Number(x < margin);
      right += Number(x >= w.w - margin);
      n++;
    }
    if (n > 0.55 * w.w && left >= margin * 0.65 && right >= margin * 0.65)
      return y;
  }
}

type Row = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  area: number;
};
function aligned(s: Field, u: Row, i: number) {
  const { pitch, em, center: w } = s;
  const width = u.right - u.left,
    height = u.bottom - u.top;
  return (
    u.area >= em &&
    u.area <= 0.65 * pitch * pitch &&
    Math.min(width, height) >= pitch * 0.3 &&
    Math.max(width, height) <= 1.25 * pitch &&
    Math.abs(u.right + u.left - w.w) <= 0.5 * pitch &&
    Math.abs(u.top + u.bottom - (i * 2 + 1) * pitch) <= 0.6 * pitch
  );
}

function measureRows(s: Field, letters: Part[], rest: Uint8Array) {
  const { center: w, bounds: f, pitch, count } = s;
  const rows = Array.from({ length: count }, () => ({
    left: Infinity,
    top: Infinity,
    right: 0,
    bottom: 0,
    area: 0,
  }));
  let total = 0;
  for (const { rect: r, area } of letters) {
    const x = r.x + f.x - w.x,
      y = r.y + f.y - w.y;
    const row = rows[Math.floor((y + r.h / 2) / pitch)];
    if (
      !row ||
      Math.min(x, y, w.w - x - r.w, w.h - y - r.h) < 3 ||
      Math.max(r.w, r.h) > 1.15 * pitch ||
      area > 0.85 * r.w * r.h
    )
      return;
    row.left = Math.min(row.left, x);
    row.right = Math.max(row.right, x + r.w);
    row.top = Math.min(row.top, y);
    row.bottom = Math.max(row.bottom, y + r.h);
    row.area += area;
    total += area;
  }
  if (total < 0.07 * w.w * w.h || total > 0.3 * w.w * w.h) return;
  if (
    rows.some(
      (u, i) => !aligned(s, u, i) || (i > 0 && u.top < rows[i - 1].bottom),
    )
  )
    return;
  return s.pause ? 0 : terminalStart(s, rows, rest);
}

function terminalStart(s: Field, rows: Row[], rest: Uint8Array) {
  const { count, pitch } = s;
  const cut = crossing(s, rest);
  const last = rows[count - 1];
  if (
    cut !== undefined &&
    rows.some((u, i) => i > 0 && rows[i - 1].bottom <= cut && u.top >= cut) &&
    last.top >= cut + pitch * 0.5
  )
    return last.top - 3;
}

function registered(s: Field, parts: Part[], rest: Uint8Array) {
  const letters: Part[] = [],
    dots: Part[] = [];
  const ink = new Uint8Array(rest.length);
  let total = 0,
    hits = 0;
  for (const p of parts) {
    const mark = classify(s, p);
    if (!mark) continue;
    (mark.dot ? dots : letters).push(p);
    hits += mark.hits;
    total += p.area;
    visit(p, s.bounds, (i) => {
      ink[i] = 1;
      rest[i] = 0;
    });
  }
  if (hits < total * (s.pause ? 0.8 : 0.98)) return;
  if (s.pause && (dots.length !== 3 || !isStandaloneEllipsis(dots))) return;
  const start = measureRows(s, letters, rest);
  if (start !== undefined) return { ink, start };
}

function paperSamples(s: Field) {
  const { center: w, gray, text, white } = s;
  let samples = 0,
    good = 0,
    dark = 0,
    detected = 0,
    near = 0,
    border = 0,
    unclaimed = 0;
  function read(i: number, a: number, d: number) {
    if (d === 0) border++;
    if (text[i]) {
      detected++;
      near += Number(a <= 3.5);
      unclaimed += Number(d === 0);
    } else if (Math.min(a, d) >= 4) {
      const delta = Math.abs(white - gray[i]);
      samples++;
      good += Number(delta <= 5);
      dark += Number(delta > 16);
    }
  }
  return {
    read,
    consistent: () =>
      samples >= 0.08 * w.w * w.h &&
      good >= 0.9 * samples &&
      dark <= 0.02 * samples &&
      near >= 0.85 * detected &&
      border >= w.h * 0.5 &&
      unclaimed <= (s.pause ? 0.01 : 0.08) * detected,
  };
}

function columnPatch(
  s: Field,
  stroke: Float32Array,
  art: Float32Array,
  start: number,
) {
  const { bounds: f, center: w, gray, print, white } = s;
  const data = new Uint8Array(gray.length);
  const paper = paperSamples(s);
  for (let y = w.y; y < w.y + w.h; y++) {
    let i = (y - f.y) * f.w + w.x - f.x;
    for (let x = w.x; x < w.x + w.w; x++, i++) {
      const a = stroke[i],
        d = art[i];
      paper.read(i, a, d);
      if (y < w.y + start || a > (s.pause ? 2 : 3) || (a > 0 && d <= a + 0.5))
        continue;
      if (s.pause ? gray[i] >= white - 2 : d <= 4) continue;
      if (!print[i]) return;
      data[i] = 1;
    }
  }
  if (paper.consistent())
    return {
      bounds: f,
      data,
      pixels: new Uint8Array(3).fill(white),
      residue: !s.pause,
    };
}

/** Match the printed rows before accepting an end pause or an isolated
 * last character below a crossing. Keep detached marks with the artwork. */
export function measureQwenColumnPaper(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  bounds: Rect,
  register: (pause: boolean) => Scope | undefined,
) {
  const layout = column(b, word);
  if (!layout) return;
  const color = paperColor({
    original: o.bitmap,
    stride: o.width,
    bounds,
    word,
    maxChroma: 0,
  });
  if (!color || color[1] < 252) return;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const scope = register(layout.pause);
  if (!scope) return;
  const s = { ...scope, ...layout, bounds, gray, white: color[1] };
  const rest = gray.map((v) => Number(v < 150));
  const { parts, distance } = measurePaperInk(bounds, rest, 1);
  const type = registered(s, parts, rest);
  if (type)
    return columnPatch(s, distance(type.ink), distance(rest), type.start);
}

function neutralRemnant(out: Buffer, at: number) {
  const g = out[at + 1],
    lo = Math.min(g, out[at], out[at + 2]);
  return (
    out[at + 3] === 255 &&
    lo >= 100 &&
    Math.max(g, out[at], out[at + 2]) - lo <= 12
  );
}

function validResidue(
  { width, height }: CaptionEdit,
  { bounds: f, pixels, data }: MeasuredPaperPatch,
) {
  return (
    pixels.length === 3 &&
    pixels[1] >= 252 &&
    pixels.every((v) => v === pixels[1]) &&
    [f.x, f.y, f.w, f.h].every(Number.isSafeInteger) &&
    Math.min(f.x, f.y) >= 0 &&
    Math.min(f.w, f.h) > 0 &&
    f.x + f.w <= width &&
    f.y + f.h <= height &&
    data.length === f.w * f.h
  );
}

// The crossing remains model-owned. Only neutral remnants already changed
// by that model, in its recorded page mask, can be corrected afterwards.
function finishColumnResidue(
  edit: CaptionEdit,
  source: Buffer,
  patch: MeasuredPaperPatch,
) {
  const { data, bounds: f, pixels } = patch;
  const {
    width,
    bitmap: out,
    maskContext: { pageMask },
  } = edit;
  const changed: number[] = [];
  let gray = 0,
    ink = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const k = (f.y + Math.floor(i / f.w)) * width + f.x + (i % f.w);
    const at = 4 * k;
    if (!pageMask[k] || source.readUInt32LE(at) === out.readUInt32LE(at))
      continue;
    if (source[at + 3] !== 255 || !neutralRemnant(out, at)) return;
    const g = out[at + 1];
    if (source[at + 1] < 150) {
      ink++;
      gray += Number(g < 240);
    }
    if (g < pixels[1] - 2) changed.push(at);
  }
  if (ink >= 40 && gray >= 8) for (const at of changed) out.set(pixels, at);
}

export function finishColumnResidues(
  edit: CaptionEdit & {
    maskContext: { columnResidues?: MeasuredPaperPatch[] };
  },
  page: MangaPage,
  source: Buffer,
) {
  const { columnResidues, pageMask } = edit.maskContext;
  if (
    !columnResidues?.length ||
    !automaticDialogueSelection(page, edit) ||
    edit.width !== page.width ||
    edit.height !== page.height ||
    pageMask.length !== edit.width * edit.height ||
    source.length !== 4 * pageMask.length ||
    edit.bitmap.length !== source.length
  )
    return;
  for (const patch of columnResidues) {
    edit.signal?.throwIfAborted();
    if (validResidue(edit, patch)) finishColumnResidue(edit, source, patch);
  }
}

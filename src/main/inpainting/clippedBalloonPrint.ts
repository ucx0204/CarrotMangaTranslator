import {
  terminalBridge,
  denseColumnPaper,
  columnKind,
} from "./denseColumnPaper";
import { tryClippedBalloon } from "../runtimeSupport/nativePaperColumns";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { registeredReading } from "./crossingDialogueInk";
import {
  hasLetterBody,
  measurePaperInk,
  repeatedPaperMarks,
} from "./flatDialoguePaper";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  bboxToPixelRect,
  expandRect,
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect as Rect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import {
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import { freshBalloon } from "./sharedBalloonPaper";
import { enclosedPaperField } from "./touchingDialoguePaper";

type Block = PaperSelection["page"]["blocks"][number];
type Part = ReturnType<typeof measurePaperInk>["parts"][number];
type Scope = {
  o: PaperSelection;
  em: number;
  word: Rect;
  print: Mask;
  owner: Mask;
  bounds: Rect;
};
function measured(f: Scope) {
  const { o, bounds, print } = f;
  if (bounds.w * bounds.h > 260000) return;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const core = projectWindowMask(print, bounds),
    owner = projectWindowMask(f.owner, bounds);
  let ink = 0,
    dark = 0;
  for (let i = 0; i < core.length; i++) {
    if (!core[i]) continue;
    if (!owner[i]) return;
    ink++;
    if (gray[i] < 155) dark++;
  }
  if (ink < 420 || ink > 0.28 * f.word.w * f.word.h || dark < 0.52 * ink)
    return;
  const inside = enclosedPaperField({ bounds, gray, core, owner, ink });
  if (inside) return { ...f, inside, gray, core };
}
type Field = NonNullable<ReturnType<typeof measured>>;

// A native detection can clip the top glyph below its first crossbar.
// Require both the printed body and the missing cap on the same stroke.
function cap(f: Field, p: Part, registered: number, above: number) {
  const { w, h } = p.rect,
    { em } = f;
  return (
    Math.min(w, h) >= 0.5 * em &&
    Math.max(w, h) <= 1.4 * em &&
    p.area >= 0.09 * em * em &&
    p.area < 0.65 * w * h &&
    registered >= 0.28 * p.area &&
    above >= 0.12 * p.area &&
    above < 0.64 * p.area
  );
}
function printed(f: Field, p: Part) {
  const { bounds, word, print } = f,
    { rect: r } = p;
  let above = 0,
    registered = 0;
  for (let i = 0; i < p.data.length; i++) {
    if (!p.data[i]) continue;
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w);
    const j = y * bounds.w + x;
    if (!pointInRect({ x: x + bounds.x, y: y + bounds.y }, word)) return;
    if (y + bounds.y < print.bounds.y) above++;
    registered += f.core[j];
  }
  if (above) return cap(f, p, registered, above) ? "cap" : undefined;
  if (registered < 0.2 * p.area || Math.max(r.w, r.h) > 1.5 * f.em) return;
  if (!hasLetterBody(p)) return "stop";
  if (registered >= 0.58 * p.area) return "body";
}
function characters(f: Field) {
  const { bounds, gray, inside } = f;
  const ink = gray.map((v, i) => Number(inside[i] && v < 212));
  const grid = measurePaperInk(bounds, ink, 1);
  const parts = grid.parts;
  let caps = 0,
    bodies = 0;
  for (const p of parts) {
    const mark = printed(f, p);
    if (!mark) return;
    if (mark === "cap") caps++;
    if (mark === "body") bodies++;
  }
  if (caps !== 1 || bodies < 5) return;
  const outside = grid.distance(inside.map((v) => 1 - v));
  if (ink.some((on, i) => on && outside[i] <= 1)) return;
  return { ink, outside };
}
function white(f: Field) {
  const marks = characters(f);
  if (!marks) return;
  const { ink, outside } = marks,
    { bounds, gray, inside } = f;
  const data = dilateBinaryMaskDisk(ink, bounds.w, bounds.h, 6);
  let paper = 0,
    bright = 0;
  for (let i = 0; i < data.length; i++) {
    if (!inside[i] || outside[i] <= 1) {
      data[i] = 0;
      continue;
    }
    if (!data[i]) {
      paper++;
      if (gray[i] >= 250) bright++;
    }
    data[i] = Number(data[i] && gray[i] !== 255);
  }
  if (paper >= ink.length * 0.2 && bright >= 0.965 * paper)
    return { bounds, data, pixels: Uint8Array.of(255, 255, 255) };
}

function fresh(o: PaperSelection, b: Block, word: Rect) {
  if (!o.selectedDialogue?.has(b.id)) return;
  const owner = o.sourceEraseConstraintsByBlock?.[b.id],
    em = b.sourceFontFacePx ?? 0;
  if (!owner || em < 14 || em > 58 || word.h < 3.5 * em || word.w < 1.8 * em)
    return;
  return { owner, em };
}
function registration(o: PaperSelection, b: Block, word: Rect) {
  const source = fresh(o, b, word);
  if (!source || !o.typographySegmentation) return;
  const { owner, em } = source;
  const r = registeredReading(
    {
      word,
      owner,
      reading: b.sourceText,
      bitmap: o.bitmap,
      page: o.page,
      peers: [],
    },
    o.typographySegmentation,
  );
  if (!r || r.peers.length) return;
  const gap = r.print.bounds.y - word.y;
  if (gap < 0.24 * em || gap > 0.92 * em) return;
  const balloon = freshBalloon(o, b, word);
  if (!balloon) return;
  const bounds = expandRect(balloon.bounds, o.width, o.height, 6);
  if (
    o.page.blocks.some(
      (k) => k !== b && rectsTouchOrOverlap(sourceBox(k, o.page), bounds),
    )
  )
    return;
  return { o, word, owner, em, bounds, print: r.print };
}

// Use the whole original closed balloon to infer paper. Clip the actual
// operation through the ordinary owner and peer checks in selectedPaperGradient.
export function clippedBalloonPrint(o: PaperSelection, b: Block, word: Rect) {
  if (
    !o.workflowDialogueRunId ||
    !o.conditionOnTypography ||
    o.width !== o.page.width ||
    o.height !== o.page.height
  )
    return;
  const patch = o.sharedInpaintGroupIdsByBlock?.[b.id]?.length
    ? borderedColumn(o, b, word, false)
    : (clippedCap(o, b, word) ?? borderedColumn(o, b, word, true));
  if (patch && translatedQwenPage(o, bboxToPixelRect)) return patch;
}
function clippedCap(o: PaperSelection, b: Block, word: Rect) {
  const proof = registration(o, b, word);
  if (!proof) return;
  const native = tryClippedBalloon(proof);
  if (native !== undefined) return native ?? undefined;
  const field = measured(proof);
  return field && white(field);
}

// In a shared balloon a thin column can sit closer to the pen line
// than the normal crop padding. Preserve that line pixel for pixel only
// if it spans the whole sample and remains separate from every glyph.
type Column = Field & { ink: Uint8Array; denseReading?: string };
function printedStroke(f: Column, p: Part, dark: number, hits: number) {
  const r = p.rect;
  if (Math.max(r.w, r.h) > 1.8 * f.em) return false;
  if (hits >= 0.46 * p.area && dark >= 0.44 * p.area) return true;
  // A clipped furigana mask may cover only half the small strokes.
  return (
    !!f.denseReading &&
    Math.max(r.w, r.h) <= 0.46 * f.em &&
    hits >= 0.24 * p.area &&
    dark >= 0.36 * p.area
  );
}

function crossingRim(f: Column, p: Part, inside: number) {
  const r = p.rect;
  return (
    r.h === f.bounds.h && r.w < f.word.w && p.area >= f.word.h && inside > 0
  );
}
function strokeSupport(f: Column, p: Part) {
  const { bounds, word, gray, core } = f;
  const r = p.rect;
  let hits = 0,
    dark = 0,
    inside = 0;
  const pixels: number[] = [];
  for (let k = 0; k < p.data.length; k++) {
    if (!p.data[k]) continue;
    const x = r.x + (k % r.w),
      y = r.y + Math.floor(k / r.w),
      i = y * bounds.w + x;
    if (pointInRect({ x: bounds.x + x, y: bounds.y + y }, word)) inside++;
    if (gray[i] < 145) dark++;
    if (core[i]) hits++;
    pixels.push(i);
  }
  return { hits, dark, inside, pixels };
}
function separateStroke(f: Column, p: Part, bridge: Part | undefined) {
  const { hits, dark, inside, pixels } = strokeSupport(f, p);
  if (!hits && p !== bridge) {
    if (crossingRim(f, p, inside)) return "rim";
    if (!inside) return "outside";
    return;
  }
  if (inside !== p.area || (p !== bridge && !printedStroke(f, p, dark, hits)))
    return;
  for (const i of pixels) {
    if (!f.inside[i]) return;
    f.ink[i] = 1;
  }
  return hasLetterBody(p) ? "body" : "accent";
}
function narrowInk(f: Column) {
  const { bounds, gray, ink } = f;
  const grid = measurePaperInk(
    bounds,
    gray.map((g) => Number(g < 210)),
    2,
  );
  let rims = 0,
    bodies = 0;
  const bridge = terminalBridge(f, grid.parts, (p) => strokeSupport(f, p).hits);
  for (const p of grid.parts) {
    const status = separateStroke(f, p, bridge);
    if (!status) return;
    if (status === "rim") rims++;
    if (status === "body") bodies++;
  }
  if (
    rims !== 1 ||
    bodies < (f.denseReading ? 10 : 5) ||
    repeatedPaperMarks(grid.parts)
  )
    return;
  const other = gray.map((g, i) => Number(g < 210 && !ink[i]));
  return { near: grid.distance(ink), barrier: grid.distance(other) };
}
function narrowSupport(f: Column, near: Float32Array) {
  const { gray, ink, core } = f;
  let marked = 0,
    register = 0,
    ring = 0,
    white = 0;
  for (let i = 0; i < gray.length; i++) {
    if (near[i] > (f.denseReading ? 3 : 2.5)) {
      if (core[i]) return false;
      continue;
    }
    if (ink[i]) {
      marked++;
      if (core[i]) register++;
    } else {
      if (gray[i] < 210) return false;
      ring++;
      if (gray[i] >= 238) white++;
    }
  }
  return (
    marked >= 220 &&
    register >= 0.72 * marked &&
    white >= 0.82 * ring &&
    ring >= 0.7 * marked
  );
}
function whiteColumn(f: Column) {
  const bank = narrowInk(f);
  if (!bank || !narrowSupport(f, bank.near)) return;
  if (f.denseReading) return denseColumnPaper(f, bank.near, bank.barrier);
  const { bounds, gray, inside } = f;
  const data = new Uint8Array(gray.length);
  for (let i = 0; i < data.length; i++) {
    if (!inside[i] || gray[i] === 255) continue;
    const d = bank.near[i];
    if (bank.barrier[i] > d && (d <= 2.5 || (d <= 5 && gray[i] >= 230)))
      data[i] = 1;
  }
  return { bounds, data, pixels: Uint8Array.of(255, 255, 255) };
}
function suitableWidth(w: number, em: number, independent: boolean) {
  return independent ? w > 2 * em && w <= 5 * em : w <= 2 * em;
}
function columnReading(
  o: PaperSelection,
  b: Block,
  word: Rect,
  independent: boolean,
) {
  const owner = o.sourceEraseConstraintsByBlock?.[b.id],
    em = b.sourceFontFacePx ?? 0;
  if (
    !owner ||
    !o.selectedDialogue?.has(b.id) ||
    b.sourceDirection !== "vertical" ||
    em < 12 ||
    em > 48 ||
    !suitableWidth(word.w, em, independent) ||
    word.h < 5 * em ||
    word.w * word.h > 38000
  )
    return;
  return { owner, em };
}
function borderedColumn(
  o: PaperSelection,
  b: Block,
  word: Rect,
  independent: boolean,
) {
  const source = columnReading(o, b, word, independent),
    seg = o.typographySegmentation;
  if (!source || !seg) return;
  const { owner, em } = source,
    balloon = freshBalloon(o, b, word);
  if (!balloon) return;
  const bounds = expandRect(word, o.width, o.height, independent ? 14 : 8);
  if (
    o.page.blocks.some(
      (k) => k.id !== b.id && rectsTouchOrOverlap(sourceBox(k, o.page), bounds),
    )
  )
    return;
  const reg = registeredReading(
    {
      word,
      owner,
      reading: b.sourceText,
      bitmap: o.bitmap,
      page: o.page,
      peers: [],
    },
    seg,
  );
  if (!reg || reg.peers.length) return;
  const proof = { o, word, owner, em, bounds, print: reg.print };
  return approvedColumn(proof, balloon, independent ? b.sourceText : undefined);
}
function approvedColumn(proof: Scope, balloon: Mask, denseReading?: string) {
  const native = tryClippedBalloon(proof, {
    balloon,
    kind: columnKind(denseReading),
  });
  if (native !== undefined) return native ?? undefined;
  const { o, bounds, print, owner } = proof;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const core = projectWindowMask(print, bounds),
    inside = projectWindowMask(owner, bounds),
    region = projectWindowMask(balloon, bounds);
  for (let i = 0; i < inside.length; i++) if (!region[i]) inside[i] = 0;
  return whiteColumn({
    ...proof,
    denseReading,
    core,
    gray,
    inside,
    ink: new Uint8Array(core.length),
  });
}

import { tryDotMargins, tryDotRestore } from "../runtimeSupport/nativeScreen";
import { tryDottedReading } from "../runtimeSupport/nativePaperDetail";
import { detection, hasNeighbor } from "./qwenDialoguePaperRetry";
import type { TranslationBlock } from "../../shared/textTypes";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  bboxToPixelRect,
  pointInRect,
  rectsTouchOrOverlap,
  type PixelRect as Rect,
} from "./maskGeometry";
import { freshBalloon } from "./sharedBalloonPaper";
import {
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import { neutralCrop } from "./neutralBitmap";
import {
  readWindowMaskPixel as has,
  resolveKoharuTypographyCoreDilationPx,
} from "./koharuTypographyMask";
import { printMaskGrid } from "./qwenPrintedPigment";
import { predictDialogueScreen } from "./screenedSoundTexture";

type Patch = Mask & { pixels: Uint8Array };
function readable(word: Rect, r: Rect) {
  const { w, h } = word;
  const dx = word.x - r.x,
    dy = word.y - r.y;
  return (
    w >= 25 &&
    w <= 135 &&
    h >= 90 &&
    h >= 1.4 * w &&
    dx >= 8 &&
    dy >= 8 &&
    r.w >= w + dx + 8 &&
    r.h >= h + dy + 8
  );
}

function eligible(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  patch: Patch,
) {
  if (
    !o.workflowDialogueRunId ||
    b.sourceDirection !== "vertical" ||
    !readable(word, patch.bounds)
  )
    return false;
  return (
    patch.data.length <= 65536 &&
    patch.pixels.length === 3 * patch.data.length &&
    !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length &&
    !o.typographySegmentation?.contextualText?.has(b.id)
  );
}
// The local gradient can mistake a sparse regular screen for blank paper.
// Look for repeats on both sides before collecting a full-resolution field.
function margin(o: PaperSelection, frame: Rect, x: number, word: Rect) {
  let dark = 0,
    white = 0;
  for (let y = word.y; y < word.y + word.h; y++) {
    let j = 4 * (y * o.width + frame.x + x);
    for (let k = 0; k < 8; k++, j += 4) {
      dark += Number(o.bitmap[j] < 148);
      white += Number(o.bitmap[j] > 240);
    }
  }
  const n = word.h * 8;
  return dark > 0.012 * n && dark < 0.18 * n && white > n * 0.6;
}
function permission(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  r: Rect,
) {
  const owner = o.sourceEraseConstraintsByBlock?.[b.id];
  if (
    !owner ||
    owner.outlinedReading ||
    owner.captionPaper ||
    hasNeighbor(o, b.id, r)
  )
    return;
  if (
    Object.entries(o.sourceEraseConstraintsByBlock ?? {}).some(
      ([id, v]) => id !== b.id && rectsTouchOrOverlap(r, v.bounds),
    )
  )
    return;
  const balloon = freshBalloon(o, b, word);
  if (!balloon || !translatedQwenPage(o, bboxToPixelRect)) return;
  const marks = detection(o, word, r);
  if (!marks || marks.peers.length) return;
  return { owner, balloon, ...marks };
}
type Access = NonNullable<ReturnType<typeof permission>>;
type Field = Access & {
  gray: Uint8Array;
  patch: Patch;
  word: Rect;
  distance: Float32Array;
  radius: number;
};
function lattice(f: Omit<Field, "distance" | "radius">) {
  const {
    gray,
    patch: { data, bounds: r },
    word,
  } = f;
  const points: number[] = [];
  const bank = new Uint8Array(gray.length);
  const lo = word.y - r.y + 2,
    hi = word.y - r.y + word.h - 1;
  for (let y = lo; y < hi; y++)
    for (let x = 0; x < r.w; x++) {
      if (x >= 10 && x < r.w - 10) continue;
      const i = y * r.w + x;
      if (
        data[i] ||
        !has(f.owner, r.x + x, r.y + y) ||
        !has(f.balloon, r.x + x, r.y + y)
      )
        continue;
      points.push(i);
      bank[i] = 1;
    }
  return predictDialogueScreen({ w: r.w, gray, points }, bank);
}
type Screen = NonNullable<ReturnType<typeof lattice>>;
function agrees(f: Field, screen: Screen) {
  const {
    gray,
    distance,
    radius,
    word,
    patch: { bounds: r },
  } = f;
  let count = 0,
    dark = 0,
    error = 0,
    sum = 0,
    seen = 0,
    paper = 0;
  for (let i = 0; i < gray.length; i++) {
    if (distance[i] <= radius) continue;
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w);
    if (!pointInRect({ x, y }, word)) continue;
    const a = gray[i] - screen.level,
      b = screen.prediction[i] - screen.level;
    if (Math.abs(a - b) > 88) return false;
    count++;
    dark += Number(gray[i] < 150);
    error += Math.abs(a - b);
    sum += a * b;
    seen += a * a;
    paper += b * b;
  }
  return (
    count >= 700 &&
    dark >= 25 &&
    error < 8 * count &&
    sum > 0.96 * Math.sqrt(seen * paper)
  );
}
function inText(f: Field, x: number, y: number) {
  const [l, t, r, b] = f.box;
  return (
    x + 0.5 >= l &&
    x + 0.5 < r &&
    y + 0.5 >= t &&
    y + 0.5 < b &&
    pointInRect({ x, y }, f.word)
  );
}
// Original dots in the gradient's broad eraser are left intact. Only the
// registered core and the white knockout around it borrow a measured dot.
function adequate(ink: number, dark: number, holes: number) {
  return ink >= 120 && dark >= 0.63 * ink && holes > Math.max(28, 0.035 * ink);
}
function writable(selected: number, v: number, tone: number) {
  return Math.abs(tone - v) > 8 && (selected || (v >= 218 && v > tone + 12));
}
function restore(f: Field, { prediction }: Screen) {
  const { gray, patch, distance, radius } = f,
    r = patch.bounds;
  const data = new Uint8Array(gray.length),
    pixels = new Uint8Array(patch.pixels.length);
  let holes = 0,
    ink = 0,
    dark = 0;
  for (let i = 0; i < data.length; i++) {
    if (distance[i] > radius) continue;
    const v = gray[i],
      tone = prediction[i];
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w);
    if (!inText(f, x, y)) {
      if (!distance[i]) return;
      continue;
    }
    if (!has(f.owner, x, y) || !has(f.balloon, x, y)) return;
    if (!distance[i]) {
      ink++;
      dark += Number(v < 145);
    }
    if (writable(patch.data[i], v, tone)) {
      holes += Number(v >= 225 && tone < 150);
      data[i] = 1;
      pixels.fill(tone, 3 * i, 3 * i + 3);
    }
  }
  if (adequate(ink, dark, holes)) return { bounds: r, data, pixels };
}

function dottedMargins(o: PaperSelection, word: Rect, patch: Patch) {
  const { bounds: r } = patch;
  return (
    tryDotMargins(o.bitmap, o.width, word, patch) ??
    (margin(o, r, 0, word) &&
      margin(o, r, r.w - 8, word) &&
      !patch.pixels.some((v) => v < 238))
  );
}
function ownedColumnInk(text: Mask, patch: Mask) {
  const r = patch.bounds;
  // Reject an unowned stroke as soon as it is projected onto the patch.
  const core = new Uint8Array(r.w * r.h);
  for (let y = 0, i = 0; y < r.h; y++)
    for (let x = 0; x < r.w; x++, i++) {
      if (!has(text, r.x + x, r.y + y)) continue;
      if (!patch.data[i]) return;
      core[i] = 1;
    }
  return core;
}

function matchingColumn(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  patch: Patch,
) {
  if (!eligible(o, b, word, patch)) return;
  const r = patch.bounds;
  if (!dottedMargins(o, word, patch)) return;
  const proof = permission(o, b, word, r);
  if (!proof) return;
  const radius = resolveKoharuTypographyCoreDilationPx(b, o.page);
  const measured = tryDottedReading(
    o.bitmap,
    o.width,
    patch,
    word,
    proof,
    radius,
  );
  if (measured) return measured;
  const gray = neutralCrop(o, r);
  if (!gray) return;
  const core = ownedColumnInk(proof.text, patch);
  if (!core) return;
  const screen = lattice({ ...proof, gray, patch, word });
  if (!screen) return;
  const distance = printMaskGrid(r.w, r.h).distance(core);
  const f = { ...proof, gray, patch, distance, radius, word };
  const native = tryDotRestore(f, screen);
  if (native !== undefined) return native ?? undefined;
  if (agrees(f, screen)) return restore(f, screen);
}
export function dottedColumn(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  patch: Patch,
) {
  return matchingColumn(o, b, word, patch) ?? patch;
}

import { hatchPaper } from "./hatchedDialoguePaper";
import type { TranslationBlock } from "../../shared/textTypes";
import type { FluxPlan } from "./qwenSelectedPlan";
import {
  automaticIdeogramDialogue,
  automaticQwenDialogue,
  originalQwenPage,
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import {
  bboxToPixelRect,
  expandRect,
  pointInRect,
  rectsTouchOrOverlap as touches,
  type PixelRect as Rect,
} from "./maskGeometry";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel as has,
  resolveKoharuTypographyCoreDilationPx,
} from "./koharuTypographyMask";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { neutralCrop } from "./neutralBitmap";
import { predictDialogueScreen } from "./screenedSoundTexture";
import { screenPrint, type ScreenReading } from "./screenedDialogueInk";

import { KOHARU_LAYOUT_SCORE_THRESHOLDS } from "../bubbleLayout/constants";
import { measureOutlinedDialogue } from "./outlinedDialoguePaper";
import { measureBoxedCaption } from "./boxedDialoguePaper";
import { measureCompactBalloon } from "./compactBalloonPaper";
import { measureQwenColumnPaper } from "./qwenColumnPaper";

function eligible(o: PaperSelection, b: TranslationBlock, plan: FluxPlan) {
  return (
    (automaticQwenDialogue(o, b) || automaticIdeogramDialogue(o, b)) &&
    b.bboxSpace === "normalized_1000" &&
    b.textRole === "ordinary" &&
    !!b.sourceText.trim() &&
    b.bubbleLayout?.origin === "detected" &&
    !b.curveLayout &&
    plan.usesTypographySegmentation &&
    plan.speechBubble &&
    !plan.sharedDialogueIds?.length
  );
}

function initial(o: PaperSelection, b: TranslationBlock) {
  const { page, width, height, typographySegmentation: seg } = o;
  return (
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance &&
    width === page.width &&
    height === page.height &&
    seg?.imageWidth === width &&
    seg.imageHeight === height &&
    !seg.contextualText?.has(b.id) &&
    o.bubbleLayoutConstraintBlockIds?.includes(b.id)
  );
}

function isolated(o: PaperSelection, b: TranslationBlock, frame: Rect) {
  const { page, sourceEraseConstraintsByBlock: owners } = o;
  const owner = owners?.[b.id];
  if (
    !owner ||
    owner.outlinedReading ||
    o.sharedInpaintGroupIdsByBlock?.[b.id]?.length
  )
    return;
  if (
    page.blocks.some(
      (k) =>
        k.bboxSpace !== "normalized_1000" ||
        k.inpaintExcluded ||
        k.bubbleLayout?.origin === "manual" ||
        (k !== b && touches(frame, bboxToPixelRect(k.bbox, page))),
    )
  )
    return;
  if (
    Object.entries(owners).some(
      ([id, v]) => id !== b.id && touches(v.bounds, frame),
    )
  )
    return;
  if (originalQwenPage(page)) return owner;
}

function confidence(score: number, min: number) {
  return score >= min && score <= 1;
}
function isolatedText(
  o: PaperSelection,
  word: Rect,
  frame: Rect,
  crossing: boolean,
) {
  const hits = o.typographySegmentation?.detections.filter(
    ({ label, box: [x, y, r, b] }) =>
      label !== "panel" && touches({ x, y, w: r - x, h: b - y }, frame),
  );
  if (hits?.length !== 2) return;
  const text = hits.find((d) => d.label === "text");
  const bubble = hits.find((d) => d.label === "bubble");
  if (
    !bubble?.mask ||
    !text ||
    !(crossing
      ? text.score > KOHARU_LAYOUT_SCORE_THRESHOLDS[0] && text.score <= 1
      : confidence(text.score, 0.75)) ||
    !confidence(bubble.score, 0.6)
  )
    return;
  const [x, y, r, z] = text.box;
  const gap = Math.max(
    Math.abs(x - word.x),
    Math.abs(y - word.y),
    Math.abs(r - word.x - word.w),
    Math.abs(z - word.y - word.h),
  );
  if (gap <= 10) return text;
}

// Verify the protected composite against the original detector. Do not fill
// any cuts left by another owner or by unselected-text protection.
function register(
  o: PaperSelection,
  b: TranslationBlock,
  plan: FluxPlan,
  word: Rect,
  frame: Rect,
  kind: "screen" | "pause" | "crossing",
) {
  const owner = isolated(o, b, frame),
    d = isolatedText(o, word, frame, kind === "crossing");
  if (!owner || !d || !plan.constraint) return;
  const detected = nativeKoharuTextInstance(d, o);
  if (!detected) return;
  const center = bboxToPixelRect(b.bbox, o.page, "center");
  const [left, top, right, bottom] = d.box;
  const inText = (x: number, y: number) =>
    Number(x >= left && x < right && y >= top && y < bottom);
  const authorized = (x: number, y: number, ink: number) =>
    (kind !== "screen" && !ink) || has(owner, x, y);
  const text = new Uint8Array(frame.w * frame.h);
  const allowed = new Uint8Array(text.length),
    print = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const x = frame.x + (i % frame.w),
      y = frame.y + Math.floor(i / frame.w);
    text[i] = has(detected, x, y);
    if (!authorized(x, y, text[i])) return;
    if (text[i] !== has(plan.modelMask, x, y)) return;
    if (!has(plan.compositeMask, x, y)) continue;
    if (!has(plan.constraint, x, y)) return;
    if (!pointInRect({ x, y }, center)) continue;
    allowed[i] = 1;
    print[i] = inText(x + 0.5, y + 0.5);
  }
  const core = dilateBinaryMaskDisk(
    text,
    frame.w,
    frame.h,
    resolveKoharuTypographyCoreDilationPx(b, o.page),
  );
  // Screen estimation needs the entire sample. For a narrow column only
  // the context outside the protected composite may extend past the owner.
  if (
    core.some((v, i) => {
      const x = frame.x + (i % frame.w),
        y = frame.y + Math.floor(i / frame.w);
      return (has(owner, x, y) ? v : 0) !== has(plan.compositeMask, x, y);
    })
  )
    return;
  return { text, allowed, print, center, core, box: d.box };
}

function possible(o: PaperSelection, r: Rect) {
  let dark = 0,
    light = 0;
  for (let k = 0; k < 8; k++) {
    let p = ((r.y + k) * o.width + r.x) * 4;
    for (let x = 0; x < r.w; x++, p += 4) {
      dark += Number(o.bitmap[p + 1] < 155);
      light += Number(o.bitmap[p + 1] > 243);
    }
  }
  const count = 8 * r.w;
  return dark >= 0.012 * count && dark <= 0.24 * count && light >= 0.28 * count;
}

function strip(
  g: Uint8Array,
  start: number,
  step: number,
  jump: number,
  length: number,
) {
  let sum = 0,
    dark = 0,
    light = 0;
  for (let i = 0; i < length; i++)
    for (let k = 0; k < 10; k++) {
      const v = g[start + i * step + k * jump];
      sum += v;
      dark += Number(v < 155);
      light += Number(v > 243);
    }
  const count = length * 10;
  if (
    dark < 0.012 * count ||
    dark > 0.24 * count ||
    sum < 188 * count ||
    sum > 248 * count ||
    light < 0.28 * count
  )
    return false;
  const n = Math.floor(length / 15),
    span = Math.floor(length / n);
  let at = start;
  for (let i = 0; i < n; i++) {
    const len = span + Number(i < length % n);
    if (!dotTile(g, at, step, jump, len)) return false;
    at += len * step;
  }
  return true;
}

function dotTile(
  g: Uint8Array,
  at: number,
  step: number,
  jump: number,
  len: number,
) {
  let sum = 0,
    squares = 0,
    dark = 0,
    light = 0;
  for (let i = 0; i < len; i++)
    for (let j = 0; j < 8; j++) {
      const v = g[at + i * step + j * jump];
      sum += v;
      squares += v * v;
      dark += Number(v < 150);
      light += Number(v > 243);
    }
  const n = len * 8,
    mean = sum / n,
    variance = squares / n - mean * mean;
  return (
    mean >= 190 &&
    mean < 250 &&
    variance > 22 ** 2 &&
    variance < 95 ** 2 &&
    dark > 0 &&
    dark < 0.25 * n &&
    light >= 0.36 * n
  );
}

function field(gray: Uint8Array, { w, h }: Rect) {
  if (
    !strip(gray, 0, 1, w, w) ||
    !strip(gray, w * (h - 1), 1, -w, w) ||
    !strip(gray, 0, w, 1, h) ||
    !strip(gray, w - 1, w, -1, h)
  )
    return;
  const points: number[] = [];
  const bank = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    const x = i % w,
      y = Math.floor(i / w);
    if (Math.min(x, y, w - x - 1, h - y - 1) >= 8) continue;
    points.push(i);
    bank[i] = 1;
  }
  return predictDialogueScreen({ w, gray, points }, bank);
}

type Reading = ScreenReading & {
  center: Rect;
  level: number;
  bank: Uint8Array;
};
type Print = NonNullable<ReturnType<typeof screenPrint>>;

function side(i: number, w: number) {
  if (i % w < 8) return 0;
  if (i % w >= w - 8) return 1;
  return i < 8 * w ? 2 : 3;
}

// Validate every exposed gap independently. Dot phase can agree even if
// the two sides of the balloon have different ink density.
function agrees(s: Reading, selected: Uint8Array) {
  const { gray, prediction, level, bounds: r, bank } = s;
  const energy = [0, 0, 0, 0],
    mass = [0, 0, 0, 0];
  let n = 0,
    inside = 0,
    err = 0,
    high = 0,
    a = 0,
    b = 0,
    cross = 0;
  for (let i = 0; i < gray.length; i++) {
    if (selected[i]) continue;
    const e = Math.abs(gray[i] - prediction[i]);
    if (e > 76) return false;
    const u = gray[i] - level,
      v = prediction[i] - level;
    if (bank[i]) {
      const k = side(i, r.w);
      energy[k] += v * v;
      mass[k] += u * v;
      continue;
    }
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w);
    if (gray[i] < 150 && pointInRect({ x, y }, s.center)) inside++;
    n++;
    err += e;
    high += Number(e > 48);
    a += u * u;
    b += v * v;
    cross += u * v;
  }
  const tones = energy.map((v, k) => mass[k] / Math.max(1, v));
  const corr = cross / Math.sqrt(Math.max(1, a * b));
  return (
    Math.max(...tones) - Math.min(...tones) <= 0.09 &&
    n >= 1000 &&
    inside >= 32 &&
    err < 9 * n &&
    high < 0.012 * n &&
    corr > 0.955
  );
}

function outlines(s: Reading, { distance, radius, dark }: Print) {
  const { gray, prediction, allowed } = s;
  let holes = 0,
    white = 0;
  for (let i = 0; i < allowed.length; i++) {
    if (distance[i] > radius) allowed[i] = 0;
    if (!allowed[i]) continue;
    if (gray[i] >= 224 && prediction[i] < 150) holes++;
    if (distance[i] > 1 && distance[i] <= 2.5 && gray[i] > 235) white++;
  }
  return holes >= 0.05 * dark && white >= 0.25 * dark;
}
function patch(s: Reading, ink: Print) {
  const { bounds, gray, prediction, allowed } = s;
  if (!outlines(s, ink) || !agrees(s, allowed)) return;
  const pixels = new Uint8Array(gray.length * 3);
  for (let i = 0; i < allowed.length; i++) {
    if (!allowed[i]) continue;
    if (Math.abs(gray[i] - prediction[i]) <= 8) allowed[i] = 0;
    else pixels.fill(prediction[i], 3 * i, 3 * i + 3);
  }
  return { bounds, data: allowed, pixels };
}

function directPaper(o: PaperSelection, b: TranslationBlock, plan: FluxPlan) {
  const measured = plan.speechBubble
    ? measureCompactBalloon(o, b, plan)
    : measureOutlinedDialogue(o, b, plan);
  return measured ?? measureBoxedCaption(o, b, plan);
}
/** Only after the plan has been protected. A clipped automatic reading
 * without a balloon requires its own full outline and ownership proof. */
export function measureScreenedDialogue(
  o: PaperSelection,
  b: TranslationBlock,
  plan: FluxPlan,
  supplemental: readonly { bounds: Rect }[] = [],
) {
  const direct = directPaper(o, b, plan);
  if (direct && !supplemental.some((p) => touches(p.bounds, direct.bounds)))
    return direct;
  if (supplemental.length || !eligible(o, b, plan) || !initial(o, b)) return;
  const word = bboxToPixelRect(b.bbox, o.page);
  const screen = measuredScreen(o, b, plan, word);
  if (screen || !automaticQwenDialogue(o, b)) return screen;
  const bounds = expandRect(word, o.width, o.height, 10);
  const column = measureQwenColumnPaper(o, b, word, bounds, (pause) =>
    register(o, b, plan, word, bounds, pause ? "pause" : "crossing"),
  );
  if (column && translatedQwenPage(o, bboxToPixelRect)) return column;
}
function measuredScreen(
  o: PaperSelection,
  b: TranslationBlock,
  plan: FluxPlan,
  word: Rect,
) {
  const frame = expandRect(word, o.width, o.height, 14);
  if (
    frame.w !== word.w + 28 ||
    frame.h !== word.h + 28 ||
    frame.w * frame.h > 65536 ||
    Math.min(word.w, word.h) < 24
  )
    return;
  if (!possible(o, frame)) return hatchPaper(o, b, plan, word, frame, register);
  const gray = neutralCrop(o, frame);
  if (!gray) return;
  const scope = register(o, b, plan, word, frame, "screen");
  if (!scope) return;
  const fitted = field(gray, frame);
  if (!fitted) return;
  const reading = { bounds: frame, gray, ...scope, ...fitted };
  const ink = screenPrint(reading);
  if (ink) return patch(reading, ink);
}

import type { TranslationBlock } from "../../shared/textTypes";
import { tryHatchedDialogue } from "../runtimeSupport/nativePaperRepair";
import type { FluxPlan } from "./qwenSelectedPlan";
import {
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import { freshBalloon } from "./sharedBalloonPaper";
import {
  bboxToPixelRect,
  pointInRect,
  type PixelRect as Rect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import {
  readWindowMaskPixel as read,
  resolveKoharuTypographyCoreDilationPx,
} from "./koharuTypographyMask";
import { printMaskGrid } from "./qwenPrintedPigment";
import { hatchBankSampler } from "./qwenHatchBanks";
import { dominantHatchAngle, hatchOrientation } from "./qwenHatchDirection";

type Scope = {
  text: Uint8Array;
  allowed: Uint8Array;
  core: Uint8Array;
  center: Rect;
  box: readonly number[];
};
type Register = (
  o: PaperSelection,
  b: TranslationBlock,
  plan: FluxPlan,
  word: Rect,
  frame: Rect,
  kind: "screen",
) => Scope | undefined;

function bankMean(o: PaperSelection, r: Rect, y: number) {
  let sum = 0;
  for (let j = 0; j < 6; j++) {
    let p = 4 * ((y + j) * o.width + r.x) + 1;
    for (let x = 0; x < r.w; x++, p += 4) sum += o.bitmap[p];
  }
  return sum / (r.w * 6);
}
// A full dark-to-light transition within a single narrow reading. Blank,
// flat, dotted and illustrated stocks keep the normal restoration path.
function graded(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  frame: Rect,
) {
  if (
    !o.workflowDialogueRunId ||
    b.sourceDirection !== "vertical" ||
    word.h < 2 * word.w ||
    word.w > 96 ||
    word.h < 90
  )
    return false;
  const top = bankMean(o, frame, frame.y),
    base = bankMean(o, frame, frame.y + frame.h - 6);
  return Math.min(top, base) < 55 && Math.max(top, base) > 232;
}
function sideSteps(gray: Uint8Array, { w, h }: Rect, start: number) {
  const steps = 9;
  const levels = Array.from({ length: steps }, (_, j) => {
    const lo = Math.floor((j * h) / steps),
      hi = Math.floor(((j + 1) * h) / steps);
    let sum = 0;
    for (let y = lo; y < hi; y++)
      for (let x = start; x < start + 9; x++) sum += gray[y * w + x];
    return sum / ((hi - lo) * 9);
  });
  const contrast = levels[steps - 1] - levels[0];
  if (
    Math.abs(contrast) < 155 ||
    levels.filter((x) => x > 42 && x < 225).length < 3
  )
    return;
  const direction = Math.sign(contrast);
  if (levels.every((v, j) => !j || direction * (v - levels[j - 1]) >= -22))
    return direction;
}
// Match vertical *differences*, so a smooth fade or a dark panel edge
// alone cannot establish the phase or the spacing of the hatching.
function correlation(gray: Uint8Array, { w, h }: Rect, angle: number) {
  const run = w - 16,
    shift = Math.tan(angle) * run;
  const dy = Math.floor(shift),
    frac = shift - dy;
  let xx = 0,
    yy = 0,
    xy = 0,
    count = 0;
  const last = Math.min(h - 1, h - 2 - dy);
  for (let y = Math.max(1, 1 - dy); y < last; y++)
    for (let x = 3; x <= 11; x++) {
      const i = y * w + x,
        j = i + run + dy * w;
      const a = gray[i + w] - gray[i - w];
      const b =
        (gray[j + w] - gray[j - w]) * (1 - frac) +
        (gray[j + 2 * w] - gray[j]) * frac;
      xx += a * a;
      yy += b * b;
      xy += a * b;
      count++;
    }
  if (count < 350 || Math.min(xx, yy) < count * 24 ** 2) return 0;
  return xy / Math.sqrt(xx * yy);
}
function phase(gray: Uint8Array, r: Rect, initial: number) {
  let best = initial,
    score = 0;
  // A coarser angle search can skip a stripe and pick the neighbouring period.
  for (let k = -80; k <= 80; k++) {
    const angle = initial + (Math.PI * k) / 3600;
    const value = correlation(gray, r, angle);
    if (value > score) {
      score = value;
      best = angle;
    }
  }
  if (score > 0.27) return best;
}
function orientation(gray: Uint8Array, r: Rect, distance: Float32Array) {
  const left = sideSteps(gray, r, 3);
  if (!left || left !== sideSteps(gray, r, r.w - 13)) return;
  const field = hatchOrientation(gray, r);
  const peak = dominantHatchAngle(field, gray, distance);
  if (peak === undefined) return;
  let aligned = 0,
    total = 0;
  for (let i = 0; i < gray.length; i++) {
    if (distance[i] <= 8 || field.coherence[i] < 0.8 || field.energy[i] < 19)
      continue;
    aligned += Number(Math.abs(Math.sin(field.angle[i] - peak)) < 0.14);
    total++;
  }
  if (aligned < Math.max(500, 0.82 * total)) return;
  const angle = phase(gray, r, peak);
  if (angle !== undefined) return { angle, energy: field.energy };
}
function outlined(gray: Uint8Array, distance: Float32Array) {
  let ink = 0,
    pixels = 0,
    collar = 0,
    pale = 0;
  for (let i = 0; i < gray.length; i++) {
    if (!distance[i]) {
      ink += Number(gray[i] < 96);
      pixels++;
    }
    if (distance[i] > 1 && distance[i] <= 3) {
      collar++;
      pale += Number(gray[i] > 227);
    }
  }
  return (
    ink >= Math.max(190, pixels * 0.4) && pale >= Math.max(120, collar * 0.54)
  );
}
type Field = Scope & {
  bounds: Rect;
  gray: Uint8Array;
  distance: Float32Array;
  radius: number;
  constraint: NonNullable<FluxPlan["constraint"]>;
  balloon: NonNullable<ReturnType<typeof freshBalloon>>;
};
// A concave gap between two letter masks may still contain the white
// knockout. Never cross the text box, owner or protected constraint.
function insideText(box: Scope["box"], x: number, y: number) {
  return (
    x + 0.5 >= box[0] &&
    y + 0.5 >= box[1] &&
    x + 0.5 < box[2] &&
    y + 0.5 < box[3]
  );
}
function gap(s: Field, i: number) {
  const { bounds: r, core, box, radius } = s;
  const x = r.x + (i % r.w),
    y = r.y + Math.floor(i / r.w);
  if (
    core[i] ||
    s.distance[i] > 2 * radius ||
    !pointInRect({ x, y }, s.center) ||
    !read(s.constraint, x, y)
  )
    return false;
  if (!insideText(box, x, y)) return false;
  const end = (step: number) => {
    for (let k = 1; k <= 4 * radius; k++) if (core[i + k * step]) return k;
    return Infinity;
  };
  return end(r.w) + end(-r.w) <= 5 * radius;
}
function blend(s: Field, angle: number, energy: Float32Array) {
  const native = tryHatchedDialogue(s, angle, energy);
  if (native !== undefined) return native ?? undefined;
  const { gray, distance, radius, bounds, allowed } = s;
  const { w: width, h: height } = bounds;
  const bridges = gray.map((_, i) => Number(gap(s, i)));
  const clean = gray.map((v, i) =>
    Number(
      !bridges[i] &&
        distance[i] > radius + 1 &&
        !(distance[i] <= radius + 4 && v >= 220 && energy[i] <= 19),
    ),
  );
  const sample = hatchBankSampler(
    { gray, clean, width, height, obstacle: new Uint8Array(gray.length) },
    angle,
  );
  const pixels = new Uint8Array(gray.length * 3);
  let extra = 0,
    changed = 0;
  for (let i = 0; i < gray.length; i++) {
    if (!allowed[i] && !bridges[i]) continue;
    if (
      !read(s.balloon, bounds.x + (i % width), bounds.y + Math.floor(i / width))
    )
      return;
    const v = sample(i % width, Math.floor(i / width));
    if (v === undefined) return;
    const level = Math.min(255, Math.max(0, Math.round(v)));
    if (!allowed[i]) {
      if (gray[i] < 218 || gray[i] - level < 8) continue;
      extra++;
    }
    allowed[i] = 1;
    pixels.fill(level, i * 3, i * 3 + 3);
    changed++;
  }
  if (extra <= changed * 0.035) return { bounds, data: allowed, pixels };
}

export function hatchPaper(
  o: PaperSelection,
  b: TranslationBlock,
  plan: FluxPlan,
  word: Rect,
  bounds: Rect,
  register: Register,
) {
  if (!plan.constraint || !graded(o, b, word, bounds)) return;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const scope = register(o, b, plan, word, bounds, "screen");
  if (!scope || !translatedQwenPage(o, bboxToPixelRect)) return;
  const balloon = freshBalloon(o, b, word);
  if (!balloon) return;
  const { w, h } = bounds;
  const distance = printMaskGrid(w, h).distance(scope.text);
  if (!outlined(gray, distance)) return;
  const proof = orientation(gray, bounds, distance);
  if (!proof) return;
  const radius = resolveKoharuTypographyCoreDilationPx(b, o.page);
  const field = {
    ...scope,
    bounds,
    gray,
    distance,
    radius,
    constraint: plan.constraint,
    balloon,
  };
  return blend(field, proof.angle, proof.energy);
}

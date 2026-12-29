import { measureSplitTitle, reviewedDisplay } from "./ideogramSplitTitle";
import { reviewedInk } from "./ideogramReviewedInk";
import { completeRepeatedSound } from "./ideogramRepeatedSound";
import type { TitleInput } from "./ideogramReviewedTitle";
import { measureSelectedTitle } from "./ideogramSelectedTitle";
import {
  measureIdeogramDisplay,
  measureDisplayLayer,
} from "./ideogramDisplayInk";
import {
  separateSoundReading,
  completeSelectedBrush,
  completeClippedBrush,
} from "./ideogramBrushEdges";
import {
  selectedInkPlan,
  type FluxPlan,
  type FluxPlanOptions,
} from "./qwenSelectedPlan";
import { resolvePatternFluxCompositePlan } from "./patternFluxCompositePlan";
import { inkBands, measuredSound, type Ink } from "./ideogramInk";
import { screenLines, transferScreen } from "./ideogramScreen";
import type { ComicPageDetection } from "../bubbleLayout/contracts";
import { recoverQwenDisplayMask } from "./qwenUndetectedDisplay";
import {
  trimWindowMask,
  nativeKoharuTextInstance,
  readWindowMaskPixel,
} from "./koharuTypographyMask";

type Rect = FluxPlanOptions["sourceRect"];
type Options = FluxPlanOptions & { bitmap: Buffer };
type Screen = NonNullable<ReturnType<typeof transferScreen>>;
type Lines = ReturnType<typeof screenLines>;

// Match the original instance or its measured brush strokes before feathering.
// The face must cover most of the detected ink and stay inside the selection.
function sameSound(
  measured: FluxPlan["modelMask"],
  detected: FluxPlan["modelMask"],
  selection: Rect,
) {
  const { bounds, data } = measured;
  let shared = 0,
    area = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    area++;
    const x = bounds.x + (i % bounds.w),
      y = bounds.y + Math.floor(i / bounds.w);
    if (
      x < selection.x ||
      y < selection.y ||
      x >= selection.x + selection.w ||
      y >= selection.y + selection.h
    )
      return false;
    shared += Number(readWindowMaskPixel(detected, x, y) > 0);
  }
  const ink = detected.data.reduce((total, on) => total + on, 0);
  return shared >= 0.75 * area && shared >= 0.9 * ink;
}

function registeredSound(image: Options, plan: FluxPlan) {
  if (!plan.usesTypographySegmentation && !plan.measuredBrush) return;
  const measured = measuredSound(image, plan);
  if (measured || !plan.measuredBrush) return measured;
  // A white knockout over screentone can leave the brush mask wider than the
  // visible stroke. Require repeating dots interrupted along the actual rim.
  const face = recoverQwenDisplayMask(image.bitmap, image, image.sourceRect);
  if (face) return completeDotBorder(image, selectedInkPlan(face));
}

function isolatedPrint(image: Options, plan: FluxPlan) {
  const { segmentation } = image;
  if (!segmentation || segmentation.contextualText?.size) return;
  const marks = segmentation.detections.filter((d) => d.label !== "panel");
  if (!marks.length)
    return measuredSound(image, plan) ?? completeDotBorder(image, plan);
  if (marks.length === 1) return matchingSound(image, plan, marks[0]);
}

function matchingSound(
  image: Options,
  plan: FluxPlan,
  mark: ComicPageDetection,
) {
  if ((mark.label !== "text" && mark.label !== "onomatopoeia") || !mark.mask)
    return;
  const candidate = registeredSound(image, plan);
  if (!candidate) return;
  if (
    plan.measuredBrush &&
    sameSound(candidate.modelMask, plan.modelMask, image.sourceRect)
  )
    return candidate;
  const detected = nativeKoharuTextInstance(mark, image, mark.label);
  if (detected && sameSound(candidate.modelMask, detected, image.sourceRect))
    return candidate;
}

// The caller excludes a user-owned erase mask before enabling measurement.
// Keep the selected balloon and ordinary dialogue on the common path.
function selectedSound(options: FluxPlanOptions, measure?: boolean) {
  if (
    !measure ||
    !options.bitmap ||
    !options.conditionOnTypography ||
    !options.segmentation ||
    options.block.textRole !== "sound" ||
    options.block.bubbleLayout ||
    options.regionOnly ||
    options.fallbackConstraint ||
    options.outlinedReading ||
    options.selectedBalloonConstraint
  )
    return;
  return { ...options, bitmap: options.bitmap };
}
function hasReading(options: Options, r = options.sourceRect, gap = 0) {
  return options.segmentation?.detections.some((d) => {
    if (d.label === "panel") return false;
    const [a, b, c, e] = d.box;
    return (
      a < r.x + r.w + gap &&
      b < r.y + r.h + gap &&
      c > r.x - gap &&
      e > r.y - gap
    );
  });
}

function mayHaveOutlinedRow(options: Options, plan: FluxPlan) {
  const { w, h } = options.sourceRect;
  return (
    !plan.masthead &&
    w >= 1.8 * h &&
    !options.segmentation?.detections.length &&
    options.page.blocks.length > 1
  );
}
function independentDisplay(options: Options, plan: FluxPlan) {
  const { w, h } = options.sourceRect;
  const nearby = hasReading(options) ? options : undefined;
  if (
    plan.modelMask !== plan.compositeMask ||
    (nearby && plan.modelMask !== options.regionMask) ||
    Math.max(w, h) < 0.32 * options.width
  )
    return false;
  const ordinary =
    plan.modelMask === options.regionMask
      ? options.width * options.height > 1024 ** 2
      : plan.constraint === plan.modelMask &&
        w >= 0.5 * options.width &&
        w >= 1.4 * h;
  const row = mayHaveOutlinedRow(options, plan);
  if (ordinary || row) return { ordinary, row, nearby };
}

// Keep title bands, supplied readings and ambiguous detections on their existing paths.
function colourCandidate(options: Options, plan: FluxPlan) {
  if (
    plan.measuredBrush ||
    plan.titleBand ||
    plan.isolatedTitleStock ||
    plan.washedTitle !== undefined
  )
    return false;
  const { w, h } = options.sourceRect;
  if (
    Math.min(w, h) < 76 ||
    w * h > 850000 ||
    options.segmentation?.contextualText?.has(options.block.id)
  )
    return false;
  if (!plan.usesTypographySegmentation)
    return independentDisplay(options, plan);
  if (hasFeather(options, plan))
    return { ordinary: true, row: false, nearby: undefined };
}
function hasFeather(options: Options, plan: FluxPlan) {
  const { w, h } = options.sourceRect;
  return (
    !!plan.constraint &&
    plan.featherPx >= 12 &&
    Math.max(w, h) >= 0.15 * options.width
  );
}

function resolveBrush(
  options: FluxPlanOptions,
  brush: Parameters<typeof completeSelectedBrush>[2],
) {
  const plan = resolvePatternFluxCompositePlan(options);
  const selected = selectedSound(options, true);
  return selected && !plan.speechBubble
    ? (completeSelectedBrush(selected, plan, brush) ?? plan)
    : plan;
}
function measureDisplay(
  image: Options,
  plan: FluxPlan,
  bounds?: Rect,
  review?: TitleInput,
) {
  const scope = colourCandidate(image, plan);
  if (!scope || (!bounds && !scope.ordinary)) return;
  const layer = measureDisplayLayer(image, plan);
  if (!layer) return;
  const keyline = scope.row && layer.white >= 0.16;
  if (!scope.ordinary && !keyline) return;
  const title =
    bounds && measureSelectedTitle(image, plan, layer, bounds, keyline);
  // A wide selection can graze another text box. In that case only a
  // separately measured colour panel with a clear gap can own the edit.
  if (title) return titlePlan(title, keyline, scope.nearby);
  if (scope.ordinary && !scope.nearby)
    return chooseDisplay(image, plan, layer, bounds, review);
}
function chooseDisplay(
  image: Options,
  plan: FluxPlan,
  layer: NonNullable<ReturnType<typeof measureDisplayLayer>>,
  bounds?: Rect,
  review?: TitleInput,
) {
  if (!reviewedDisplay(image, bounds, review))
    return measureIdeogramDisplay(image, plan, layer);
  return (
    measureIdeogramDisplay({ ...image, reviewedRow: true }, plan, layer) ??
    measureSplitTitle(image, plan, layer, trimWindowMask)
  );
}
function titlePlan(
  title: NonNullable<ReturnType<typeof measureSelectedTitle>>,
  keyline: boolean,
  nearby?: Options,
) {
  const mask = trimWindowMask(title);
  if (nearby && hasReading(nearby, mask.bounds, 7)) return;
  if (title.modelCore) {
    const core = trimWindowMask({
      bounds: title.bounds,
      data: title.modelCore,
    });
    return {
      ...selectedInkPlan({ ...core, ideogramPrint: "glow" }, mask),
      usesTypographySegmentation: true,
    };
  }
  return selectedInkPlan(
    keyline ? { ...mask, ideogramPrint: "keyline" } : mask,
  );
}
export function resolvePrintSelection(
  options: FluxPlanOptions & { displayBounds?: Rect },
  measure?: boolean,
  brush?: Parameters<typeof completeSelectedBrush>[2],
  review?: TitleInput,
): FluxPlan & {
  spotFace?: FluxPlan["modelMask"];
  foil?: import("./ideogramFoil").Foil;
} {
  if (brush && !measure) return resolveBrush(options, brush);
  const selected = selectedSound(options, measure);
  const base = resolvePatternFluxCompositePlan(
    selected ? separateSoundReading(selected) : options,
  );
  const plan = completeRepeatedSound(options, base, review);
  if (!selected || plan.speechBubble) return plan;
  const small =
    selected.page.blocks.length === 1 &&
    selected.width * selected.height <= 1024 ** 2
      ? isolatedPrint(selected, plan)
      : undefined;
  return (
    small ??
    completeClippedBrush(selected, plan) ??
    reviewedInk(selected, plan, options.displayBounds, review) ??
    measureDisplay(selected, plan, options.displayBounds, review) ??
    plan
  );
}

function printSupport(src: Buffer, stencil: Uint8Array) {
  let n = 0,
    dark = 0,
    bright = 0;
  for (let i = 0; i < stencil.length; i++) {
    const p = i * 4,
      v = src[p];
    if (src[p + 3] !== 255 || v !== src[p + 1] || v !== src[p + 2]) return;
    if (!stencil[i]) continue;
    n++;
    if (v < 80) dark++;
    if (v > 245) bright++;
  }
  if (n >= 1600 && dark >= 0.09 * n && bright >= 0.09 * n) return n;
}

function measuredScreen(options: Options, core: FluxPlan["modelMask"]) {
  const { width, height, bitmap: original } = options;
  const { bounds: b, data } = core;
  if (!data.some(Boolean) || b.w * b.h > 240000) return;
  const stencil = new Uint8Array(width * height);
  for (let y = 0; y < b.h; y++)
    stencil.set(data.subarray(y * b.w, (y + 1) * b.w), (b.y + y) * width + b.x);
  const n = printSupport(original, stencil);
  if (!n) return;
  const bands = Array.from(inkBands(stencil, width, height, 4));
  const crop = { width, height, original, stencil: bands[3].expanded };
  const screen = transferScreen(crop, original);
  if (!screen || screen.damage > 24 || screen.paper < 236) return;
  const dominant = Array.from(
    screen.hist.slice(0, screen.dot - 36),
    (num, shade) => ({ num, shade }),
  ).sort((a, b) => b.num - a.num)[0];
  const lines =
    dominant?.num >= 240 ? screenLines(crop, dominant.shade) : undefined;
  return { screen, crop, lines, bands, n };
}

function washedDot(
  g: number,
  target: number,
  d: number,
  i: number,
  screen: Screen,
  lines: Lines,
) {
  const { paper, dot } = screen;
  return (
    g >= Math.max(96, dot - 55) &&
    (d <= 2 ||
      (g >= dot + 5 && target === dot) ||
      lines?.both(i) ||
      (g < paper - 3 && g !== dot))
  );
}

function washedRing(
  d: number,
  count: number,
  expected: number,
  pale: number,
  washed: number,
) {
  if (expected < 20 || pale < 0.8 * count || washed < 0.2 * expected)
    return false;
  return d > 1 || (washed >= 0.8 * expected && pale >= 0.88 * count);
}
function ring(
  guide: { screen: Screen; crop: Ink; lines: Lines },
  b: Rect,
  box: Rect,
  {
    d,
    expanded,
    previous,
  }: NonNullable<ReturnType<typeof measuredScreen>>["bands"][number],
) {
  const { screen, crop, lines } = guide;
  const { field, xStep, yStep, paper, dot } = screen;
  let count = 0,
    washed = 0,
    expected = 0,
    pale = 0;
  const candidates = [];
  for (
    let y = Math.max(b.y, box.y);
    y < Math.min(b.y + b.h, box.y + box.h);
    y++
  )
    for (
      let x = Math.max(b.x, box.x);
      x < Math.min(b.x + b.w, box.x + box.w);
      x++
    ) {
      const i = y * crop.width + x;
      if (!expanded[i] || previous[i]) continue;
      count++;
      const g = crop.original[4 * i],
        target = field[(y % yStep) * xStep + (x % xStep)];
      if (g > paper - 6) pale++;
      if (target === dot) {
        expected++;
        washed += Number(g > dot + 5);
      }
      if (washedDot(g, target, d, i, screen, lines))
        candidates.push((y - b.y) * b.w + x - b.x);
    }
  if (washedRing(d, count, expected, pale, washed)) return candidates;
}

function completeDotBorder(options: Options, plan: FluxPlan) {
  const core = plan.modelMask;
  if (plan.featherPx || plan.constraint !== core || plan.compositeMask !== core)
    return;
  const guide = measuredScreen(options, core);
  if (!guide) return;
  const next = core.data.slice();
  let added = 0;
  for (const band of guide.bands) {
    const candidates = ring(guide, core.bounds, options.sourceRect, band);
    if (!candidates) break;
    for (const k of candidates) next[k] = 1;
    added += candidates.length;
  }
  if (!added || added > 0.13 * guide.n) return;
  const upgraded = { ...core, data: next };
  return {
    ...plan,
    modelMask: upgraded,
    compositeMask: upgraded,
    constraint: upgraded,
  };
}

import { fillEnclosedMaskHoles } from "../bubbleLayout/bubbleMaskComponents";
import { sameSoundFrame } from "../ideogramReviewedSound";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import {
  contains,
  freshTitleSelection,
  manualTitle,
  separate,
  type TitleInput,
} from "./ideogramReviewedTitle";
import { captionParts, matchesSingleSelection } from "./ideogramSoundTip";
import { unionWindowMasks } from "./koharuTypographyMask";
import {
  bboxToPixelRect,
  mergeMaskIntoPage,
  type PixelRect as Rect,
} from "./maskGeometry";
import type { PatternMaskContext } from "./patternMaskContext";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { distanceToMask } from "./pageMaskComposite";

type Input = TitleInput &
  Parameters<typeof matchesSingleSelection>[0] & {
    bitmap: Buffer;
    measureIdeogramOutline?: boolean;
    hasProtectedMask?: boolean;
    workflowDialogueRunId?: string;
  };
type Block = Input["page"]["blocks"][number];
type Header = ReturnType<typeof scan>;
type Part = ReturnType<typeof captionParts>[number];

function single(c: PatternMaskContext) {
  return (
    !c.sourceGlyphEvidence.length &&
    !c.coverChecks &&
    c.reviewedTitle === undefined &&
    c.usesKoharuTypographyComposite &&
    c.validationBlockIds.length === 1 &&
    c.inpaintWindowMasks.length === 1 &&
    !c.inpaintSpeechBubbleWindows[0]
  );
}
function enabled(o: Input) {
  return (
    o.measureIdeogramOutline &&
    !o.hasProtectedMask &&
    o.mode === "flux-region" &&
    o.conditionOnTypography &&
    !o.workflowDialogueRunId &&
    o.width === o.page.width &&
    o.height === o.page.height &&
    o.bitmap.length === 4 * o.width * o.height
  );
}

function approved(o: Input, b: Block) {
  if (
    b.textRole !== "sound" ||
    b.sourceDirection !== "horizontal" ||
    b.rotationDeg ||
    b.perspectiveTransform ||
    b.curveLayout ||
    b.warpTransform ||
    !freshTitleSelection(o, b, true) ||
    !matchesSingleSelection(o, b, true)
  )
    return;
  return manualTitle(o.page, b);
}
function selected(o: Input, b: Block) {
  const manual = approved(o, b);
  if (
    !manual ||
    !sameSoundFrame(b.bbox, manual) ||
    (b.renderBbox && !sameSoundFrame(b.renderBbox, manual))
  )
    return;
  // A second line of credits provides an independent end to the title.
  if (
    !/(?:原作|原案|漫画|作画|イラスト|Story\s+by|Illustrated\s+by|그림|원작|작화)/iu.test(
      b.sourceText,
    )
  )
    return;
  const f = bboxToPixelRect(manual, o.page, "center");
  if (
    Math.min(f.w, f.h) < 128 ||
    f.w * f.h > 850000 ||
    o.page.blocks.some(
      (p) => p.id !== b.id && !separate(bboxToPixelRect(p.bbox, o.page), f),
    )
  )
    return;
  return f;
}

function heading(o: Input, f: Rect) {
  const s = o.typographySegmentation;
  if (
    !s ||
    s.imageWidth !== o.width ||
    s.imageHeight !== o.height ||
    s.contextualText?.size
  )
    return;
  const marks = s.detections
    .filter((d) => {
      const [x, y, r, e] = d.box;
      return (
        d.label !== "panel" &&
        x < f.x + f.w &&
        y < f.y + f.h &&
        r > f.x &&
        e > f.y
      );
    })
    .sort((a, b) => a.box[1] - b.box[1]);
  if (marks.length !== 2 || marks.some((d) => d.label !== "text" || !d.mask))
    return;
  return rows(f, marks[0].box, marks[1].box);
}
function rows(f: Rect, top: readonly number[], below: readonly number[]) {
  const [x, y, right, end] = top,
    [left, start, r, bottom] = below;
  if (
    end >= start ||
    end - y < 0.35 * f.h ||
    right - x < 0.58 * f.w ||
    y < f.y - 0.05 * f.h ||
    y > f.y + 0.16 * f.h ||
    start < f.y + 0.5 * f.h ||
    r - left < 0.25 * f.w ||
    bottom < f.y + 0.85 * f.h ||
    Math.min(x, left) < f.x - 0.05 * f.w ||
    Math.max(r, right) > f.x + 1.05 * f.w ||
    bottom > f.y + 1.05 * f.h
  )
    return;
  return { ...f, h: Math.floor(end + 0.6 * (start - end)) - f.y };
}

function scan(o: Input, c: PatternMaskContext, r: Rect) {
  const { w, h } = r,
    ink = projectWindowMask(c.inpaintWindowMasks[0], r);
  const owned = projectWindowMask(c.inpaintCompositeMasks[0], r);
  const colour = new Uint8Array(ink.length),
    dark = new Uint8Array(ink.length);
  let total = 0,
    matched = 0,
    missing = 0,
    outside = 0,
    shade = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        j = 4 * ((y + r.y) * o.width + r.x + x);
      const a = o.bitmap[j],
        b = o.bitmap[j + 1],
        d = o.bitmap[j + 2];
      const high = Math.max(a, b, d);
      if (high - Math.min(a, b, d) >= 28) {
        colour[i] = 1;
        total++;
        matched += Number(!!ink[i]);
        missing += Number(!owned[i]);
      } else if (high < 150) dark[i] = 1;
      if (!owned[i]) {
        outside++;
        shade += Number(high < 163);
      }
    }
  return { r, owned, colour, dark, matched, total, missing, outside, shade };
}

function inside(p: Part, f: Header) {
  const { rect: r, data } = p;
  let pixels = 0;
  for (let y = 0; y < r.h; y++)
    for (let x = 0; x < r.w; x++) {
      if (data[y * r.w + x] && f.owned[(y + r.y) * f.r.w + x + r.x]) pixels++;
    }
  return pixels >= p.area * 0.76;
}

function adjacent(a: Rect, b: Rect) {
  const gap = b.x - a.x - a.w;
  return (
    gap >= -0.12 * a.h &&
    gap <= 0.48 * a.h &&
    b.h >= 0.66 * a.h &&
    b.h <= 1.52 * a.h &&
    Math.abs(b.y + 0.5 * b.h - a.y - 0.5 * a.h) < 0.23 * a.h
  );
}

// On a bright page the detector may stop at the last coloured character
// while the same printed line continues in black. Extend only an uninterrupted
// baseline anchored by multiple already owned glyphs.
function alignedTail(f: Header) {
  const {
    r: { w, h },
    dark,
  } = f;
  const parts = captionParts(dark, w, h, Math.ceil(0.0018 * h * h))
    .filter(
      ({ rect: r, area }) =>
        r.h >= 0.12 * h &&
        r.h <= 0.36 * h &&
        r.w >= r.h * 0.43 &&
        r.w <= 1.34 * r.h &&
        area < 0.7 * r.w * r.h &&
        r.x > 0 &&
        r.y > 0 &&
        r.x + r.w < w &&
        r.y + r.h < h,
    )
    .sort((a, b) => a.rect.x - b.rect.x);
  const anchors: Part[] = [],
    loose: Part[] = [];
  for (const p of parts) (inside(p, f) ? anchors : loose).push(p);
  if (!loose.length || loose.length > 3) return;
  const start = anchors.find(
    (a) =>
      adjacent(a.rect, loose[0].rect) &&
      anchors.some((b) => adjacent(b.rect, a.rect)),
  );
  if (
    !start ||
    loose.some((p, i) => i > 0 && !adjacent(loose[i - 1].rect, p.rect))
  )
    return;
  const { rect: last } = loose[loose.length - 1];
  const left = start.rect.x,
    right = last.x + last.w;
  const top =
    Math.min(start.rect.y, ...loose.map((p) => p.rect.y)) - 0.19 * start.rect.h;
  const bottom =
    Math.max(...loose.map((p) => p.rect.y + p.rect.h)) + 0.19 * start.rect.h;
  return (x: number, y: number) =>
    x >= left && x < right && y >= top && y < bottom;
}

function completeLightPrint(f: Header) {
  const {
    r: { w, h },
    dark,
    colour,
    owned,
  } = f;
  if (f.missing || !f.shade || f.shade > 0.045 * f.outside) return;
  const row = alignedTail(f);
  if (!row) return;
  const data = colour.slice();
  let stray = 0;
  for (let i = 0; i < dark.length; i++) {
    if (!dark[i]) continue;
    const x = i % w,
      y = Math.floor(i / w);
    if (owned[i] || row(x, y)) data[i] = 1;
    else stray++;
  }
  if (stray > 0.001 * w * h) return;
  return dilateBinaryMaskDisk(data, w, h, Math.min(40, Math.round(0.14 * h)));
}

// On illustrated stock only reclaim saturated ink close to the registered
// strokes and tiny white counters inside them. Never widen its hard limit.
function completeColour(f: Header, hard: Uint8Array) {
  const {
    r: { w, h },
    colour,
    owned,
    missing,
  } = f;
  if (missing < 0.0004 * w * h || missing > f.total * 0.08) return;
  const near = distanceToMask(owned, w, h);
  if (colour.some((v, i) => v && (!hard[i] || near[i] > 0.066 * h))) return;
  const radius = Math.min(7, Math.max(2, Math.round(0.023 * h)));
  const ink = dilateBinaryMaskDisk(colour, w, h, radius);
  const closed = fillEnclosedMaskHoles(ink, w, h);
  return closed.map((v, i) => Number(v && hard[i] && near[i] <= 0.075 * h));
}
function extra(f: Header, c: PatternMaskContext) {
  const {
    r: { w, h },
    total,
    matched,
  } = f;
  if (total < 0.045 * w * h || total > 0.6 * w * h || matched < 0.54 * total)
    return;
  const hard = c.inpaintWindowConstraints[0];
  const ids = c.inpaintWindowGroupIds[0];
  if (hard === c.inpaintCompositeMasks[0]) {
    if (
      ids.length === 1 &&
      ids[0] === "qwen-printed-art" &&
      !c.inpaintCompositeFeatherPx[0]
    )
      return completeLightPrint(f);
  } else if (hard && !ids.length && c.inpaintCompositeFeatherPx[0] > 0) {
    return completeColour(f, projectWindowMask(hard, f.r));
  }
}

// The existing Ideogram crop already covers the heading. Keep its model input,
// window, bylines and every pixel outside the reviewed frame unchanged.
export function completeTitlePigment(o: Input, c: PatternMaskContext) {
  if (!enabled(o) || !single(c)) return;
  const b = o.page.blocks.find((q) => q.id === c.validationBlockIds[0]);
  const frame = b && selected(o, b);
  const r = frame && heading(o, frame);
  if (!r || !contains(c.inpaintWindows[0], r)) return;
  const f = scan(o, c, r);
  const data = extra(f, c);
  if (!data) return;
  const previous = c.inpaintCompositeMasks[0];
  const combined = unionWindowMasks(previous, { bounds: r, data });
  if (previous === c.inpaintWindowConstraints[0])
    c.inpaintWindowConstraints[0] = combined;
  if (previous === c.validationWindowMasks[0])
    c.validationWindowMasks[0] = combined;
  c.inpaintCompositeMasks[0] = combined;
  mergeMaskIntoPage(c.pageMask, o.width, r, data);
}

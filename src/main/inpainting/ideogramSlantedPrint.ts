import { sameSoundFrame } from "../ideogramReviewedSound";
import type { PixelRect as Rect, bboxToPixelRect } from "./maskGeometry";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { captionParts, matchesSingleSelection } from "./ideogramSoundTip";
import {
  contains,
  freeTitleArea,
  manualTitle,
  type TitleInput,
  type TitlePlan,
} from "./ideogramReviewedTitle";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import {
  nativeKoharuTextInstance,
  trimWindowMask,
} from "./koharuTypographyMask";
import { shapeAgreement } from "./qwenRepeatedGlyphs";
import { distanceToMask } from "./pageMaskComposite";
type Input = TitleInput &
  Parameters<typeof matchesSingleSelection>[0] & {
    hasProtectedMask?: boolean;
    protectedMask?: Uint8Array;
    workflowDialogueRunId?: string;
  };
type Block = TitleInput["page"]["blocks"][number];
type Seg = NonNullable<TitleInput["typographySegmentation"]>;
type Field = { image: Buffer; frame: Rect; stride: number };
type Part = ReturnType<typeof captionParts>[number];
type Projection = ReturnType<typeof axes>;
type Bounds = typeof bboxToPixelRect;
function altered(b: Block, o: Input) {
  return (
    b.rotationDeg ||
    b.curveLayout ||
    b.warpTransform ||
    b.perspectiveTransform ||
    o.hasProtectedMask ||
    o.protectedMask
  );
}
function protectedPage(o: Input) {
  const { page: p } = o;
  return (
    o.workflowDialogueRunId ||
    !freeTitleArea(o) ||
    p.inpaintedImagePath ||
    p.inpaintMaskPath ||
    p.maskProvenance ||
    p.erasedWorkflowRegions ||
    p.translationCompletion?.erasedBlockIds?.length
  );
}
function approved(o: Input, b: Block) {
  const { page: p } = o;
  if (
    !matchesSingleSelection(o, b, true) ||
    b.textRole !== "sound" ||
    !b.translatedText?.trim() ||
    b.sourceText.trim().length < 14
  )
    return false;
  if (altered(b, o)) return false;
  const frame = manualTitle(p, b);
  return (
    !!frame &&
    sameSoundFrame(frame, b.bbox) &&
    (!b.renderBbox || sameSoundFrame(b.renderBbox, b.bbox))
  );
}
function suitable(o: Input, plan: TitlePlan, f: Rect) {
  const { w, h } = f;
  return (
    w > 146 &&
    h > 2 * w &&
    h <= 4.5 * w &&
    w * h <= 1300000 &&
    o.mode === "flux-region" &&
    o.conditionOnTypography &&
    !plan.speechBubble &&
    plan.usesTypographySegmentation &&
    !!plan.constraint &&
    contains(plan.constraint.bounds, f) &&
    contains(plan.modelMask.bounds, f)
  );
}
function selected(o: Input) {
  const { page: p, typographySegmentation: t } = o;
  if (protectedPage(o)) return;
  if (
    o.bitmap?.length === 4 * o.width * o.height &&
    p.width === o.width &&
    p.height === o.height &&
    t?.imageWidth === o.width &&
    t.imageHeight === o.height &&
    !t.contextualText?.size
  )
    return t;
}
// The selected title can cross the empty corner of a tilted caption.
// Reserve the entire neighboring block unless its own detector covers it.
function aligned(a: Rect, b: Rect) {
  const right = Math.max(a.x + a.w, b.x + b.w) - Math.min(a.x, b.x);
  const bottom = Math.max(a.y + a.h, b.y + b.h) - Math.min(a.y, b.y);
  return right * bottom < 1.18 * Math.min(a.w * a.h, b.w * b.h);
}
function overlap(r: Rect, f: Rect, edge = 0) {
  return (
    r.x < f.x + f.w + edge &&
    r.y < f.y + f.h + edge &&
    r.x + r.w + edge > f.x &&
    r.y + r.h + edge > f.y
  );
}
function registered(s: Seg, frame: Rect, peers: Rect[]) {
  const { w, h } = frame,
    others = new Uint8Array(w * h);
  let accent: Uint8Array | undefined;
  const printed: Rect[] = [];
  for (const d of s.detections) {
    if (d.label === "panel") continue;
    const [x, y, right, bottom] = d.box,
      r = { x, y, w: right - x, h: bottom - y };
    if (!overlap(r, frame)) continue;
    const layer = typeMask(s, d, frame);
    if (!layer) return;
    if (d.label === "onomatopoeia") {
      if (accent || y < frame.y + h * 0.55) return;
      accent = layer;
    } else {
      printed.push(r);
      for (let i = 0; i < layer.length; i++) others[i] |= layer[i];
    }
  }
  if (!accent || !peers.every((r) => printed.some((p) => aligned(r, p))))
    return;
  return { accent, others };
}
function typeMask(s: Seg, d: Seg["detections"][number], r: Rect) {
  if ((d.label !== "text" && d.label !== "onomatopoeia") || !d.mask) return;
  const m = nativeKoharuTextInstance(
    d,
    { width: s.imageWidth, height: s.imageHeight },
    d.label,
  );
  if (!m || m.data.reduce((n, v) => n + Number(!!v), 0) < 0.07 * m.data.length)
    return;
  const a = projectWindowMask(m, r);
  if (a.some(Boolean)) return a;
}
function location({ frame: f, stride }: Field, i: number) {
  return 4 * ((Math.floor(i / f.w) + f.y) * stride + f.x + (i % f.w));
}
function spot(f: Field, accent: Uint8Array) {
  const p = f.image,
    avg = [0, 0, 0];
  let n = 0,
    total = 0;
  for (let i = 0; i < accent.length; i++)
    if (accent[i]) {
      total++;
      const j = location(f, i),
        hi = Math.max(p[j], p[j + 1], p[j + 2]),
        lo = Math.min(p[j], p[j + 1], p[j + 2]);
      if (hi < 190 || hi - lo < 98) continue;
      for (let k = 0; k < 3; k++) avg[k] += p[j + k];
      n++;
    }
  if (n > Math.max(0.004 * accent.length, 0.45 * total))
    return avg.map((x) => x / n);
}
function axes(f: Field, colour: number[], others: Uint8Array) {
  const p = f.image,
    spot = others.slice(),
    white = others.slice();
  for (let i = 0; i < spot.length; i++) {
    const j = location(f, i);
    spot[i] = Number(
      Math.max(
        Math.abs(colour[0] - p[j]),
        Math.abs(colour[1] - p[j + 1]),
        Math.abs(colour[2] - p[j + 2]),
      ) <= 36,
    );
    white[i] = Number(Math.min(p[j], p[j + 1], p[j + 2]) >= 243);
  }
  return { spot, white, reserve: distanceToMask(others, f.frame.w, f.frame.h) };
}
function center(r: Rect) {
  return [r.x + r.w / 2, r.y + r.h / 2];
}
function repeated(p: Part, q: Part) {
  const a = p.rect,
    b = q.rect;
  if (Math.max(Math.abs(a.w / b.w - 1), Math.abs(a.h / b.h - 1)) > 0.14)
    return false;
  return (
    shapeAgreement({ data: p.data, bounds: a }, { data: q.data, bounds: b }) >
    0.8
  );
}
function alignedPair(a: Part, b: Part, { h }: Rect) {
  const [x, y] = center(a.rect),
    [u, v] = center(b.rect);
  if (
    Math.abs(y - v) < h * 0.2 ||
    Math.abs(x - u) > 0.35 * Math.abs(v - y) ||
    !repeated(a, b)
  )
    return;
  const slope = (x - u) / (y - v),
    tip = x - slope * y;
  const unit = (a.rect.h + a.rect.w + b.rect.h + b.rect.w) / 4;
  return { slope, tip, unit };
}
// A repeated accent supplies the type size and slant independently of
// the source OCR orientation. Require the anchor in a different column.
function trace({ spot }: Projection, f: Rect, accent: Uint8Array) {
  const { w, h } = f;
  const glyphs = captionParts(spot, w, h, Math.floor(0.003 * w * h)).filter(
    ({ rect: r, area }) =>
      Math.min(r.w, r.h) > 0.12 * w &&
      Math.max(r.w, r.h) < 0.32 * w &&
      area > 0.14 * r.w * r.h,
  );
  if (glyphs.length < 2 || glyphs.length > 14) return;
  const pairs = glyphs.flatMap((a, i) =>
    glyphs.slice(i + 1).flatMap((b) => alignedPair(a, b, f) ?? []),
  );
  if (pairs.length !== 1) return;
  const { slope, tip, unit } = pairs[0];
  let total = 0,
    n = 0;
  for (let i = 0; i < spot.length; i++)
    if (accent[i] && spot[i]) {
      n++;
      total += (i % w) - slope * Math.floor(i / w);
    }
  if (n < unit * unit * 0.3) return;
  const second = total / n;
  if (
    Math.abs(tip - second) < unit * 1.15 ||
    Math.abs(tip - second) > unit * 2.2
  )
    return;
  return { slope, unit, tip, second };
}
type Axis = NonNullable<ReturnType<typeof trace>>;
function enough(ink: Uint8Array, { w, h }: Rect, u: number) {
  const lines = new Set<number>();
  let mass = 0;
  for (const part of captionParts(ink, w, h, Math.ceil(u * u * 0.08))) {
    const { rect: r, area } = part;
    if (Math.max(r.w, r.h) > u * 1.42 || area < r.w * r.h * 0.12) continue;
    lines.add(Math.floor((r.y + r.h / 2) / u));
    mass += area;
  }
  return lines.size >= 4 && mass > u * h * 0.07;
}
function imprint(p: Projection, a: Axis, r: Rect) {
  const { slope, unit: u, tip, second } = a,
    { spot, white, reserve } = p,
    { w } = r;
  const near = new Uint8Array(spot.length),
    far = near.slice();
  let bottom = 0;
  for (let i = 0; i < spot.length; i++) {
    if (!spot[i]) continue;
    const y = Math.floor(i / w),
      x = i % w;
    if (Math.abs(x - y * slope - tip) < 0.68 * u)
      bottom = Math.max(bottom, y + slope * x);
  }
  const ink = spot.map((v, i) => {
    const y = Math.floor(i / w),
      x = i % w,
      t = x - slope * y;
    const line =
      Math.abs(t - tip) <= 0.68 * u && y + slope * x <= bottom + 0.1 * u;
    if (!line && Math.abs(t - second) > 0.72 * u) return 0;
    if (reserve[i] < 0.18 * u || y + slope * x < -0.07 * u) return 0;
    (line ? near : far)[i] = white[i];
    return v || white[i];
  });
  if (enough(near, r, u) && enough(far, r, u)) return ink;
}
function planTitle(p: Projection, a: Axis, r: Rect) {
  const face = imprint(p, a, r);
  if (!face) return;
  const d = distanceToMask(face, r.w, r.h);
  const band = (reach: number) =>
    trimWindowMask({
      bounds: r,
      data: Uint8Array.from(d, (v, i) =>
        Number(v <= reach * a.unit && p.reserve[i] > 0.14 * a.unit),
      ),
    });
  return {
    core: band(0.29),
    halo: band(0.79),
    feather: Math.round(0.46 * a.unit),
  };
}
function reserveOnly(halo: Mask, peers: Block[]) {
  return (id: string, rect: Rect) => {
    if (!peers.some((p) => p.id === id)) return;
    const data = projectWindowMask(halo, rect);
    for (let i = 0; i < data.length; i++) data[i] = Number(!data[i]);
    return { bounds: rect, data };
  };
}
// The original model request already includes both columns in the crop,
// but the detector assigned only the lower accent. Never expand the model
// input or replace a complete composite with this reconstruction.
function anchorOnly(mask: Mask, f: Rect, accent: Uint8Array) {
  const bits = projectWindowMask(mask, f);
  let total = 0,
    tips = 0,
    hits = 0;
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) total++;
    if (!accent[i]) continue;
    tips++;
    if (bits[i]) hits++;
  }
  return total < 0.09 * bits.length && hits > 0.8 * tips && hits > 0.65 * total;
}
function anchored(plan: TitlePlan, f: Rect, accent: Uint8Array) {
  if (plan.modelMask.ideogramPrint || !anchorOnly(plan.modelMask, f, accent))
    return false;
  const initial = projectWindowMask(plan.compositeMask, f);
  return initial.reduce((n, v) => n + Number(!!v), 0) < 0.14 * initial.length;
}
function peerAllowed(t: Block) {
  return (
    t.textRole === "ordinary" &&
    !!t.sourceText.trim() &&
    !t.bubbleLayout &&
    !t.inpaintExcluded
  );
}
export function slantedPrint(
  o: Input,
  b: Block,
  plan: TitlePlan,
  rect: Bounds,
) {
  const f = rect(b.bbox, o.page, "center");
  if (!suitable(o, plan, f) || !approved(o, b)) return;
  const seg = selected(o);
  if (!seg || !o.bitmap) return;
  const project = (p: Block) => rect(p.bbox, o.page);
  const peers = o.page.blocks.filter(
    (t) => t.id !== b.id && overlap(project(t), f, 3),
  );
  if (peers.length > 1 || !peers.every(peerAllowed)) return;
  const masks = registered(seg, f, peers.map(project));
  if (!masks || !anchored(plan, f, masks.accent)) return;
  const field = { image: o.bitmap, stride: o.width, frame: f };
  const rgb = spot(field, masks.accent);
  if (!rgb) return;
  const p = axes(field, rgb, masks.others),
    a = trace(p, f, masks.accent);
  const outcome = a && planTitle(p, a, f);
  if (!outcome) return;
  plan.compositeMask = outcome.core;
  plan.constraint = { ...outcome.halo, slantedHalo: true };
  plan.featherPx = outcome.feather;
  return reserveOnly(outcome.halo, peers);
}

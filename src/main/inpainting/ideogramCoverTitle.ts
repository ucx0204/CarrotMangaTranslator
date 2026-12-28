import {
  canReview,
  measureManualTitle,
  isDisplay,
} from "./ideogramManualTitle";
import type {
  CoverSelection as Candidate,
  TitleGeometry,
  CoverChecks,
  TitleCheck as Check,
} from "./ideogramTitleTypes";
import { isDeepStrictEqual } from "node:util";
import {
  originalTitleRun,
  freeTitleArea,
  measuredTitlePage,
  type TitlePlan,
  type TitleInput,
} from "./ideogramReviewedTitle";
import { nativeInkSampler, titleInstance } from "./ideogramSoundTip";
import { sameSoundFrame } from "../ideogramReviewedSound";
import type { ComicPageDetection } from "../bubbleLayout/contracts";
import type { TranslationBlock as Block } from "../../shared/textTypes";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { PixelRect as Rect, bboxToPixelRect } from "./maskGeometry";

export type Peer = { id: string; ink: Mask } | CoverReserve;
type CoverReserve = (id: string, rect: Rect) => Mask | undefined;
type Page = TitleInput["page"];
type Stamp = NonNullable<ReturnType<typeof locate>>;

function authored(p: Page, b: Block) {
  const r = p.soundEffectReview;
  if (!r)
    return (
      p.analysisStatus === "idle" &&
      !p.pageWorkflow &&
      p.blocks.every((x) => x.textRole === "sound" && !x.workflowOrigin)
    );
  if (
    r.contractVersion !== 3 ||
    r.producer !== "hayai-regions-v1" ||
    r.regions.length ||
    r.regionOverrides.length ||
    r.dismissedRegionIds?.length
  )
    return false;
  return manualBinding(r, b);
}
function manualBinding(r: NonNullable<Page["soundEffectReview"]>, b: Block) {
  const matches = r.resolvedRegions.filter((v) => v.blockId === b.id);
  if (matches.length !== 1) return false;
  const [link] = matches;
  if (r.resolvedRegions.some((v) => v !== link && v.regionId === link.regionId))
    return false;
  const drafts = r.manualRegions.filter((v) => v.id === link.regionId);
  if (drafts.length !== 1) return false;
  const [manual] = drafts;
  return manual.detectorConfidence === 1 && sameSoundFrame(b.bbox, manual.bbox);
}
function untransformed(b: Block) {
  return (
    !b.warpTransform &&
    !b.perspectiveTransform &&
    !b.curveLayout &&
    b.rotationDeg === 0 &&
    (!b.renderBbox ||
      (b.renderBboxSpace === "normalized_1000" &&
        sameSoundFrame(b.renderBbox, b.bbox)))
  );
}
function plainSound(b: Block) {
  return (
    b.textRole === "sound" &&
    !b.inpaintExcluded &&
    !b.bubbleLayout &&
    !b.workflowOrigin &&
    !b.generatedLettering &&
    b.bboxSpace === "normalized_1000" &&
    untransformed(b)
  );
}
function title(o: TitleInput, b: Block, frame: Rect) {
  const { page: p, bitmap: source } = o;
  const { w, h } = frame;
  if (
    !source ||
    !plainSound(b) ||
    w * h > 350000 ||
    w * h < 1600 ||
    !authored(p, b)
  )
    return;
  const count = b.sourceText.length;
  const column = h > 1.35 * w;
  const unit = column ? h / count : w / count;
  const display = w * h >= 60000 && isDisplay(w, h, unit, column, b.sourceText);
  if (
    !display &&
    !(
      p.soundEffectReview &&
      p.blocks.some((v) => v.textRole === "ordinary" && !v.inpaintExcluded)
    )
  )
    return;
  return { b, p, frame, source, column, unit, display };
}
// Manual entry keeps idle status. Confirm an OCR-only scan, then verify
// both original stage receipts and all prior blocks in originalTitleRun.
function idleReview(p: Page) {
  const { pageWorkflow: w, maskProvenance: mask } = p;
  if (p.analysisStatus !== "idle" || p.lastError || !w) return false;

  return (
    !w.emptyDetectionKey &&
    !w.findings.length &&
    isDeepStrictEqual(w.stages, ["detect", "ocr"]) &&
    (!mask || mask === "actual-mask")
  );
}
function currentReview(o: TitleInput, p: Page, b: Block) {
  return (
    (p.analysisStatus === "completed" || idleReview(p)) &&
    !p.translationCompletion &&
    !p.translationCheckpoint &&
    !p.erasedWorkflowRegions &&
    !p.typesettingMethod &&
    (o.blockId === b.id || (o.blockIds?.length === 1 && o.blockIds[0] === b.id))
  );
}
function review(o: TitleInput, z: Candidate) {
  const { p, b } = z;
  if (!canReview(z) || !freeTitleArea(o) || o.excludedBlockIds?.length) return;
  if (!p.soundEffectReview) return [];
  if (!currentReview(o, p, b)) return;
  const words = p.blocks.filter((x) => x.textRole !== "sound");
  if (!originalTitleRun(p, words)) return;
  if (
    !p.blocks
      .filter((x) => x.textRole === "sound")
      .every((x) => plainSound(x) && authored(p, x))
  )
    return;
  return words;
}
function size(mark: ComicPageDetection) {
  const [x, y, r, b] = mark.box;
  return (r - x) * (b - y);
}
function locate(
  z: Candidate,
  mark: ComicPageDetection,
  covers: ReturnType<typeof nativeInkSampler>,
) {
  const { frame: f, p, source } = z;
  const field = titleInstance(mark, p, f);
  if (!field || !field.count) return;
  const data = new Uint8Array(f.w * f.h);
  let ink = 0,
    mono = 0,
    registered = 0;
  const polarity = [0, 0, 0, 0, 0, 0];
  for (let j = 0; j < data.length; j++) {
    const x = f.x + (j % f.w),
      y = f.y + Math.floor(j / f.w);
    if (!field.read(x, y)) continue;
    const i = (y * p.width + x) * 4;
    if (source[i + 3] !== 255) return;
    data[j] = 1;
    ink++;
    registered += covers(x, y);
    const b = source[i],
      g = source[i + 1],
      r = source[i + 2];
    mono += Number(Math.max(b, g, r) - Math.min(b, g, r) <= 30);
    for (let k = 0; k < 3; k++) {
      const d = source[i + k] - source[i + ((k + 1) % 3)];
      if (Math.abs(d) > 30) polarity[2 * k + Number(d < 0)]++;
    }
  }
  if (ink) return { mark, field, data, ink, mono, registered, polarity };
}
// Silver lettering has both dark and luminous strokes against a
// coloured print. A monochrome page is insufficient evidence.
function metallic(z: Candidate, a: Stamp) {
  const { frame: f, p, source: s } = z;
  let shade = 0,
    light = 0,
    colour = 0;
  for (let j = 0; j < a.data.length; j++) {
    const i = 4 * ((f.y + Math.floor(j / f.w)) * p.width + f.x + (j % f.w));
    const value = Math.max(s[i], s[i + 1], s[i + 2]);
    if (a.data[j]) {
      if (value <= 128) shade++;
      if (value >= 192) light++;
    } else if (value - Math.min(s[i], s[i + 1], s[i + 2]) >= 48) colour++;
  }
  return (
    shade > 0.08 * a.ink &&
    light > 0.2 * a.ink &&
    colour > 0.08 * (a.data.length - a.ink)
  );
}
function qualifies(z: Candidate, hits: Stamp[], plan: TitlePlan) {
  const [a] = hits;
  if (!a || a.ink < 0.11 * a.data.length || a.ink > 0.5 * a.data.length)
    return false;
  if (!z.column)
    return (
      !!plan.usesTypographySegmentation &&
      hits.length === 1 &&
      a.ink === a.field.count &&
      a.mono > 0.8 * a.ink &&
      metallic(z, a)
    );
  return hits.length === 2 && contrast(a, hits[1]);
}
function contrast(a: Stamp, v: Stamp) {
  return (
    v.ink >= 60 &&
    v.ink < 0.08 * a.ink &&
    a.polarity.some(
      (amount, i) => amount > 0.7 * a.ink && v.polarity[i ^ 1] > 0.6 * v.ink,
    ) &&
    a.ink > 0.45 * a.field.count &&
    a.ink < 0.85 * a.field.count
  );
}
function peerFor(words: Block[], m: Stamp) {
  const confidence = Math.round(m.mark.score * 1e6) / 1e6;
  const peers = words.filter((x) => x.confidence === confidence);
  if (peers.length === 1) return peers[0];
}
function confirm(
  z: Candidate,
  hits: Stamp[],
  words: Block[],
  rect: typeof bboxToPixelRect,
) {
  const ids = new Set<string>();
  if (!words.length) return ids;
  for (const hit of hits) {
    const peer = peerFor(words, hit);
    if (!peer) return;
    const r = rect(peer.bbox, z.p);
    if (r.w * r.h > 600000) return;
    let same = 0;
    for (let y = 0; y < r.h; y++)
      for (let x = 0; x < r.w; x++) same += hit.field.read(x + r.x, y + r.y);
    if (same < 0.94 * hit.field.count) return;
    ids.add(peer.id);
  }
  const label = peerFor(words, hits[0]);
  if (label && alias(z, label)) return ids;
}
function alias(z: Candidate, label: Block) {
  const a = label.sourceText,
    b = z.b.sourceText;
  return z.column
    ? label.sourceDirection === "vertical" && a.endsWith(b)
    : label.sourceDirection === "horizontal" &&
        a.length === b.length &&
        a[0] === b[0];
}
// The same native detection can include small fragments of preceding
// or neighbouring type. Exclude disconnected tips before dilation.
function segments(a: Stamp, f: Rect) {
  const parts = a.field.grid.components(a.data, 16);
  const ink = new Uint8Array(a.data.length);
  let kept = 0;
  for (const { rect: b, data } of parts) {
    if (!b.x || !b.y || b.x + b.w === f.w || b.y + b.h === f.h) return;
    for (let j = 0; j < data.length; j++)
      if (data[j]) {
        ink[(Math.floor(j / b.w) + b.y) * f.w + b.x + (j % b.w)] = 1;
        kept++;
      }
  }
  if (kept > 0.98 * a.ink) return ink;
}
// Preserve the neighbouring row's halo out to the midpoint between
// the two printed strokes, including disconnected edge fragments.
function leadingMargin(
  a: Stamp,
  ink: Uint8Array,
  dist: Float32Array,
  z: Candidate,
) {
  const { frame: f } = z;
  const n = Math.round(0.24 * z.unit);
  const marks = new Uint8Array(ink.length);
  for (let x = 0; x < f.w; x++) {
    for (let j = 0; j < n && j <= f.y; j++) {
      if (!a.field.read(f.x + x, f.y - j)) continue;
      marks[x] = 1;
      break;
    }
  }
  const top = a.field.grid.distance(marks);
  return (i: number) => ink[i] || top[i] > Math.min(n, 0.95 * dist[i] + 2);
}
function nativeTitle(z: Candidate, hits: Stamp[]) {
  const [a, v] = hits,
    { frame: f } = z;
  const ink = z.column ? segments(a, f) : a.data;
  if (!ink) return;
  const near = v && v.field.grid.distance(v.data);
  const dist = a.field.grid.distance(ink);
  const radius = Math.min(50, Math.round(z.unit * (z.column ? 0.35 : 0.18)));
  const guard = Math.round(0.16 * z.unit);
  const allowed = z.column ? leadingMargin(a, ink, dist, z) : undefined;
  const core = ink.map((_, i) =>
    Number(
      dist[i] <= radius &&
        (!near || near[i] > guard) &&
        (!allowed || allowed(i)),
    ),
  );
  if (ink.some((v, i) => v && !core[i])) return;
  const owner = { bounds: f, data: core };
  const model = { bounds: f, data: ink };
  return { owner, model };
}
function reservation(ids: Set<string>, owner: Mask): CoverReserve {
  const active = nativeInkSampler(owner);
  const masks = new Map<string, Mask>();
  return (id, r) => {
    if (!ids.has(id)) return;
    const prev = masks.get(id);
    if (prev) return prev;
    const data = Uint8Array.from({ length: r.w * r.h }, (_, i) =>
      Number(!active(r.x + (i % r.w), r.y + Math.floor(i / r.w))),
    );
    const mask = { bounds: r, data };
    masks.set(id, mask);
    return mask;
  };
}
function measurements(o: TitleInput, z: Candidate, plan: TitlePlan) {
  const seg = measuredTitlePage(o, plan);
  if (!seg || seg.detections.length > 10) return;
  const marks = seg.detections.filter((m) => m.label !== "panel");
  if (marks.some((m) => m.label !== "text" || !m.mask || size(m) > 650000))
    return;
  const active = nativeInkSampler(plan.modelMask);
  return marks
    .map((m) => locate(z, m, active))
    .filter((v): v is Stamp => !!v)
    .sort((a, b) => b.ink - a.ink);
}
function witness(
  z: Candidate,
  hits: Stamp[] | undefined,
  context: CoverChecks,
) {
  if (!hits) return;
  const [a, next] = hits;
  if (!a || a.ink < 0.08 * a.data.length || (next && next.ink > 0.15 * a.ink))
    return;
  // A protected mask may have changed background pixels and no letters.
  const check: Check = {
    ink: { bounds: z.frame, data: a.data },
    protectedOnly: !z.display,
  };
  (context.coverChecks ??= new Map()).set(z.b.id, check);
  if (z.display) return { a, hits, check };
}
export function coverTitle(
  o: TitleInput,
  b: Block,
  plan: TitlePlan,
  rect: typeof bboxToPixelRect,
  context: CoverChecks,
  tools?: Omit<TitleGeometry, "rect">,
) {
  if (b.textRole !== "sound") return;
  const z = title(o, b, rect(b.bbox, o.page, "center"));
  if (!z) return;
  const words = review(o, z);
  const match =
    words && measureManualTitle(o, z, words, plan, context, rect, tools);
  if (match) return reservation(new Set([match.id]), match.allowed);
  const proof = witness(z, measurements(o, z, plan), context);
  if (!proof) return;
  const { a, hits, check } = proof;
  if (!words || !qualifies(z, hits, plan) || a.registered !== a.ink) return;
  const ids = confirm(z, hits, words, rect);
  if (!ids) return;
  const field = nativeTitle(z, hits);
  if (!field) return;
  const { model, owner } = field;
  if (z.column) {
    plan.modelMask = model;
    check.ink = model;
    check.blend = Math.round(0.125 * z.unit);
  }
  plan.compositeMask = plan.constraint = owner;
  plan.featherPx = 0;
  plan.usesTypographySegmentation = true;
  return reservation(ids, owner);
}

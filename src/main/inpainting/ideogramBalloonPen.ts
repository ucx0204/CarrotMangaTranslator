import { normalizedSourceFrame } from "../ideogramReviewedSound";
import type { RetrySoundEdit } from "./ideogramSoundResidue";
import type {
  SoundWindows,
  SoundGeometry,
  SoundImage,
} from "./ideogramSideCaption";
import type { ComicPageDetection as Detection } from "../bubbleLayout/contracts";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { monochrome } from "./ideogramManualColumn";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
} from "./koharuTypographyMask";
import { expandRect, pointInRect } from "./maskGeometry";
import { printMaskGrid } from "./qwenPrintedPigment";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";

type Input = SoundImage & {
  owner: Mask;
  hard: Mask;
  protectedMask?: Uint8Array;
};
type Grid = ReturnType<typeof printMaskGrid>;
type Piece = ReturnType<Grid["components"]>[number];
type Block = RetrySoundEdit["page"]["blocks"][number];

function points({ rect: r, data }: Piece, w: number) {
  const row: number[] = [];
  for (let i = 0; i < data.length; i++)
    if (data[i]) row.push((r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w));
  return row;
}

// A crop can remove the entire neighbouring balloon in its output. The
// compositor then clips that loss to the selected sound, leaving a gap.
// Use the detected balloon only to locate its own connected sheet of
// white. The actual boundary is read at the original page resolution.
function sheet(
  grid: Grid,
  ink: Uint8Array,
  away: Float32Array,
  tone: Uint8Array,
  w: number,
) {
  const area = ink.reduce((n, v) => n + v, 0);
  if (area < 2000) return;
  const white = tone.map((v, i) => Number(v >= 165 && away[i] <= 7));
  const parts = grid.components(white, Math.ceil(0.56 * area));
  if (parts.length !== 1) return;
  const body = new Uint8Array(ink.length);
  let interior = 0;
  for (const i of points(parts[0], w)) {
    body[i] = 1;
    interior += ink[i];
  }
  if (interior < 0.56 * area || interior < 0.96 * parts[0].area) return;
  return body;
}

function writable(image: Input, j: number) {
  const { width, box, mask, protectedMask } = image;
  return (
    mask[j] &&
    !protectedMask?.[j] &&
    pointInRect({ x: j % width, y: Math.floor(j / width) }, box)
  );
}
function sample(image: Input, native: Mask) {
  const { source, width, height, owner, hard } = image;
  const frame = expandRect(native.bounds, width, height, 20);
  const { w, h } = frame;
  const pos = (i: number) =>
    (frame.y + Math.floor(i / w)) * width + frame.x + (i % w);
  const ink = projectWindowMask(native, frame);
  const tone = new Uint8Array(ink.length);
  const active = projectWindowMask(owner, frame),
    allowed = projectWindowMask(hard, frame);
  let lost = 0;
  for (let i = 0; i < ink.length; i++) {
    const j = pos(i);
    if (!monochrome(source, j)) return;
    tone[i] = source[4 * j + 1];
    if (!active[i] || !allowed[i] || !writable(image, j)) {
      allowed[i] = 0;
      continue;
    }
    lost += Number(!ink[i] && tone[i] < 130 && image.result[4 * j + 1] > 195);
  }
  if (lost < 80) return;
  const grid = printMaskGrid(w, h);
  const away = grid.distance(ink);
  const body = sheet(grid, ink, away, tone, w);
  if (!body) return;
  const depth = grid.distance(ink.map((v) => 1 - v));
  const front = grid.distance(body);
  const out = grid.distance(tone.map((v, i) => Number(!body[i] && v >= 165)));
  const signed = grid.distance(body.map((v) => 1 - v));
  for (let i = 0; i < front.length; i++)
    signed[i] = body[i] ? 0.5 - signed[i] : front[i] - 0.5;
  return {
    image,
    w,
    h,
    grid,
    tone,
    away,
    depth,
    front,
    out,
    signed,
    pos,
    allowed,
    active,
  };
}
type Field = NonNullable<ReturnType<typeof sample>>;

// Measure pen weight on exposed sections away from the selected sound.
// Intersections, filled wedges and rules skew the high end of the widths.
function thickness(f: Field, row: number[]) {
  const { active, front, out, allowed } = f;
  let hits = 0;
  const weights: number[] = [];
  for (const i of row) {
    if (allowed[i]) hits++;
    if (active[i] || out[i] >= 5 || front[i] >= 5) continue;
    const span = front[i] + out[i] - 1;
    if (span <= 6) weights.push(span);
  }
  if (hits < 24 || weights.length < 64) return;
  weights.sort((a, b) => a - b);
  return Math.max(1.4, weights[Math.floor(0.2 * weights.length)]);
}

function smoothEdge(signed: Float32Array, w: number) {
  const offsets: number[] = [],
    weights: number[] = [];
  let sum = 0;
  const sigma = 3.4,
    radius = 8;
  for (let y = -radius; y <= radius; y++)
    for (let x = -radius; x <= radius; x++) {
      const a = Math.exp(-(x * x + y * y) / (2 * sigma * sigma));
      sum += a;
      weights.push(a);
      offsets.push(y * w + x);
    }
  return (i: number) => {
    let total = 0;
    for (let k = 0; k < offsets.length; k++)
      total += signed[i + offsets[k]] * weights[k];
    return total / sum;
  };
}
// The SFX can touch the outside of the line. Use the local inner edge
// to limit how much of the original stroke may come back at a junction.
// Never add any ink where the original had none.
function contour(f: Field, row: number[], width: number) {
  const { grid, w, h, tone } = f,
    mask = new Uint8Array(tone.length);
  for (const i of row) mask[i] = 1;
  const near = grid.distance(mask);
  const edge = smoothEdge(f.signed, w);
  const shade = new Uint8Array(tone.length).fill(255);
  for (let i = 0; i < tone.length; i++) {
    if (near[i] > 1.7 || tone[i] > 246) continue;
    const x = i % w,
      y = Math.floor(i / w);
    if (Math.min(x, y, w - 1 - x, h - 1 - y) < 8) continue;
    const offset = edge(i);
    const alpha = Math.min(offset + 0.5, width + 0.52 - offset, 1);
    if (alpha > 0) shade[i] = Math.ceil(Math.max(tone[i], 255 * (1 - alpha)));
  }
  return shade;
}

// A replacement line displaced by a few pixels can leave a full white
// gap at the original position. Do not give the balloon a second outline.
function redrawn(
  { w, pos, allowed, tone, image: { result } }: Field,
  i: number,
) {
  for (let k = -6; k <= 6; k++)
    for (const j of [i + k, i + k * w]) {
      if (allowed[j] && tone[j] > 190 && result[4 * pos(j) + 1] < 115)
        return true;
    }
  return false;
}
function broken(f: Field, indices: number[]) {
  const {
    active,
    allowed,
    pos,
    image: { result },
  } = f;
  let lost = 0,
    fixed = 0,
    inside = 0,
    shifted = 0;
  for (const i of indices) {
    const j = pos(i);
    if (!monochrome(result, j)) return false;
    const value = result[4 * j + 1];
    if (!active[i] && value < 146) fixed++;
    if (active[i]) inside++;
    if (allowed[i] && value >= 192) {
      lost++;
      if (redrawn(f, i)) shifted++;
    }
  }
  // A shifted but intact model outline can also have changed pixels.
  // Demand a major loss on the inside and the *same connected stroke*
  // continuing visibly beyond the approved composite before restoring.
  return (
    fixed >= Math.max(45, indices.length * 0.25) &&
    lost >= Math.max(24, inside * 0.78) &&
    shifted < 0.18 * lost
  );
}

function apply(f: Field, shade: Uint8Array) {
  const {
    grid,
    w,
    allowed,
    pos,
    image: { source, result, mask },
  } = f;
  const dense = shade.map((v) => Number(v < 145));
  const anchors = new Uint8Array(shade.length);
  for (const part of grid.components(dense, 90)) {
    const row = points(part, w);
    if (broken(f, row)) for (const i of row) anchors[i] = 1;
  }
  if (!anchors.some(Boolean)) return;
  const gap = grid.distance(anchors);
  for (let i = 0; i < shade.length; i++) {
    if (gap[i] > 1.6 || !allowed[i] || shade[i] >= 246) continue;
    const j = pos(i),
      p = 4 * j;
    if (!monochrome(result, j) || result[p + 1] <= shade[i]) continue;
    for (let k = p; k < p + 3; k++)
      result[k] = Math.min(result[k], Math.max(shade[i], source[k]));
    mask[j] = Number(result.readUInt32LE(p) !== source.readUInt32LE(p));
  }
}
function recover(image: Input, native: Mask) {
  const f = sample(image, native);
  if (!f) return;
  const { tone, front, depth, away, grid, w } = f;
  const band = tone.map((v, i) =>
    Number(
      v <= 155 &&
        front[i] > 0 &&
        front[i] <= 6.2 &&
        depth[i] <= 4 &&
        away[i] < 8,
    ),
  );
  for (const part of grid.components(band, 110)) {
    const row = points(part, w),
      width = thickness(f, row);
    if (width) apply(f, contour(f, row, width));
  }
}

function nativeBubble(image: Input, d: Detection, all: readonly Detection[]) {
  if (d.label !== "bubble" || d.score < 0.8 || !d.mask) return;
  const [l, t, r, b] = d.box,
    s = image.owner.bounds;
  if (
    (r - l) * (b - t) > 380000 ||
    l >= s.x + s.w ||
    t >= s.y + s.h ||
    r <= s.x ||
    b <= s.y
  )
    return;
  const m = nativeKoharuTextInstance(d, image, "bubble");
  if (
    m &&
    all.some(
      ({ label, score, box: [x, y, u, v] }) =>
        label === "text" &&
        score >= 0.6 &&
        readWindowMaskPixel(
          m,
          Math.floor((x + u) / 2),
          Math.floor((y + v) / 2),
        ),
    )
  )
    return m;
}

function supported(b: Block) {
  return (
    b.textRole === "sound" &&
    !b.generatedLettering &&
    !b.inpaintExcluded &&
    !b.rotationDeg &&
    !b.warpTransform &&
    !b.curveLayout &&
    !b.perspectiveTransform
  );
}
function region(
  edit: RetrySoundEdit,
  c: SoundWindows,
  index: number,
  g: SoundGeometry,
) {
  const { page } = edit;
  const b = page.blocks.find((k) => k.id === c.validationBlockIds[index]);
  const hard = c.inpaintWindowConstraints[index],
    owner = c.inpaintCompositeMasks[index];
  if (
    !b ||
    !supported(b) ||
    !hard ||
    c.inpaintSpeechBubbleWindows[index] ||
    c.inpaintCompositeFeatherPx[index]
  )
    return;
  const box = g.bboxToPixelRect(normalizedSourceFrame(page, b), page, "center");
  if (
    c.inpaintCompositeMasks.some(
      (m, i) => i !== index && g.rectsTouchOrOverlap(m.bounds, box),
    )
  )
    return;
  return { box, owner, hard };
}

function untouched({ page, options: o, working }: RetrySoundEdit) {
  const seg = o.typographySegmentation;
  if (
    !seg ||
    seg.imageWidth !== page.width ||
    seg.imageHeight !== page.height ||
    seg.contextualText?.size ||
    page.inpaintedImagePath ||
    page.inpaintMaskPath ||
    page.maskProvenance ||
    o.workflowDialogueRunId
  )
    return;
  if (!working.assetPath || working.assetPath === page.imagePath) return seg;
}
export function restoreBalloonPen(
  edit: RetrySoundEdit,
  result: Buffer,
  c: SoundWindows,
  g: SoundGeometry,
) {
  const { working, options: o } = edit,
    seg = untouched(edit);
  if (
    !seg ||
    c.coverChecks ||
    c.validationBlockIds.length !== c.inpaintCompositeMasks.length
  )
    return;
  const { width, height, bitmap: source } = working;
  for (let i = 0; i < c.validationBlockIds.length; i++) {
    const zone = region(edit, c, i, g);
    if (!zone) continue;
    const image = {
      ...zone,
      width,
      height,
      source,
      result,
      mask: c.pageMask,
      protectedMask: o.protectedMask,
    };
    for (const d of seg.detections) {
      const native = nativeBubble(image, d, seg.detections);
      if (native) recover(image, native);
    }
  }
}

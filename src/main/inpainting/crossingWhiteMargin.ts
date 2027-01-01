import { tryCrossingMargin } from "../runtimeSupport/nativePrint";
import type { TranslationBlock } from "../../shared/textTypes";
import { registeredPrint } from "./crossingDialogueInk";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  expandRect,
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect as Rect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import type { PatternMaskContext as Context } from "./patternMaskContext";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import {
  knockoutRings,
  knockoutWidth,
  printMaskGrid,
} from "./qwenPrintedPigment";
import { freshAutomaticReading } from "./sharedBalloonPaper";

function evidence(
  o: PaperSelection,
  b: TranslationBlock,
  owner: Mask,
  edge: Mask,
) {
  const s = o.typographySegmentation,
    word = sourceBox(b, o.page);
  if (!s || edge.data.length > 120000 || !freshAutomaticReading(o, b, word))
    return;
  const peers = o.page.blocks
    .filter((q) => q !== b)
    .map((q) => sourceBox(q, o.page));
  const print = registeredPrint(
    {
      bitmap: o.bitmap,
      page: o.page,
      word,
      reading: b.sourceText,
      owner,
      peers,
    },
    s,
  );
  if (!print) return;
  const gray = neutralCrop(o, edge.bounds);
  if (gray)
    return {
      gray,
      edge,
      peers: print.peers.filter((r) => rectsTouchOrOverlap(edge.bounds, r)),
    };
}

type Field = NonNullable<ReturnType<typeof evidence>>;
function measure({ gray, edge }: Field) {
  const { w, h } = edge.bounds;
  const grid = printMaskGrid(w, h);
  const face = gray.map((v, i) => Number(v < 130 && edge.data[i]));
  const pieces = grid.components(face, 24);
  if (pieces.length < 3 || pieces.length > 90) return;
  const distance = grid.distance(face),
    tone = Float32Array.from(gray);
  const bands = [];
  for (const { rect } of pieces) {
    const r = expandRect(rect, w, h, 14);
    const radius = knockoutWidth(knockoutRings(tone, distance, w, r));
    if (radius && radius > 4)
      bands.push({ rect: expandRect(rect, w, h, radius), radius });
  }
  // A naturally white page, isolated highlight or bright panel line
  // doesn't establish a wider knockout. Require repeated shoulders and
  // a stable, darker outer field at the same distance from the strokes.
  const widths = bands.map((b) => b.radius);
  if (bands.length >= 3 && Math.max(...widths) - Math.min(...widths) <= 1)
    return { distance, bands };
}
function fill(
  f: Field,
  data: Uint8Array,
  distance: Float32Array,
  r: Rect,
  radius: number,
) {
  const {
    edge: { bounds },
    gray,
    peers,
  } = f;
  for (let y = r.y; y < r.y + r.h; y++)
    for (let x = r.x; x < r.x + r.w; x++) {
      const i = y * bounds.w + x;
      if (data[i] || gray[i] < 220 || distance[i] > radius) continue;
      const at = { x: x + bounds.x, y: y + bounds.y };
      if (!peers.some((peer) => pointInRect(at, peer))) data[i] = 1;
    }
}
function extend(field: Field) {
  const native = tryCrossingMargin(
    field.gray,
    field.edge.data,
    field.edge.bounds,
    field.peers,
  );
  if (native !== undefined)
    return native ? { ...field.edge, data: native } : undefined;
  const found = measure(field);
  if (!found) return;
  const data = field.edge.data.slice();
  for (const { rect, radius } of found.bands)
    fill(field, data, found.distance, rect, radius);
  return { ...field.edge, data };
}

function ownsReading(c: Context, i: number, edge: Mask) {
  return (
    c.inpaintCompositeMasks[i] === edge &&
    c.inpaintWindowConstraints[i] === edge
  );
}

function expandReading(o: PaperSelection, b: TranslationBlock, c: Context) {
  const owner = o.sourceEraseConstraintsByBlock?.[b.id],
    edge = owner?.outlinedReading;
  if (!edge || !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length) return;
  const i = c.inpaintWindowMasks.indexOf(edge);
  if (!ownsReading(c, i, edge)) return;
  const f = evidence(o, b, owner, edge);
  const mask = f && extend(f);
  if (mask) c.inpaintCompositeMasks[i] = c.inpaintWindowConstraints[i] = mask;
}

// An isolated reading over both hair and a balloon already owns its
// strokes. Preserve the prediction and validation masks; let the model's
// recovered artwork show through only the measured white print.
export function completeCrossingWhiteMargin(
  o: PaperSelection,
  c: Context,
  readings: ReadonlySet<Mask>,
) {
  if (
    o.measureIdeogramOutline &&
    o.workflowDialogueRunId &&
    o.sharedInpaintGroupIdsByBlock
  )
    for (const b of o.page.blocks) expandReading(o, b, c);

  // Only a mask that still owns both sides is a single verified reading.
  // An expanded margin must keep the original prediction and validation.
  if (!readings.size) return;
  for (const [i, edge] of c.inpaintWindowMasks.entries()) {
    if (!readings.has(edge) || !ownsReading(c, i, edge)) continue;
    const checked: Mask = { ...edge, verifyDialogue: true };
    c.inpaintWindowMasks[i] = checked;
    c.inpaintCompositeMasks[i] = checked;
    c.inpaintWindowConstraints[i] = checked;
  }
}

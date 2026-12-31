import type { PixelRect } from "../../shared/region";
import { isRasterRect, nativeBitmapView, rasterStage } from "./nativeRaster";
import { paperRepair } from "./nativePaper";

type Mask = { bounds: PixelRect; data: Uint8Array };
type Field = {
  o: { bitmap: Buffer; width: number };
  bounds: PixelRect;
  word: PixelRect;
  em: number;
  mark: Uint8Array;
  gray?: Uint8Array;
  limit?: Mask;
};

const absent = new Uint8Array(1);

export function tryCoveredInk(
  width: number,
  ink: Uint8Array,
  approved: Uint8Array,
) {
  if (ink.length < 1024 || ink.length !== approved.length) return;
  const covered = rasterStage("coveredInk")?.(width, ink, approved);
  if (covered === 0 || covered === 1) return covered === 1;
}

export function tryPaperDrawing(
  bitmap: Buffer,
  stride: number,
  patch: Mask & { pixels: Uint8Array },
  em: number,
  masks?: { owner: Mask; balloon: Mask; print: Mask },
) {
  const stage = masks
    ? paperRepair(
        "paperDrawing",
        patch.bounds,
        masks.owner.bounds,
        masks.balloon.bounds,
        masks.print.bounds,
      )
    : paperRepair("paperDrawing", patch.bounds);
  if (!stage) return;
  const value = stage.apply(
    stride,
    bitmap,
    patch.data,
    patch.pixels,
    masks?.owner.data ?? patch.data,
    masks?.balloon.data ?? patch.data,
    masks?.print.data ?? patch.data,
    stage.layout,
    Float64Array.of(em),
  );
  if (value === 0 || value === 1) return value === 1;
}

export function tryWorkflowPrefix(
  { o, bounds, word, em, mark }: Field,
  gray: Uint8Array,
  data: Uint8Array,
) {
  if (gray.length < 1024 || gray.length > 640_000) return;
  const stage = paperRepair("workflowPrefix", bounds, word);
  if (!stage) return;
  const holes = new Uint8Array(gray.length);
  const status = stage.apply(
    o.width,
    gray,
    mark,
    data,
    stage.layout,
    Float64Array.of(em),
    holes,
  );
  if (status === 0) return null;
  if (status === 1) return holes;
}

/** Materialize an additional ownership mask only for a clipped reading
 * accepted on detector support. It applies to the merged composite. */
export function tryWorkflowRim(
  { o, bounds, word, em, mark, gray, limit }: Field,
  core: Mask,
  peers: PixelRect[],
) {
  if (!gray || !limit || peers.length > 128 || gray.length > 640_000) return;
  const stage = paperRepair(
    "workflowRim",
    bounds,
    word,
    limit.bounds,
    core.bounds,
    ...peers,
  );
  if (!stage) return;
  const data = new Uint8Array(gray.length);
  const status = stage.apply(
    o.width,
    gray,
    mark,
    limit.data,
    core.data,
    stage.layout,
    Float64Array.of(em),
    data,
  );
  if (status === 0) return null;
  if (status === 1) return { data, limit: undefined };
  if (status !== 2) return;
  const clip = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    clip[i] = data[i] >> 1;
    data[i] &= 1;
  }
  return { data, limit: clip };
}

// Only varying surfaces need a dense pixel plane. Label 2 records a
// sampled pixel cleared by ownership or neighbouring ink. Preserve its
// colour even though it no longer contributes to the final mask.
function expandPalette(
  data: Uint8Array,
  palette: Uint8Array,
  width: number,
  columns: boolean,
) {
  const pixels = new Uint8Array(3 * data.length);
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const k = 3 * (columns ? i % width : Math.floor(i / width));
    pixels[3 * i] = palette[k];
    pixels[3 * i + 1] = palette[k + 1];
    pixels[3 * i + 2] = palette[k + 2];
    if (data[i] === 2) data[i] = 0;
  }
  return pixels;
}

/** Only original workflow detections can supply this registered field.
 * A lit surface still needs the cancellable interpolation in the caller. */
export function tryWorkflowPrint(
  { o, bounds, word, em, gray, mark, limit }: Field,
  previous: boolean,
  cropped: boolean,
) {
  const n = bounds.w * bounds.h;
  if (n < 1024 || n > 640_000) return;
  const stage = limit
    ? paperRepair("workflowPrint", bounds, word, limit.bounds)
    : paperRepair("workflowPrint", bounds, word);
  if (!stage) return;
  const ink = new Uint8Array(n);
  const data = new Uint8Array(n);
  const palette = new Uint8Array(3 * Math.max(bounds.w, bounds.h));
  const status = stage.apply(
    o.width,
    o.bitmap,
    gray ?? absent,
    mark,
    limit?.data ?? absent,
    stage.layout,
    cropped ? Float64Array.of(em, 0, 1) : Float64Array.of(em, Number(previous)),
    ink,
    data,
    palette,
  );
  return workflowPaint(status, ink, data, palette, bounds.w);
}

function workflowPaint(
  status: number | undefined,
  ink: Uint8Array,
  data: Uint8Array,
  palette: Uint8Array,
  width: number,
) {
  if (status === 0) return null;
  if (status === 1) return { ink, data, outline: false, pixels: undefined };
  if (status === 2 || status === 3)
    return { ink, data, outline: status === 3, pixels: palette.slice(0, 3) };
  if (status === 4 || status === 5 || status === 6)
    return {
      ink,
      data,
      outline: status === 4,
      pixels: expandPalette(data, palette, width, status === 6),
    };
}

function printSpec({ gray, mark, limit, bounds, word, em }: Field) {
  if (
    !gray ||
    gray.length > 112000 ||
    !isRasterRect(bounds) ||
    !isRasterRect(word) ||
    (limit && !isRasterRect(limit.bounds))
  )
    return;
  const rect = ({ x, y, w, h }: PixelRect) => [x, y, w, h];
  const spec = Uint32Array.of(
    ...rect(bounds),
    ...rect(word),
    Math.round(em),
    ...(limit ? rect(limit.bounds) : []),
  );
  return { spec, gray, mark, limit, bounds };
}
function printPlan(field: Field) {
  const plan = printSpec(field);
  if (plan) return { ...plan, masks: new Uint8Array(2 * plan.gray.length) };
}

export function tryPrintNotes(
  field: Field,
  patch: { data: Uint8Array; pixels: Uint8Array },
  ruby: boolean,
  ending: boolean,
) {
  const stage = rasterStage("printNotes");
  if (!stage || !field.limit) return;
  const plan = printSpec(field);
  if (!plan) return;
  const { gray, mark, bounds, spec } = plan;
  const words = Uint32Array.of(...spec, Number(ruby) + 2 * Number(ending));
  const indices = new Uint32Array(Math.min(3072, gray.length));
  const n = stage(
    bounds.w,
    gray,
    mark,
    field.limit.data,
    words,
    patch.data,
    patch.pixels,
    indices,
  );
  if (n && n > 0 && n <= indices.length) return indices.subarray(0, n);
}

// Keep the compact constant paper unless a fade survives verification.
// The caller still clips the complete patch to the selected dialogue.
function paperFade(
  plan: NonNullable<ReturnType<typeof printPlan>>,
  ink: Uint8Array,
  data: Uint8Array,
) {
  const stage = rasterStage("printFade");
  if (!stage) return;
  const { gray, mark, spec, bounds } = plan;
  const tones = new Uint8Array(gray.length);
  if (stage(bounds.w, gray, mark, spec, ink, data, tones) !== 1) return;
  const pixels = new Uint8Array(3 * tones.length).fill(255);
  for (let i = 0; i < tones.length; i++) {
    if (!tones[i]) continue;
    data[i] = 1;
    pixels.fill(tones[i], 3 * i, 3 * i + 3);
  }
  return pixels;
}

export function tryLoosePrint(
  field: Field,
  ending: 0 | 1 | 2,
  vertical: boolean,
) {
  const stage = rasterStage("loosePrint");
  if (!stage || field.limit) return;
  const plan = printPlan(field);
  if (!plan) return;
  const { gray, mark, bounds, spec, masks } = plan;
  const layout = ending ? Uint32Array.of(...spec, ending) : spec;
  if (stage(bounds.w, gray, mark, layout, masks) !== 1) return;
  const ink = masks.subarray(0, gray.length),
    data = masks.subarray(gray.length);
  const ramp = vertical ? paperFade(plan, ink, data) : undefined;
  return {
    ink,
    patch: { bounds, data, pixels: ramp ?? new Uint8Array(3).fill(255) },
  };
}

// Only fields carrying both a grayscale crop and an OCR instance reach
// the shaded-paper fit. Owner rectangles stay in page coordinates.
export function tryPrintShade(field: Field) {
  const stage = rasterStage("printShade");
  if (!stage) return;
  const plan = printPlan(field);
  if (!plan) return;
  const { gray, mark, bounds, limit, spec, masks } = plan;
  const pixels = new Uint8Array(3 * gray.length);
  const result = stage(
    bounds.w,
    gray,
    mark,
    limit?.data ?? absent,
    spec,
    masks,
    pixels,
  );
  if (result === 1)
    return {
      ink: masks.subarray(0, gray.length),
      patch: { bounds, data: masks.subarray(gray.length), pixels },
    };
}

type CopiedReading = {
  input: { result: Buffer; edit: { page: { width: number } } };
  pageMask: Uint8Array;
  bounds: PixelRect;
  owner: Mask;
  print: Mask;
  em: number;
  gray: Uint8Array;
};

function dialogueLayout(boxes: PixelRect[]) {
  if (boxes.every(isRasterRect))
    return Uint32Array.from(boxes.flatMap(({ x, y, w, h }) => [x, y, w, h]));
}

/** Return null for an examined reading with no copied glyph. Undefined
 * asks the caller to run the portable component checks. */
export function tryCopiedStrokes(f: CopiedReading) {
  const { bounds, gray, owner, print, em } = f;
  if (gray.length < 1024 || gray.length > 260_000) return;
  const inspect = rasterStage("copiedStrokes");
  if (!inspect) return;
  const plan = dialogueLayout([bounds, owner.bounds, print.bounds]);
  if (!plan) return;
  const ink = new Uint8Array(gray.length);
  const cell = new Uint32Array(4);
  const status = inspect(
    f.input.edit.page.width,
    f.input.result,
    f.pageMask,
    gray,
    owner.data,
    print.data,
    plan,
    Float64Array.of(em),
    ink,
    cell,
  );
  if (status === 0) return null;
  if (status === 1)
    return {
      cell: { x: cell[0], y: cell[1], w: cell[2], h: cell[3] },
      print: ink,
    };
}

type ScreenMasks = {
  checked: Mask;
  hard: Mask;
  model: Mask;
  composite?: Mask;
};

/** Align every detection and both page samples before the screen fit.
 * Fading screens need two more planes for ownership and intact donors. */
export function tryDialogueScreen(
  { bitmap, width }: { bitmap: Buffer; width: number },
  result: Buffer,
  frame: PixelRect,
  { checked, hard, model, composite }: ScreenMasks,
  text: Mask,
  free: Uint8Array,
) {
  const inspect = rasterStage("screenPlate");
  const n = frame.w * frame.h;
  if (!inspect || n > 260_000) return;
  const source = nativeBitmapView(bitmap, width, frame);
  const edited = nativeBitmapView(result, width, frame);
  if (!source || !edited) return;
  const boxes = [frame, checked.bounds, hard.bounds, model.bounds, text.bounds];
  if (composite) boxes.push(composite.bounds);
  const layout = dialogueLayout(boxes);
  if (!layout) return;
  const out = new Uint8Array(n * (composite ? 6 : 4));
  const status = inspect(
    width,
    source,
    edited,
    checked.data,
    hard.data,
    model.data,
    text.data,
    composite ? composite.data : absent,
    free,
    layout,
    out,
  );
  if (status === 0) return null;
  if (status === 1) {
    const plane = (index: number) => out.subarray(index * n, (index + 1) * n);
    return {
      gray: plane(0),
      current: plane(1),
      core: plane(2),
      active: plane(3),
      owner: composite ? plane(4) : free,
      bank: plane(5),
    };
  }
}

import { acquireRaster } from "./nativeRasterBinding";
import { readFontMorphology } from "./nativeFontPixels";
import { planAxis, type Coefficients } from "./nativeFontAxes";

type Page = { width: number; height: number; bgra: Uint8Array };
type Rect = { x1: number; y1: number; x2: number; y2: number };

const uncovered = { data: Uint8Array.of(0), frame: [] };

function dimensions({ x1, y1, x2, y2 }: Rect) {
  return [x1, y1, x2 - x1, y2 - y1];
}

function inside(rect: Rect, width: number, height: number) {
  return (
    rect.x1 >= 0 &&
    rect.y1 >= 0 &&
    rect.x1 < rect.x2 &&
    rect.y1 < rect.y2 &&
    rect.x2 <= width &&
    rect.y2 <= height
  );
}

function cropDimensions(page: Page, rect: Rect) {
  const area = dimensions(rect);
  const pixels = area[2] * area[3];
  if (
    pixels >= 256 &&
    pixels <= 4 * 1024 * 1024 &&
    inside(rect, page.width, page.height) &&
    area.every(Number.isSafeInteger) &&
    page.bgra.length === page.width * page.height * 4
  )
    return area;
}

export function tryFontMeasure(page: Page, rect: Rect) {
  const area = cropDimensions(page, rect);
  const measure = acquireRaster()?.fontMeasure;
  if (!area || !measure) return;
  const [, , width, height] = area;
  const glyphMask = new Uint8Array(width * height);
  const report = new Float64Array(13);
  const status = measure(
    page.width,
    page.bgra,
    Uint32Array.from(area),
    glyphMask,
    report,
  );
  if (status === 0) return null;
  if (status !== 1) return;
  const metrics = readFontMorphology(report.subarray(0, 9));
  const edges = report.subarray(9);
  const [x1, y1, x2, y2] = edges;
  const tightLocal = { x1, y1, x2, y2 };
  if (
    metrics &&
    edges.every(Number.isSafeInteger) &&
    inside(tightLocal, width, height)
  )
    return { glyphMask, metrics, tightLocal };
}

// The host computes the same normalized axis plans as fontPlanes. The
// native tile reader can fetch a context or a tightly composited glyph
// without allocating an intermediate RGB copy of either window.
export function tryFontWindow(
  page: Page,
  window: { rect: Rect; mask?: { rect: Rect; data: Uint8Array } },
  target: { width: number; height: number },
  coefficients: Coefficients,
  out: Float32Array,
) {
  const { rect, mask } = window;
  const area = cropDimensions(page, rect);
  if (!area) return false;
  const [, , width, height] = area;
  if (
    Math.max(width, height) > 65535 ||
    (width === target.width && height === target.height)
  )
    return false;
  const lib = acquireRaster();
  if (!lib?.fontWindow || !lib.fontAxis) return false;
  const across = planAxis(
    lib.fontAxis,
    width,
    target.width,
    coefficients,
    "columns",
  );
  const down = planAxis(
    lib.fontAxis,
    height,
    target.height,
    coefficients,
    "rows",
  );
  if (!across || !down) return false;
  const coverage = mask
    ? { data: mask.data, frame: dimensions(mask.rect) }
    : uncovered;
  const layout = Uint32Array.of(
    ...area,
    target.width,
    target.height,
    ...coverage.frame,
  );
  return (
    lib.fontWindow(
      page.width,
      page.bgra,
      coverage.data,
      layout,
      across,
      down,
      out,
    ) === 1
  );
}

// The caller finishes one ONNX invocation, including disposal, before
// requesting its next block. Keep a single buffer per page and model.
// Do not share a tensor between concurrent requests on the same worker.
export function createNativeFontSampler(
  page: Page,
  kind: "expression" | "texture",
) {
  const texture = kind === "texture";
  const limit = texture ? 8 : 16;
  const cell = texture ? 96 * 96 : 64 * 64;
  let storage: Float32Array | undefined;
  const frame = new Uint32Array(5);
  frame[4] = Number(texture);
  const threshold = new Uint32Array(1);
  return (rect: Rect) => {
    const area = cropDimensions(page, rect);
    if (!area) return;
    const sample = acquireRaster()?.fontSupport;
    if (!sample) return;
    frame.set(area);
    storage ??= new Float32Array(limit * cell);
    const count = sample(page.width, page.bgra, frame, threshold, storage);
    if (count === undefined || count > limit || threshold[0] > 255) return;
    if (!count) return null;
    return {
      count,
      values: storage.subarray(0, count * cell),
      threshold: threshold[0],
    };
  };
}

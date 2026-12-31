import { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
import { letterArtStage } from "./nativeLettering";

export function trySpeechSpace(
  src: PNG,
  clean: PNG,
  frame: BBox,
  areas: BBox[],
  vertical: boolean,
) {
  const read = letterArtStage("speechSpace", src, clean);
  if (!read || areas.length > 1024) return;
  const { width, height } = src;
  const layout = new Uint32Array(5 + areas.length * 4);
  layout.set([frame.x, frame.y, frame.w, frame.h, Number(vertical)]);
  for (let i = 0; i < areas.length; i++) {
    const b = areas[i];
    const left = Math.floor(b.x),
      top = Math.floor(b.y);
    layout.set(
      [left, top, Math.ceil(b.x + b.w) - left, Math.ceil(b.y + b.h) - top],
      5 + i * 4,
    );
  }
  const along = vertical ? height : width;
  const limits = new Float64Array(2 + along * 2);
  // Keep only the horizontal runs to restore, never the full index queue.
  // A heavily fragmented balloon can decline the supplied capacity.
  const spans = new Uint32Array(Math.min(65536, 16 * height));
  const n = read(width, src.data, clean.data, layout, limits, spans);
  if (n === undefined) return;
  if (!n) return null;
  const background = new PNG({ width, height });
  clean.data.copy(background.data);
  for (let i = 0; i < 2 * n; i += 2) {
    const start = 4 * spans[i];
    src.data.copy(background.data, start, start, 4 * spans[i + 1]);
  }
  return {
    background,
    start: limits[0],
    end: limits[1],
    low: limits.subarray(2, 2 + along),
    high: limits.subarray(2 + along),
  };
}

export function tryWholePen(
  src: PNG,
  clean: PNG,
  pen: number,
  density: number,
) {
  const read = letterArtStage("wholePen", src, clean);
  if (!read) return;
  const result = new Float64Array(1);
  if (
    read(
      src.width,
      src.data,
      clean.data,
      Float64Array.of(pen, density),
      result,
    ) === 1
  )
    return result[0];
}

export function tryWordRim(layer: PNG, width: number, tone: number) {
  return (
    letterArtStage("wordRim", layer)?.(
      layer.width,
      Float64Array.of(width, tone),
      layer.data,
    ) === 1
  );
}

const rays = new Float64Array(32);
for (let j = 0; j < 16; j++) {
  const angle = (j * Math.PI) / 8;
  rays[2 * j] = Math.cos(angle);
  rays[2 * j + 1] = Math.sin(angle);
}

export function tryMotionMarks(src: PNG, clean: PNG) {
  const read = letterArtStage("motionMarks", src, clean);
  if (!read) return;
  const records = new Float64Array(24 * 11);
  // At most 24 chips of radius <= 3.4% of the short side. For a fixed
  // (width + height) the largest possible footprint is square.
  const side = Math.ceil(0.068 * Math.min(src.width, src.height));
  const indices = new Uint32Array(side * side * 24);
  const n = read(src.width, src.data, clean.data, rays, records, indices);
  if (n === undefined) return;
  if (!n) return null;
  const marks = [];
  for (let i = 0; i < n; i++) {
    const [x, y, r, line, ratio, left, top, w, h, offset, size] =
      records.subarray(i * 11, i * 11 + 11);
    const chip = size
      ? {
          x: left,
          y: top,
          w,
          h,
          cx: x,
          cy: y,
          indices: indices.subarray(offset, offset + size),
        }
      : undefined;
    marks.push({ x, y, r, line, ratio, chip });
  }
  return marks;
}

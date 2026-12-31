import { tryCroppedMasks } from "../runtimeSupport/nativeMaskComponents";
import { tryDrawMask, tryRetouch } from "../runtimeSupport/nativeRetouch";
import { visitMaskRuns, cropMaskRuns } from "../maskRowRuns";
import { clamp } from "../../shared/geometry";
import type {
  InpaintingMaskStroke,
  InpaintingPoint,
  InpaintingRetouchShapeGeometry,
} from "../../shared/inpaintingTypes";
import type { PixelRect } from "./maskGeometry";

type Rgb = {
  r: number;
  g: number;
  b: number;
};

export function sanitizeMaskStrokes(
  strokes: InpaintingMaskStroke[],
  width: number,
  height: number,
): InpaintingMaskStroke[] {
  return strokes
    .map((stroke) => ({
      radiusPx: clamp(Math.round(stroke.radiusPx), 2, 180),
      points: sanitizePoints(stroke.points, width, height),
    }))
    .filter((stroke) => stroke.points.length > 0)
    .slice(0, 200);
}

export function buildMaskFromStrokes(
  strokes: InpaintingMaskStroke[],
  width: number,
  height: number,
  shapes: InpaintingRetouchShapeGeometry[] = [],
): Uint8Array {
  const mask = new Uint8Array(width * height);
  if (tryDrawMask(strokes, shapes, width, mask)) return mask;
  for (const stroke of strokes) {
    for (let index = 0; index < stroke.points.length; index += 1) {
      const previous = stroke.points[index - 1] ?? stroke.points[index];
      const current = stroke.points[index];
      for (const point of interpolatePoints(
        previous,
        current,
        Math.max(1, stroke.radiusPx * 0.35),
      )) {
        drawMaskCircle(mask, width, height, point, stroke.radiusPx);
      }
    }
  }
  for (const shape of shapes) {
    const bounds = resolveRetouchShapeBounds(shape, width, height);
    if (shape.kind === "ellipse")
      visitEllipse(bounds, (x, y) => {
        mask[y * width + x] = 1;
      });
    else
      for (let y = bounds.top; y <= bounds.bottom; y++)
        mask.fill(1, y * width + bounds.left, y * width + bounds.right + 1);
  }
  return mask;
}

export function maskComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea: number,
): Array<{ rect: PixelRect; area: number; data: Uint8Array }> {
  const native = tryCroppedMasks(mask, width, height, minArea);
  if (native) return native;
  const components: Array<{ area: number; data: Uint8Array; rect: PixelRect }> =
    [];
  visitMaskComponents(mask, width, height, minArea, (runs, area, rect) => {
    const data = cropMaskRuns(runs, width, rect);
    components.push({ area, data, rect });
  });
  return components.sort((left, right) => right.area - left.area);
}

/**
 * Each pair is a [start,end) interval on one scanline. The queue belongs to
 * this pass and is reused once the callback returns. Visiting the rows on
 * either side including one pixel at each end preserves 8-connectivity.
 */
export function visitMaskComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea: number,
  visit: (runs: readonly number[], area: number, rect: PixelRect) => void,
): void {
  if (!Number.isSafeInteger(width) || width <= 0 || height <= 0) return;
  visitMaskRuns(mask, width, height, 8, minArea, visit);
}

export function readRgb(
  bitmap: Buffer,
  width: number,
  x: number,
  y: number,
): Rgb {
  const offset = (y * width + x) * 4;
  return {
    b: bitmap[offset] ?? 0,
    g: bitmap[offset + 1] ?? 0,
    r: bitmap[offset + 2] ?? 0,
  };
}

export function applyRetouchStroke(
  bitmap: Buffer,
  originalBitmap: Buffer,
  width: number,
  height: number,
  points: Array<{ x: number; y: number }>,
  radiusPx: number,
  mode: "paint" | "restore",
  paintColor: ReturnType<typeof parseHexColor> | null,
): void {
  const radius = clamp(Math.round(radiusPx), 2, 180);
  if (
    tryRetouch(
      bitmap,
      originalBitmap,
      width,
      height,
      { kind: "stroke", points, radiusPx: radius },
      mode === "paint" ? paintColor : null,
    )
  )
    return;
  for (let index = 0; index < points.length; index += 1) {
    const previous = points[index - 1] ?? points[index];
    const current = points[index];
    for (const point of interpolatePoints(
      previous,
      current,
      Math.max(1, radius * 0.35),
    )) {
      applyRetouchCircle(
        bitmap,
        originalBitmap,
        width,
        height,
        point,
        radius,
        mode,
        paintColor,
      );
    }
  }
}

export function applyRetouchCircle(
  bitmap: Buffer,
  originalBitmap: Buffer,
  width: number,
  height: number,
  point: InpaintingPoint,
  radius: number,
  mode: "paint" | "restore",
  paintColor: Rgb | null,
): void {
  const cx = clamp(Math.round(point.x), 0, Math.max(0, width - 1));
  const cy = clamp(Math.round(point.y), 0, Math.max(0, height - 1));
  const x1 = clamp(cx - radius, 0, Math.max(0, width - 1));
  const y1 = clamp(cy - radius, 0, Math.max(0, height - 1));
  const x2 = clamp(cx + radius, x1, Math.max(0, width - 1));
  const y2 = clamp(cy + radius, y1, Math.max(0, height - 1));
  for (let y = y1; y <= y2; y += 1) {
    for (let x = x1; x <= x2; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy > radius * radius) {
        continue;
      }
      if (mode === "paint" && paintColor) {
        writeRgb(bitmap, width, x, y, paintColor);
      } else {
        copyPixel(originalBitmap, bitmap, width, x, y);
      }
    }
  }
}

export function applyRetouchRectangle(
  bitmap: Buffer,
  originalBitmap: Buffer,
  width: number,
  height: number,
  geometry: InpaintingRetouchShapeGeometry,
  mode: "paint" | "restore",
  paintColor: Rgb | null,
): void {
  if (
    tryRetouch(
      bitmap,
      originalBitmap,
      width,
      height,
      { ...geometry, kind: "rectangle" },
      mode === "paint" ? paintColor : null,
    )
  )
    return;
  const bounds = resolveRetouchShapeBounds(geometry, width, height);
  for (let y = bounds.top; y <= bounds.bottom; y += 1) {
    for (let x = bounds.left; x <= bounds.right; x += 1) {
      applyRetouchPixel(bitmap, originalBitmap, width, x, y, mode, paintColor);
    }
  }
}

export function applyRetouchEllipse(
  bitmap: Buffer,
  originalBitmap: Buffer,
  width: number,
  height: number,
  geometry: InpaintingRetouchShapeGeometry,
  mode: "paint" | "restore",
  paintColor: Rgb | null,
): void {
  if (
    tryRetouch(
      bitmap,
      originalBitmap,
      width,
      height,
      { ...geometry, kind: "ellipse" },
      mode === "paint" ? paintColor : null,
    )
  )
    return;
  const bounds = resolveRetouchShapeBounds(geometry, width, height);
  visitEllipse(bounds, (x, y) =>
    applyRetouchPixel(bitmap, originalBitmap, width, x, y, mode, paintColor),
  );
}
function visitEllipse(
  bounds: ReturnType<typeof resolveRetouchShapeBounds>,
  draw: (x: number, y: number) => void,
) {
  const centerX = (bounds.left + bounds.right + 1) / 2;
  const centerY = (bounds.top + bounds.bottom + 1) / 2;
  const radiusX = Math.max(0.5, (bounds.right - bounds.left + 1) / 2);
  const radiusY = Math.max(0.5, (bounds.bottom - bounds.top + 1) / 2);
  for (let y = bounds.top; y <= bounds.bottom; y += 1) {
    for (let x = bounds.left; x <= bounds.right; x += 1) {
      const normalizedX = (x + 0.5 - centerX) / radiusX;
      const normalizedY = (y + 0.5 - centerY) / radiusY;
      if (
        normalizedX * normalizedX + normalizedY * normalizedY >
        1 + Number.EPSILON
      ) {
        continue;
      }
      draw(x, y);
    }
  }
}

export function resolveRetouchShapeBounds(
  geometry: InpaintingRetouchShapeGeometry,
  width: number,
  height: number,
): { bottom: number; left: number; right: number; top: number } {
  const startX = clamp(Math.round(geometry.start.x), 0, Math.max(0, width - 1));
  const startY = clamp(
    Math.round(geometry.start.y),
    0,
    Math.max(0, height - 1),
  );
  const endX = clamp(Math.round(geometry.end.x), 0, Math.max(0, width - 1));
  const endY = clamp(Math.round(geometry.end.y), 0, Math.max(0, height - 1));
  return {
    bottom: Math.max(startY, endY),
    left: Math.min(startX, endX),
    right: Math.max(startX, endX),
    top: Math.min(startY, endY),
  };
}

export function sanitizePoints(
  points: InpaintingPoint[],
  width: number,
  height: number,
): InpaintingPoint[] {
  return points
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
    .map((point) => ({
      x: clamp(Math.round(point.x), 0, Math.max(0, width - 1)),
      y: clamp(Math.round(point.y), 0, Math.max(0, height - 1)),
    }))
    .slice(0, 1200);
}

function interpolatePoints(
  from: InpaintingPoint,
  to: InpaintingPoint,
  step: number,
): InpaintingPoint[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.sqrt(dx * dx + dy * dy);
  const count = Math.max(1, Math.ceil(distance / Math.max(1, step)));
  const points: InpaintingPoint[] = [];
  for (let index = 0; index <= count; index += 1) {
    const ratio = index / count;
    points.push({
      x: from.x + dx * ratio,
      y: from.y + dy * ratio,
    });
  }
  return points;
}

export function parseHexColor(value?: string): Rgb {
  const match = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(value ?? "");
  if (!match) {
    return { r: 255, g: 255, b: 255 };
  }
  return {
    r: Number.parseInt(match[1], 16),
    g: Number.parseInt(match[2], 16),
    b: Number.parseInt(match[3], 16),
  };
}

export function rgbToHex(color: Rgb): string {
  return `#${toHex(color.r)}${toHex(color.g)}${toHex(color.b)}`;
}

function drawMaskCircle(
  mask: Uint8Array,
  width: number,
  height: number,
  point: InpaintingPoint,
  radius: number,
): void {
  const cx = clamp(Math.round(point.x), 0, Math.max(0, width - 1));
  const cy = clamp(Math.round(point.y), 0, Math.max(0, height - 1));
  const x1 = clamp(cx - radius, 0, Math.max(0, width - 1));
  const y1 = clamp(cy - radius, 0, Math.max(0, height - 1));
  const x2 = clamp(cx + radius, x1, Math.max(0, width - 1));
  const y2 = clamp(cy + radius, y1, Math.max(0, height - 1));
  for (let y = y1; y <= y2; y += 1) {
    for (let x = x1; x <= x2; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= radius * radius) {
        mask[y * width + x] = 1;
      }
    }
  }
}

function toHex(value: number): string {
  return clamp(Math.round(value), 0, 255).toString(16).padStart(2, "0");
}

function writeRgb(
  bitmap: Buffer,
  width: number,
  x: number,
  y: number,
  color: Rgb,
): void {
  const offset = (y * width + x) * 4;
  bitmap[offset] = color.b;
  bitmap[offset + 1] = color.g;
  bitmap[offset + 2] = color.r;
  bitmap[offset + 3] = 255;
}

function applyRetouchPixel(
  bitmap: Buffer,
  originalBitmap: Buffer,
  width: number,
  x: number,
  y: number,
  mode: "paint" | "restore",
  paintColor: Rgb | null,
): void {
  if (mode === "paint" && paintColor) {
    writeRgb(bitmap, width, x, y, paintColor);
    return;
  }
  copyPixel(originalBitmap, bitmap, width, x, y);
}

function copyPixel(
  source: Buffer,
  target: Buffer,
  width: number,
  x: number,
  y: number,
): void {
  const offset = (y * width + x) * 4;
  target[offset] = source[offset] ?? 0;
  target[offset + 1] = source[offset + 1] ?? 0;
  target[offset + 2] = source[offset + 2] ?? 0;
  target[offset + 3] = source[offset + 3] ?? 255;
}

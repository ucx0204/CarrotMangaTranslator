import { tryTitleReading } from "../runtimeSupport/nativeSound";
import type { PixelRect } from "../../shared/region";

type ReadingImage = { width: number; height: number; toBitmap: () => Buffer };

// A high-contrast row switches between dark and light at least twice
// in each direction. Ignore middle tones, including antialiased edges.
// Require these rows across the upper padding and just inside the box.
function crowded(data: Buffer, width: number, box: PixelRect) {
  const { x, y, w, h } = box;
  function row(j: number) {
    let last = 0;
    let changes = 0;
    for (let i = x; i < x + w; i++) {
      const k = 4 * (j * width + i);
      const brightness = (data[k] + data[k + 1] + data[k + 2]) / 3;
      const tone = brightness < 64 ? -1 : brightness > 192 ? 1 : 0;
      if (!tone) continue;
      if (tone !== last && last && ++changes >= 4) return true;
      last = tone;
    }
    return false;
  }
  function dense(start: number, count: number) {
    let rows = 0;
    for (let j = start; j < start + count; j++) if (row(j)) rows++;
    return rows * 3 >= 2 * count;
  }
  return dense(0, y) && dense(y, Math.min(h, Math.ceil(y / 4)));
}

// Look for separated coloured strokes on contrasting light and dark print.
// If coloured ink reaches either side, the selection may cut a stroke.
function lettering(
  data: Buffer,
  width: number,
  box: PixelRect,
  margin: number,
) {
  const { x, y, w, h } = box;
  // Scale the minimum stroke and side clearance with the available padding.
  const inset = Math.floor(margin / 6);
  let dark = 0,
    light = 0,
    colour = 0,
    rows = 0;
  for (let j = y; j < y + h; j++) {
    let strokes = 0,
      run = 0;
    for (let i = x; i < x + w; i++) {
      const k = 4 * (j * width + i);
      const high = Math.max(data[k], data[k + 1], data[k + 2]);
      const low = Math.min(data[k], data[k + 1], data[k + 2]);
      dark += Number(high < 64);
      light += Number(low > 192);
      if (high - low < 96) {
        run = 0;
        continue;
      }
      if (i < x + inset || i >= x + w - inset) return false;
      colour++;
      if (++run === inset) strokes++;
    }
    if (strokes >= 2) rows++;
  }
  const area = w * h;
  return (
    dark * 32 >= area &&
    light * 32 >= area &&
    colour * 8 >= area &&
    rows * 3 >= h
  );
}

function printedTitle(
  data: Buffer,
  width: number,
  box: PixelRect,
  margin: number,
) {
  for (let k = 3; k < data.length; k += 4) if (data[k] !== 255) return false;
  return crowded(data, width, box) && lettering(data, width, box, margin);
}

// Mask only the padding of the already enlarged local model input. Project
// each edge separately because the two raster dimensions round independently.
export function isolateTitleReading(
  crop: PixelRect,
  target: PixelRect,
  image: ReadingImage,
) {
  const { width, height } = image;
  const x = Math.floor(((target.x - crop.x) * width) / crop.w);
  const y = Math.floor(((target.y - crop.y) * height) / crop.h);
  const right = Math.ceil(((target.x + target.w - crop.x) * width) / crop.w);
  const bottom = Math.ceil(((target.y + target.h - crop.y) * height) / crop.h);
  const margin = Math.min(x, y, width - right, height - bottom);
  if (margin < 6) return;
  const box = { x, y, w: right - x, h: bottom - y };
  const data = image.toBitmap();
  if (data.length !== width * height * 4) return;
  if (!(
    tryTitleReading(data, width, box) ?? printedTitle(data, width, box, margin)
  ))
    return;
  const output = Buffer.alloc(data.length, 255);
  for (let j = y; j < bottom; j++) {
    const start = 4 * (j * width + x);
    data.copy(output, start, start, start + box.w * 4);
  }
  return output;
}

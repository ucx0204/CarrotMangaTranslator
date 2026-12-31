import {
  completeLayeredDisplayTitle,
  completeOutlinedColumns,
} from "../../src/main/inpainting/qwenOutlinedColumns";

export function printedPage() {
  const width = 230,
    height = 285;
  const bitmap = Buffer.alloc(width * height * 4, 0);
  const bounds = { x: 42, y: 48, w: 102, h: 175 };
  const data = new Uint8Array(bounds.w * bounds.h);
  function paint(x: number, y: number, w: number, h: number, tone: number) {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) {
        const p = (row * width + col) * 4;
        bitmap.fill(tone, p, p + 3);
        bitmap[p + 3] = 255;
      }
    }
  }
  function mark(x: number, y: number, w: number, h: number) {
    for (let row = y; row < y + h; row++) {
      const left = (row - bounds.y) * bounds.w + x - bounds.x;
      data.fill(1, left, left + w);
    }
  }
  paint(0, 0, width, height, 4);
  for (const col of [43, 112]) {
    paint(col, 50, 30, 167, 252);
    for (let y = 58; y < 206; y += 22) paint(col + 6, y, 18, 10, 4);
    mark(col + 3, 51, 20, 166);
  }
  const complete = () =>
    completeOutlinedColumns(bitmap, { width, height }, { bounds, data });
  return { bitmap, paint, mark, data, bounds, complete };
}

export function layeredPage() {
  const width = 540,
    height = 250;
  const bitmap = Buffer.alloc(width * height * 4, 177);
  const bounds = { x: 20, y: 24, w: 490, h: 195 };
  const data = new Uint8Array(width * height);
  function paint(
    x: number,
    y: number,
    w: number,
    h: number,
    tone: number,
    selected = false,
  ) {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) {
        const i = row * width + col;
        bitmap.fill(tone, i * 4, i * 4 + 3);
        if (selected) data[i] = 1;
      }
    }
  }
  const layer = (x: number, y: number, ink: number) => {
    paint(x - 3, y - 3, 54, 69, 255 - ink);
    paint(x, y, 48, 63, ink, true);
  };
  const detect = () =>
    completeLayeredDisplayTitle(
      bitmap,
      { width, height },
      { bounds: { x: 0, y: 0, w: width, h: height }, data },
      bounds,
    );
  return { layer, paint, data, detect };
}
export function pairedCaptionStrips() {
  const width = 160,
    height = 230,
    source = Buffer.alloc(width * height * 4, 255);
  const mask = new Uint8Array(width * height);
  for (const x0 of [32, 70]) {
    for (let y = 16; y < 216; y++)
      for (let x = x0; x < x0 + 28; x++) {
        const p = y * width + x;
        source.fill((x + 3 * y) % 9, 4 * p, 4 * p + 3);
        const ry = (y - 25) % 14;
        if (y < 25 || y > 202 || x < x0 + 7 || x > x0 + 19 || ry > 7) continue;
        if (ry < 2 || x === x0 + 9 || x === x0 + 17) {
          source.fill(247, 4 * p, 4 * p + 3);
          mask[p] = Number(x0 === 32 && y < 190);
        }
      }
  }
  const bounds = { x: 0, y: 0, w: width, h: height };
  return { width, height, source, mask, bounds };
}
export function clippedCaptionColumn() {
  const width = 148,
    height = 168,
    bounds = { x: 0, y: 0, w: width, h: height },
    original = Buffer.alloc(width * height * 4, 255),
    stencil = new Uint8Array(width * height);
  const glyph = (x: number, y: number, owned: number) => {
    for (let dy = 0; dy < 15; dy++)
      for (let dx = 0; dx < 14; dx++) {
        if (dx > 2 && (dy < 4 || dy > 6)) continue;
        const i = (y + dy) * width + x + dx;
        original.fill(20, 4 * i, 4 * i + 3);
        stencil[i] = Number(dy < owned);
      }
  };
  for (const x of [55, 80, 103]) for (const y of [19, 43, 67]) glyph(x, y, 15);
  glyph(31, 90, 3);
  glyph(30, 109, 0);
  for (let y = 0; y < height; y++)
    original.fill(8, 4 * (y * width + 22), 4 * (y * width + 22) + 3);

  return { width, height, bounds, original, stencil };
}

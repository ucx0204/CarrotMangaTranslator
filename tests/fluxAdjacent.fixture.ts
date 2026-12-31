const width = 1000,
  height = 1000;
const selection = { x: 180, y: 280, w: 246, h: 106 };
const crop = { x: 115, y: 230, w: 396, h: 221 };
const dark = Buffer.from([26, 26, 26, 255]);
const white = Buffer.alloc(4, 255);
const yellow = Buffer.from([3, 192, 246, 255]);
const green = Buffer.from([12, 198, 40, 255]);
const pageIndex = (x: number, y: number) => 4 * (y * width + x);
const cropIndex = (x: number, y: number) =>
  4 * ((y - crop.y) * crop.w + x - crop.x);

function draw(
  bitmap: Buffer,
  x: number,
  y: number,
  w: number,
  h: number,
  ink: Buffer,
) {
  for (let j = y; j < y + h; j++)
    bitmap.fill(ink, pageIndex(x, j), pageIndex(x + w, j));
}

export function fluxEdit(paper = false) {
  const bg = paper ? white : dark;
  const bitmap = Buffer.alloc(4 * width * height, bg);
  const generated = Buffer.alloc(4 * crop.w * crop.h, bg);
  // The neighbouring strokes extend 14px into the OCR selection. Leave
  // only two pixels between their ends and the first line of the title.
  for (let x = 195; x < 410; x += 6)
    draw(bitmap, x, 260, 2, 34, paper ? yellow : white);
  draw(bitmap, 199, 296, 200, 68, paper ? green : yellow);
  const edit = {
    bitmap,
    generated,
    width,
    height,
    selection,
    crop,
    write: crop,
    feather: 24,
  };
  return edit;
}
export {
  width,
  height,
  selection,
  crop,
  dark,
  white,
  yellow,
  green,
  pageIndex,
  cropIndex,
  draw,
};

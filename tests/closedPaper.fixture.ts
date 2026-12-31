export function closedField() {
  const w = 116,
    h = 96,
    input = Buffer.alloc(w * h * 4, 255),
    mask = new Uint8Array(w * h);
  function paint(x: number, y: number, value: number, selected = false) {
    const i = y * w + x;
    input.fill(value, 4 * i, 4 * i + 3);
    if (selected) mask[i] = 255;
  }
  for (let x = 12; x < 106; x++) {
    paint(x, 8, 25);
    paint(x, 85, 25);
  }
  for (let y = 8; y <= 85; y++) {
    paint(12, y, 25);
    paint(105, y, 25);
  }
  for (let y = 47; y < 62; y++) paint(24, y, 151);
  const clean = Buffer.from(input);
  for (const y of [26, 43, 60]) {
    for (let v = y; v < y + 8; v++)
      for (let x = 52; x < 61; x++) paint(x, v, 17, x <= 57);
  }
  for (let y = 43; y < 47; y++)
    for (let x = 62; x < 65; x++) paint(x, y, 62, true);
  for (let y = 48; y < 51; y++) for (let x = 62; x < 65; x++) paint(x, y, 76);
  return { input, mask, clean, w, h, paint };
}

export function burstField() {
  const width = 110,
    height = 120,
    scan = Buffer.alloc(width * height * 4, 255),
    mask = new Uint8Array(width * height);
  const draw = (x: number, y: number, intensity: number) =>
    scan.fill(intensity, 4 * (y * width + x), 4 * (y * width + x) + 3);
  for (const top of [30, 51, 72, 93])
    for (let y = top; y < top + 10; y++)
      for (let x = 49; x < 57; x++) {
        draw(x, y, 45);
        mask[y * width + x] = 1;
      }
  for (let x = 9; x < 40; x++) draw(x, 52, 60);
  for (let x = 40; x < 49; x++) draw(x, 52, 248);
  return { scan, mask, width, height };
}

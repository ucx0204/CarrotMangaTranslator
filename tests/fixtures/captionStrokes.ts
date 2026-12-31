export function note(turn = false, uniform = false) {
  const width = 192,
    height = 192,
    size = width * height;
  const stencil = new Uint8Array(size),
    owner = new Uint8Array(size);
  const original = Buffer.alloc(size * 4, 255);
  const at = (x: number, y: number) => (turn ? x * width + y : y * width + x);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = at(x, y),
        k = i * 4;
      if (x <= 32 || y <= 32 || x >= 160 || y >= 160) {
        original.fill((y * 29 + x * 11) % 205, k, k + 3);
        continue;
      }
      owner[i] = 1;
      if (x === 64 && y >= 52 && y <= 132) original.fill(61, k, k + 3);
    }
  const stroke = (i: number, j: number) => {
    const wide = !uniform && (j + i) % 2 === 1;
    const right = wide ? 13 : 10;
    for (let a = 0; a < right; a++)
      for (let b = 0; b < 14; b++) {
        const u = at(44 + i * 28 + a, 44 + j * 28 + b),
          k = 4 * u;
        stencil[u] = 255;
        if (
          a === 1 ||
          a === 2 ||
          b === 5 ||
          b === 6 ||
          (wide && ((a >= 9 && a <= 11) || b < 2))
        )
          original.fill(12, k, k + 3);
      }
  };
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) stroke(i, j);
  for (const [u, v] of [
    [40, 40],
    [144, 144],
  ])
    stencil[at(u, v)] = 255;
  for (let y = 36; y < 56; y++)
    for (let x = 85; x < 151; x++) {
      const q = at(x, y),
        k = q * 4;
      if (original[k] === 255)
        original.fill(142 + ((x * 37 + y * 19) % 112), k, k + 3);
    }
  const inkBounds = { x: 40, y: 40, w: 105, h: 105 };
  const crop = { width, height, original, stencil, inkBounds };
  const copy = Buffer.from(original),
    cleared = Buffer.from(original);
  for (let i = 0; i < size; i++)
    if (stencil[i]) cleared.fill(252, 4 * i, 4 * i + 3);
  return { crop, owner, at, copy, cleared };
}
type Layout = {
  transposed?: boolean;
  repeated?: boolean;
  sparse?: boolean;
};
export function caption({ transposed, repeated, sparse }: Layout = {}) {
  const width = transposed ? 236 : 184,
    height = transposed ? 184 : 236;
  const inkBounds = { x: 20, y: 20, w: width - 40, h: height - 40 };
  const idx = (x: number, y: number) =>
    transposed ? (x + 20) * width + y + 20 : (y + 20) * width + x + 20;
  const original = Buffer.alloc(width * height * 4, 255);
  const owner = new Uint8Array(width * height),
    stencil = new Uint8Array(width * height);
  for (let v = 0; v < 196; v++)
    for (let u = 0; u < 144; u++) {
      const k = idx(u, v);
      owner[k] = 1;
      stencil[k] = 255;
      if (
        v % 31 < 25 &&
        v >= 8 &&
        v < 188 &&
        ((u >= 10 && u < 31) || (u >= 106 && u < 127))
      )
        original.fill(4, k * 4, k * 4 + 3);
    }
  const result = Buffer.alloc(original.length, 255);
  function glyphs(target: Buffer, x: number, count = 4, tone = 9) {
    for (let i = 0; i < count; i++) {
      const top = 26 + (sparse ? 50 : 14) * i;
      const heavy = !repeated && i % 2 === 1;
      for (let v = 0; v < 9; v++)
        for (let u = 0; u < 8; u++) {
          if (u === 1 || v === 5 || (heavy && (u === 6 || v === 1))) {
            const k = idx(x + u, top + v);
            target.fill(tone, 4 * k, 4 * k + 3);
          }
        }
    }
  }
  const crop = { width, height, inkBounds, original, stencil };
  return { crop, owner, result, glyphs, idx };
}

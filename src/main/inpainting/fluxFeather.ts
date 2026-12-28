import type { PixelRect } from "./maskGeometry";

// Each column contributes (x - column)^2 + verticalDistance^2. Keep the
// lower envelope as the first integer x won by each surviving column.
function crossings(
  squares: Uint16Array,
  columns: Int32Array,
  starts: Int32Array,
  limit: number,
) {
  let last = -1;
  for (let x = 0; x < squares.length; x++) {
    if (squares[x] >= limit) continue;
    let start = 0;
    while (last >= 0) {
      const q = columns[last];
      start = Math.ceil(
        ((x - q) * (x + q) + squares[x] - squares[q]) / (2 * (x - q)),
      );
      if (start > starts[last]) break;
      last--;
    }
    columns[++last] = x;
    starts[last] = last ? start : 0;
  }
  return last;
}

function canScan(width: number, height: number, b: PixelRect) {
  return (
    [width, height, b.x, b.y, b.w, b.h].every(Number.isSafeInteger) &&
    width <= 2 ** 26 &&
    height <= 2 ** 30 &&
    b.x >= 0 &&
    b.y >= 0 &&
    b.x + b.w <= width &&
    b.y + b.h <= height
  );
}

/** The compositor visits missing pixels in row order. Keep the exact
 * Euclidean distance and allocate scratch space only for a real feather.
 * The direct search is cheaper at small radii and handles unusual inputs. */
export function fluxFeatherDistanceSq(
  mask: Uint8Array,
  width: number,
  bounds: PixelRect,
  radius: number,
  allowed?: Uint8Array,
) {
  if (
    radius < 5 ||
    radius > 48 ||
    !Number.isSafeInteger(radius) ||
    !canScan(width, mask.length / width, bounds)
  )
    return;
  let distance: ReturnType<typeof scanRows> | undefined;
  return (x: number, y: number) => {
    distance ??= scanRows(mask, width, bounds, radius, allowed);
    return distance(x, y);
  };
}

// A seed beyond the crop or tile can reach a write pixel. Only the radius
// around the clipped write bounds is needed on each side of the scan.
function scanRows(
  mask: Uint8Array,
  width: number,
  bounds: PixelRect,
  radius: number,
  allowed?: Uint8Array,
) {
  const left = Math.max(0, bounds.x - radius + 1);
  const right = Math.min(width, bounds.x + bounds.w + radius - 1);
  const top = Math.max(0, bounds.y - radius + 1);
  const bottom = Math.min(
    mask.length / width,
    bounds.y + bounds.h + radius - 1,
  );
  const size = right - left;
  const above = new Int32Array(size).fill(top - radius);
  const below = new Int32Array(size);
  const squares = new Uint16Array(size);
  const columns = new Int32Array(size);
  const starts = new Int32Array(size);
  function next(i: number, y: number) {
    for (let p = y * width + left + i; y < bottom; y++, p += width)
      if (mask[p] && (!allowed || allowed[p])) return y;
    return bottom + radius;
  }
  for (let i = 0; i < size; i++) below[i] = next(i, top);
  let row = -1,
    last = -1,
    cursor = 0;
  function scan(y: number) {
    row = y;
    cursor = 0;
    for (let i = 0; i < size; i++) {
      while (below[i] <= y) {
        above[i] = below[i];
        below[i] = next(i, below[i] + 1);
      }
      const dy = Math.min(radius, y - above[i], below[i] - y);
      squares[i] = dy * dy;
    }
    last = crossings(squares, columns, starts, radius * radius);
  }
  return (pageX: number, y: number) => {
    if (y !== row) scan(y);
    if (last < 0) return radius * radius;
    const x = pageX - left;
    while (cursor < last && starts[cursor + 1] <= x) cursor++;
    const col = columns[cursor];
    return (x - col) ** 2 + squares[col];
  };
}

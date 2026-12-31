import type { PNG } from "pngjs";
import { tryPrintedStroke } from "../runtimeSupport/nativeLetterIslands";
// A lengthener is a stroke, not another syllable. Its closed printed
// interior gives us its direction, length and thickness independently
// of the number of characters in the two translated fragments.
export function printedStroke(src: PNG, q: Uint32Array, n: number) {
  const { data, width: w } = src;
  let x = 0,
    y = 0,
    xx = 0,
    xy = 0,
    yy = 0,
    detail = 0;
  const measured = tryPrintedStroke(w, data, q, n);
  if (measured) [x, y, xx, xy, yy, detail] = measured;
  else
    for (let j = 0; j < n; j++) {
      const i = q[j],
        a = i % w,
        b = (i - a) / w,
        k = 4 * i + 1;
      x += a;
      y += b;
      xx += a * a;
      xy += a * b;
      yy += b * b;
      if (a < 2 || a >= w - 2 || b < 2 || b >= src.height - 2) continue;
      const average =
        (data[k - 8] + data[k + 8] + data[k - 8 * w] + data[k + 8 * w]) / 4;
      if (Math.abs(data[k] - average) > 50) detail++;
    }

  x /= n;
  y /= n;
  xx = xx / n - x * x;
  xy = xy / n - x * y;
  yy = yy / n - y * y;
  const total = xx + yy,
    d = Math.hypot(xx - yy, 2 * xy);
  return {
    x,
    y,
    detail: detail / n,
    length: Math.sqrt(6 * (total + d)),
    thickness: Math.sqrt(6 * Math.max(0, total - d)),
    angle: Math.atan2(2 * xy, xx - yy) / 2,
  };
}

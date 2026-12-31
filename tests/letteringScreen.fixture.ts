import { PNG } from "pngjs";

export function screen(vertical = false, rates = [0.22, 0.22], side = 96) {
  const src = new PNG({
    width: vertical ? 256 : 384,
    height: vertical ? 384 : 256,
  });
  src.data.fill(255);
  rates.forEach((rate, i) => {
    const first = 32 + i * 172,
      start = 42 + i * 65;
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++) {
        const offset = vertical
          ? (first + x) * src.width + start + y
          : (start + y) * src.width + first + x;
        const t = rate * Math.PI * 2;
        const wave = Math.round(
          66 + 30 * (Math.cos(t * (x + y)) + Math.cos(t * (x - y))),
        );
        const v = wave > 80 ? 126 : 14;
        src.data.set([v, v, v, 255], 4 * offset);
      }
  });
  return src;
}

export function imprint(
  opts: {
    side?: number;
    edge?: number;
    period?: number;
    dark?: number;
    count?: number;
    connected?: boolean;
    vertical?: boolean;
    first?: number;
  } = {},
) {
  const { side, edge, period, dark, count, connected, vertical } = {
    side: 95,
    edge: 5,
    period: 5.5,
    dark: 0.93,
    count: 2,
    connected: true,
    vertical: false,
    ...opts,
  };
  const src = new PNG({
    width: vertical ? 256 : 384,
    height: vertical ? 384 : 256,
  });
  src.data.fill(255);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 384; x++) {
      const i = vertical ? x * src.width + y : y * src.width + x;
      let c = 255;
      for (let j = 0; j < count; j++) {
        const x0 = j ? 200 : 55,
          y0 = 40;
        const d = Math.min(x - x0, x0 + side - x, y - y0, y0 + 170 - y);
        const t = (2 * Math.PI) / period;
        const r = Math.cos(t * (x + y)) + Math.cos(t * (x - y));
        if (d >= 0 && d < edge) c = 0;
        if (d >= edge + 2) c = r < -(j ? dark : (opts.first ?? dark)) ? 7 : 255;
      }
      if (connected && x >= 60 && x < 210 && y >= 40 && y < 44) c = 0;
      src.data.set([c, c, c, 255], i * 4);
    }
  }
  return src;
}

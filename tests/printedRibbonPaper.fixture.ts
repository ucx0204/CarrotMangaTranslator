type Ink =
  | "letters"
  | "blank"
  | "dense"
  | "blocks"
  | "cluster"
  | "bar"
  | "mixed"
  | "opposite"
  | "short";
type RibbonOptions = {
  color?: number[];
  slope?: number;
  reversed?: boolean;
  shadow?: boolean;
  ink?: Ink;
  lowerInk?: Ink;
  gap?: number;
  lowerSlope?: number;
  lowerHeight?: number;
  lowerTint?: number;
  notch?: number;
};
function lettering(u: number, v: number, ink: Ink) {
  if (ink === "blank") return 0;
  if (ink === "dense") return Math.abs(u) <= 13 && v >= 3 && v <= 26 ? 1 : 0;
  if (ink === "bar" && v >= 5 && v < 9) return 1;
  if (ink === "blocks") return Math.abs(u) <= 6 && v >= 6 && v <= 23 ? 1 : 0;
  if (ink === "short") return Math.abs(u) <= 8 && v >= 11 && v <= 17 ? 1 : 0;
  return glyph(u, v);
}
function glyph(u: number, v: number) {
  if (u < -8 || u > 8 || v < 5 || v > 24) return 0;
  if (u <= -6 || v < 8 || v > 21 || (u > 5 && v > 11)) return 1;
  return u === -5 || v === 8 || v === 21 ? 0.15 : 0;
}

/** Draw two folded bands into a 246 by 136 area at the default slope.
 * Pass {ink: "blank"} for the same geometry without the printed line. */
export function drawPrintedRibbons(
  bitmap: Buffer,
  stride: number,
  x: number,
  y: number,
  options: RibbonOptions = {},
) {
  const {
    color = [162, 176, 47],
    slope = -0.13,
    reversed = false,
    gap = 12,
    ink = "letters",
    lowerInk = ink,
    lowerSlope = slope,
    lowerHeight = 30,
    lowerTint = 0,
    notch = 9,
  } = options;
  const put = (u: number, v: number, bgr: number[]) => {
    const at = 4 * ((y + v) * stride + x + u);
    for (let c = 0; c < 3; c++)
      bitmap[at + c] = Math.round(reversed ? 255 - bgr[c] : bgr[c]);
    bitmap[at + 3] = 255;
  };
  const upper = (u: number) => 46 + Math.round((u - 125) * slope);
  const lower = (u: number) => 76 + gap + Math.round((u - 125) * lowerSlope);
  if (options.shadow !== false) {
    const fold = color.map((c) => 0.72 * c);
    for (let u = 91; u <= 180; u++)
      for (let v = upper(u) + 30; v < lower(u); v++) put(u, v, fold);
  }
  function face(
    top: (u: number) => number,
    from: number,
    to: number,
    h: number,
    mode: Ink,
    stock: number[],
    first: boolean,
  ) {
    const count = first ? 5 : 4;
    const pitch = mode === "cluster" ? 19 : 32;
    const middle = (from + to) / 2;
    for (let u = from - 2; u <= to + 2; u++) {
      const index = Math.round((u - middle) / pitch + (count - 1) / 2);
      const center = Math.round(middle + (index - (count - 1) / 2) * pitch);
      const white = index % 2 === 0 ? [255, 255, 255] : [171, 246, 248];
      const pigment =
        mode === "opposite" || (mode === "mixed" && index === 1)
          ? [0, 0, 0]
          : white;
      for (let v = -2; v < h + 2; v++) {
        const cut = Math.round(
          notch * Math.max(0, 1 - Math.abs(v - h / 2) / (h / 2)),
        );
        const a = from + (first ? cut : 0),
          b = to - (first ? 0 : cut);
        if (u < a - 2 || u > b + 2) continue;
        if (u < a || u > b || v < 0 || v >= h) {
          put(u, top(u) + v, [96, 180, 241]);
          continue;
        }
        const opacity =
          index >= 0 && index < count ? lettering(u - center, v, mode) : 0;
        put(
          u,
          top(u) + v,
          stock.map((value, i) => value + (pigment[i] - value) * opacity),
        );
      }
    }
  }
  face(upper, 10, 186, 30, ink, color, true);
  face(
    lower,
    86,
    225,
    lowerHeight,
    lowerInk,
    color.map((c) => c + lowerTint),
    false,
  );
}

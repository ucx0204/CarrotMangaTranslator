import { describeLetteringText } from "../../shared/letteringTextStructure";
export type PenStroke = {
  xy: number[];
  thickness: number;
  round?: boolean;
  dot?: boolean;
};
type Frame = { x: number; y: number; w: number; h: number };
type Syllable = ReturnType<typeof describeLetteringText>["hangul"][number];
export type Letter = {
  strokes: PenStroke[];
  unit: number;
  punctuation: boolean;
  split?: boolean;
  thin?: boolean;
  components: number;
  holes: number;
};
type Script = Record<string, number[][]>;

// Center lines of the simple onset and coda components. All measures below
// use a local 100-unit em. A one-point path denotes a circular mark.
const pen: Script = {
  ㄱ: [[0, 3, 100, 0, 87, 100]],
  ㄴ: [[1, 0, 1, 100, 100, 100]],
  ㄷ: [
    [0, 2, 100, 2],
    [1, 2, 1, 100, 100, 100],
  ],
  ㄹ: [[0, 0, 100, 0, 100, 49, 1, 49, 1, 100, 100, 100]],
  ㅁ: [[0, 0, 0, 100, 100, 100, 100, 0, 0, 0]],
  ㅂ: [
    [0, 0, 0, 100, 100, 100, 100, 0],
    [1, 48, 99, 48],
  ],
  ㅅ: [
    [56, 0, 43, 48, 0, 100],
    [48, 31, 67, 73, 98, 100],
  ],
  ㅈ: [
    [1, 1, 96, 1],
    [57, 6, 40, 51, 0, 100],
    [46, 35, 68, 73, 98, 100],
  ],
  ㅊ: [
    [24, 0, 67, 0],
    [3, 29, 98, 29],
    [57, 33, 45, 60, 0, 100],
    [48, 50, 67, 73, 100, 97],
  ],
  ㅋ: [
    [0, 2, 100, 2, 95, 100],
    [1, 48, 97, 48],
  ],
  ㅌ: [
    [0, 0, 100, 0],
    [0, 47, 86, 47],
    [0, 0, 0, 100, 100, 100],
  ],
  ㅍ: [
    [3, 1, 96, 1],
    [24, 4, 26, 98],
    [75, 3, 73, 99],
    [0, 100, 100, 100],
  ],
  ㅎ: [
    [29, 0, 76, 0],
    [3, 27, 93, 27],
  ],
};
const doubles: Record<string, string> = {
  ㄲ: "ㄱㄱ",
  ㄸ: "ㄷㄷ",
  ㅃ: "ㅂㅂ",
  ㅆ: "ㅅㅅ",
  ㅉ: "ㅈㅈ",
  ㄳ: "ㄱㅅ",
  ㄵ: "ㄴㅈ",
  ㄶ: "ㄴㅎ",
  ㄺ: "ㄹㄱ",
  ㄻ: "ㄹㅁ",
  ㄼ: "ㄹㅂ",
  ㄽ: "ㄹㅅ",
  ㄾ: "ㄹㅌ",
  ㄿ: "ㄹㅍ",
  ㅀ: "ㄹㅎ",
  ㅄ: "ㅂㅅ",
};
const compound: Record<string, string> = {
  ㅘ: "ㅗㅏ",
  ㅙ: "ㅗㅐ",
  ㅚ: "ㅗㅣ",
  ㅝ: "ㅜㅓ",
  ㅞ: "ㅜㅔ",
  ㅟ: "ㅜㅣ",
  ㅢ: "ㅡㅣ",
};

function ring(out: PenStroke[], box: Frame, t: number) {
  const xy: number[] = [];
  const { x, y, w, h } = box;
  const count = 36;
  for (let i = 0; i <= count; i++) {
    const theta = (Math.PI * 2 * i) / count - 1.15;
    xy.push(
      x + w * (0.5 + 0.5 * Math.cos(theta)),
      y + h * (0.5 + 0.5 * Math.sin(theta)),
    );
  }
  out.push({ xy, thickness: Math.min(t, w * 0.6, h * 0.6), round: true });
}

function stacked(symbol: string) {
  return "ㄹㅂㅊㅋㅌ".includes(symbol);
}
function simple(
  out: PenStroke[],
  symbol: string,
  box: Frame,
  penWidth: number,
) {
  const { x, y, w, h } = box;
  const rows = stacked(symbol) ? 3 : 2;
  const thickness = Math.min(
    penWidth,
    w * (symbol === "ㅍ" ? 0.32 : 0.56),
    h * (rows === 3 ? 0.29 : 0.55),
    symbol === "ㅊ" ? h * 0.22 : Infinity,
  );
  if (symbol === "ㅇ") return ring(out, box, thickness);
  for (const stroke of pen[symbol]) {
    const xy = stroke.map((n, i) =>
      i % 2 ? y + (h * n) / 100 : x + (w * n) / 100,
    );
    out.push({
      xy,
      thickness: symbol === "ㅎ" ? Math.min(thickness, h * 0.179) : thickness,
    });
  }
  if (symbol === "ㅎ")
    ring(
      out,
      { x: x + 0.14 * w, y: y + 0.5 * h, w: w * 0.72, h: h * 0.5 },
      Math.min(thickness, h * 0.197),
    );
}
function consonant(out: PenStroke[], symbol: string, box: Frame, t: number) {
  const pair = doubles[symbol];
  if (!pair) return simple(out, symbol, box, t);
  const gap = Math.min(t * 1.42, box.w * 0.29),
    w = (box.w - gap) / 2;
  const width = Math.min(t * 0.9, gap * 0.64);
  simple(out, pair[0], { ...box, w }, width);
  simple(out, pair[1], { ...box, w, x: box.x + w + gap }, width);
}
function stem(v: string, left: boolean, double: boolean, inset: number) {
  if (v === "ㅣ") return 77;
  if (left) return double ? 75 : 89 - inset;
  return double ? 68 : 78;
}
function upright(
  out: PenStroke[],
  v: string,
  y: number,
  t: number,
  inset: number,
) {
  const left = "ㅓㅔㅕㅖ".includes(v),
    double = "ㅐㅒㅔㅖ".includes(v);
  const x = stem(v, left, double, inset);
  const thickness = double ? Math.min(t, 9) : Math.min(t, 15);
  if (v !== "ㅣ") {
    const branches = "ㅑㅒㅕㅖ".includes(v) ? [0.34, 0.66] : [0.48];
    for (const b of branches) {
      const start = left ? (double ? 61 : x - 18) : x,
        end = left ? x : double ? 79 : 96;
      out.push({
        xy: [start, 5 + (y - 5) * b, end, 5 + (y - 5) * b],
        thickness: Math.min(thickness, (y - 5) * 0.23),
      });
    }
  }
  out.push({
    xy: [x, v === "ㅣ" ? 0 : 3, x, v === "ㅣ" ? y + 2 : y],
    thickness,
  });
  if (double) out.push({ xy: [94, 2, 94, y + 1], thickness });
}
// A short upstroke can disappear into its crossbar at display size.
// Keep at least a full nib between its new tip and any onset segment.
function clearStem(out: PenStroke[], x: number, tip: number, width: number) {
  for (const { xy, thickness } of out) {
    const gap = Math.max(width, thickness) * 1.25;
    for (let i = 2; i < xy.length; i += 2) {
      if (
        Math.min(xy[i - 2], xy[i]) <= x + gap &&
        Math.max(xy[i - 2], xy[i]) >= x - gap &&
        Math.max(xy[i - 1], xy[i + 1]) + gap > tip
      )
        return false;
    }
  }
  return true;
}
function level(
  out: PenStroke[],
  v: string,
  right: number,
  y: number,
  t: number,
  compoundRise: boolean,
) {
  const down = v === "ㅜ" || v === "ㅠ";
  const side = (right + 4) / 2;
  const mid = down ? y * 0.716 : right < 80 ? y * 0.934 : y * 0.975;
  const thickness = Math.min(t, y * 0.17);
  let start = mid - y * 0.22;
  if (compoundRise && clearStem(out, side, start - thickness * 0.5, thickness))
    start -= thickness * 0.5;
  out.push({ xy: [4, mid, right, mid], thickness });
  if (v === "ㅡ") return;
  const dual = v === "ㅛ" || v === "ㅠ";
  for (const x of dual ? [side * 0.66, side * 1.34] : [side])
    out.push({
      xy: [x, down ? mid : start, x, down ? y : mid],
      thickness,
    });
}
// The onset and vowel share the upper field. Leave room for each
// final's own horizontal bars rather than uniformly squeezing cursive curves.
function baseline(final: Syllable["final"]) {
  return !final ? 96 : final === "ㄹ" ? 53 : "ㄱㄴㅋ".includes(final) ? 59 : 57;
}
function onsetHeight(v: string) {
  if (v === "ㅜ" || v === "ㅠ") return 0.473;
  return v === "ㅡ" ? 0.698 : 0.568;
}
function onsetWidth(vertical: string, horizontal: string) {
  if (!vertical) return 95;
  if ("ㅐㅒㅓㅔㅕㅖ".includes(vertical)) return 48;
  return horizontal ? 54 : 58;
}
function inset(
  initial: string,
  vertical: string,
  horizontal: string,
  open: boolean,
) {
  if (vertical) return horizontal ? 9 : 5;
  if ("ㅇㅎ".includes(initial)) return 22;
  return horizontal === "ㅡ" && open ? 6 : 18;
}
function vowels(vowel: string) {
  const both = compound[vowel];
  const vertical = both?.[1] ?? ("ㅗㅛㅜㅠㅡ".includes(vowel) ? "" : vowel);
  const horizontal = both?.[0] ?? (!vertical ? vowel : "");
  return { vertical, horizontal };
}
function upper(
  out: PenStroke[],
  { initial, vowel, final }: Syllable,
  t: number,
  outlined: boolean,
  compoundRise: boolean,
) {
  const { vertical, horizontal } = vowels(vowel);
  const y = baseline(final);
  const right = onsetWidth(vertical, horizontal);
  const bottom = horizontal ? onsetHeight(horizontal) * y : y - 4;
  const x = inset(initial, vertical, horizontal, !final);
  const w = vertical ? right - x : 100 - x * 2;
  consonant(
    out,
    initial,
    { x, y: horizontal ? 4 : 7, w, h: bottom - (horizontal ? 4 : 7) },
    Math.min(t, 15),
  );
  if (horizontal)
    level(
      out,
      horizontal,
      right + (vertical ? 6 : 0),
      y,
      t,
      compoundRise && !final && !!vertical && horizontal === "ㅗ",
    );
  // An outer contour emphasizes the gap beside a left-facing branch.
  if (vertical) upright(out, vertical, y, t, outlined ? 6 : 0);
}
// Make room for the inner contour of a three-row final consonant.
function lower(out: PenStroke[], symbol: string, t: number, outlined: boolean) {
  const narrow = "ㅇㅅㅎ".includes(symbol);
  const x = narrow ? 23 : outlined ? 21 : 16;
  const y =
    symbol === "ㄹ" ? 66 : "ㄱㄴㅋ".includes(symbol) ? 76 : outlined ? 70 : 72;
  consonant(
    out,
    symbol,
    { x, y, w: 100 - 2 * x, h: (outlined ? 102 : 97) - y },
    Math.min(outlined ? 7.6 : 12, t),
  );
}
function contours(c: Syllable) {
  const base = (part: string) => doubles[part] ?? compound[part] ?? part;
  const parts = base(c.initial) + base(c.vowel) + base(c.final ?? "");
  let components = 0,
    holes = 0;
  for (const part of parts) {
    components += part === "ㅎ" ? 3 : "ㅊㅐㅒㅔㅖ".includes(part) ? 2 : 1;
    if ("ㅎㅁㅂㅇㅍ".includes(part)) holes++;
  }
  return { components, holes };
}
export function composeHangul(
  value: string,
  weight: number | number[],
  outlined = false,
  compoundRise = false,
): Letter[] {
  const next = () =>
    typeof weight === "number" ? weight : weight[letters.length];
  const letters: Letter[] = [];
  const { hangul } = describeLetteringText(value);
  for (const c of hangul) {
    const t = next();
    const strokes: PenStroke[] = [];
    // Compound vowels already use the horizontal and vertical allowances.
    const room = outlined && !compound[c.vowel];
    upper(strokes, c, t, room, compoundRise);
    if (c.final) lower(strokes, c.final, t, room && stacked(c.final));
    letters.push({
      strokes,
      unit: 1,
      punctuation: false,
      split: "ㅅㅆㅈㅉㅊ".includes(c.initial),
      thin: c.vowel === "ㅣ",
      ...contours(c),
    });
  }
  for (let i = hangul.length; i < value.length; i++) {
    const thickness = Math.min(13, next() * 1.01);
    letters.push({
      strokes: [
        { xy: [12, 5, 9, 66], thickness },
        { xy: [8, 91], thickness: thickness * 1.38, dot: true },
      ],
      unit: 0.28,
      punctuation: true,
      components: 2,
      holes: 0,
    });
  }
  return letters;
}

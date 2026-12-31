import { makePage } from "./koharuTypographyMask.fixture";
import { measureScreenedSound } from "../src/main/inpainting/screenedSoundPaper";
import type { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
type Options = Parameters<typeof buildPatternPageMask>[0];
type Pattern = {
  ring?: number;
  angles?: number;
  extra?: boolean;
  plain?: boolean;
  noise?: boolean;
  dense?: boolean;
  copy?: boolean;
  pen?: boolean;
  one?: boolean;
  hatch?: boolean;
  paint?: boolean;
  irregular?: boolean;
  clip?: boolean;
  solid?: boolean;
  ghost?: boolean;
};

// The visible field crosses from a lattice to white paper. A second toy
// motif, when present, is a diamond repeated elsewhere on the same sheet.
const width = 560,
  height = 220;
const bounds = { x: 0, y: 0, w: 200, h: 220 },
  word = { x: 14, y: 14, w: 172, h: 192 };
const centers = [
  [52, 48],
  [149, 48],
  [100, 108],
  [52, 172],
  [147, 169],
];
function base(x: number, y: number) {
  if (y >= 120) return 255;
  const a = ((x + y + 4) % 8) - 4,
    b = ((x - y + 228) % 8) - 4;
  return !(a || b) ? 83 : Math.abs(a) + Math.abs(b) === 2 ? 214 : 255;
}
function background(x: number, y: number, o: Pattern, random: () => number) {
  const dx = x > 245 ? x - 305 : x;
  if (o.pen && Math.abs(x - 52) <= 1 && (!o.one || y < 50)) return 32;
  if (o.noise) return 220 + (random() % 36);
  if (o.plain) return 255;
  if (
    o.dense &&
    (o.copy || x <= 245) &&
    Math.abs(dx - 100) * 0.5 + Math.abs(y - 77) < 24
  ) {
    const a = ((x + y + 2) % 4) - 2,
      b = ((x - y + 226) % 4) - 2;
    return !(a || b) ? 62 : Math.abs(a) + Math.abs(b) === 2 ? 158 : 255;
  }
  return base(dx, y);
}

function letter(x: number, y: number, o: Pattern, v: number) {
  const ring = o.ring ?? 3;
  const d = Math.min(
    ...centers.map(([a, b], k) => {
      const t = (o.angles ?? 0) * (k + 1),
        X = x - a + (o.clip && k === 0 ? 24 : 0),
        Y = y - b;
      return (
        Math.hypot(
          (X * Math.cos(t) + Y * Math.sin(t)) * 0.76,
          -X * Math.sin(t) + Y * Math.cos(t),
        ) - 16
      );
    }),
  );

  if (d <= 0) {
    if (o.solid) return 255;
    if (o.hatch) return x % 3 === 0 ? 50 : 255;
    return (x + y) % 4 === 0 && (x - y) % 4 === 0 ? 72 : 255;
  }
  if (d <= ring + (o.irregular ? Math.sin(x * 0.3) * 2 : 0)) return 16;
  if (d <= ring + 2) return 255;
  if (o.extra && d > ring + 3 && d <= ring + 5) return 25;
  if (o.ghost && d > ring + 8 && d <= ring + 9.4) return 46;
  return v;
}

function fixture(pattern: Pattern = {}) {
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const gray = new Uint8Array(bounds.w * height);
  let seed = 1;
  const random = () => (seed = (16807 * seed) % 2147483647);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const paper = background(x, y, pattern, random);
      const marker = pattern.paint && x >= 112 && x < 120 && y > 40 && y < 190;
      const v = marker ? 0 : letter(x, y, pattern, paper);
      bitmap.fill(v, (y * width + x) * 4, (y * width + x) * 4 + 3);
      if (x < bounds.w) gray[y * bounds.w + x] = v;
    }
  const page = makePage();
  page.width = width;
  page.height = height;
  const block = page.blocks[0];
  block.bbox = { x: 25, y: 65, w: 307, h: 870 };
  block.textRole = "sound";
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [],
  };
  const o: Options = {
    mode: "flux-region",
    conditionOnTypography: true,
    measureQwenBrush: true,
    width,
    height,
    bitmap,
    page,
    typographySegmentation: segmentation,
  };
  const read = (changes: Partial<Options> = {}) =>
    measureScreenedSound({ ...o, ...changes }, block, word, bounds);
  return { o, read, block, gray, segmentation };
}

export { width, bounds, word, base, fixture as screenedSound };

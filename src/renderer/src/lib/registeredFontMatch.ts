import {
  editorialBodyFontIds,
  editorialFontFaces,
  MAX_REGISTERED_INK_DISTANCE,
  type AutomaticFontChoice,
} from "../../../shared/automaticFontChoices";
import { getTextMeasureContext } from "./blockTextMeasurement";
import type { BlockFontOption } from "./fonts";

// Open/closed syllables, horizontal/vertical vowels, straight and round strokes.
const PROBE = "가나한글봄눈말힘빛꿈";
const CELL = 56;
const TILES = 7;
const SIDE = CELL / TILES;
const WIDTH = CELL * 5;
const HEIGHT = CELL * 2;

/** Run once at opt-in. Only shapes drawn by Chromium enter the comparison.
 * Both scripts and all chapter pixels stay out of the font setting. */
export async function measureRegisteredFontMatch(
  font: BlockFontOption,
): Promise<AutomaticFontChoice | undefined> {
  const family = font.cssFamily.split(",")[0];
  const primary = `400 40px ${family}`;
  if (!(await document.fonts.load(primary, PROBE)).length) return undefined;
  // Different fallback faces expose an unsupported Hangul probe. Do not
  // mistake the platform's fallback for the user's actual outlines.
  const [sans, serif] = ["nanum-gothic", "nanum-myeongjo"].map((id) =>
    editorialFontFaces.find((f) => f.id === id && f.weight === 400),
  );
  if (!sans || !serif) return undefined;
  const fallbacks = await Promise.all(
    [sans, serif].map((face) =>
      document.fonts.load(`400 40px ${face.cssFamily}`, PROBE),
    ),
  );
  if (fallbacks.some((faces) => !faces.length)) return undefined;
  const sampleCss = `${primary}, ${sans.cssFamily}`;
  const sample = measureInk(sampleCss);
  // A mapped glyph with no contours looks identical against both fallbacks.
  if (!hasEveryProbeGlyph(sample)) return undefined;
  const alternate = measureInk(`${primary}, ${serif.cssFamily}`);
  if (sample.some((v, i) => v !== alternate[i])) return undefined;
  return nearestEditorialFace(font.id, sample, sampleCss);
}

function hasEveryProbeGlyph(sample: Float32Array) {
  const row = TILES * 5;
  for (let n = 0; n < PROBE.length; n++) {
    const start = Math.floor(n / 5) * TILES * row + (n % 5) * TILES;
    let mass = 0;
    for (let y = 0; y < TILES; y++) {
      const left = start + y * row;
      mass += totalInk(sample.subarray(left, left + TILES));
    }
    if (!mass) return false;
  }
  return true;
}

type MeasuredFace = Pick<
  AutomaticFontChoice,
  "reference" | "weight" | "distance"
>;
type ProbeFace = { css: string; mass: number; face: MeasuredFace };

function totalInk(sample: Float32Array) {
  return sample.reduce((sum, value) => sum + value, 0);
}

async function nearestEditorialFace(
  id: string,
  sample: Float32Array,
  sampleCss: string,
): Promise<AutomaticFontChoice | undefined> {
  const matches: ProbeFace[] = [];
  for (const face of editorialFontFaces) {
    const css = `${face.weight} 40px ${face.cssFamily}`;
    const loaded = await document.fonts.load(css, PROBE).catch(() => []);
    if (!loaded.length) continue;
    const ink = measureInk(css);
    const distance = registeredInkDistance(sample, ink);
    if (distance <= MAX_REGISTERED_INK_DISTANCE) {
      matches.push({
        css,
        mass: totalInk(ink),
        face: { reference: face.id, weight: face.weight, distance },
      });
    }
    if (distance === 0) break;
  }
  const [first, second] = matches.sort(
    (a, b) => a.face.distance - b.face.distance,
  );
  if (!first) return undefined;
  const nearest = { id, ...first.face };
  if (!editorialBodyFontIds.includes(nearest.reference)) return nearest;
  // A decorative face can have the same ink per tile as ordinary print
  // while breaking its strokes into dots or steps.
  const edges = measureInk(sampleCss, true);
  const primary = measureInk(first.css, true);
  const error = first.face.distance + registeredInkDistance(edges, primary);
  if (error / 2 <= MAX_REGISTERED_INK_DISTANCE) return nearest;
  const limited = { ...nearest, emphasisOnly: true } as const;
  if (!second || !editorialBodyFontIds.includes(second.face.reference))
    return limited;
  const secondary = measureInk(second.css, true);
  if (second.face.distance + registeredInkDistance(edges, secondary) >= error)
    return limited;
  // Ink area divided by total edge strength tracks stroke width. Use a
  // second emphasis slot only if the registration falls between both cuts.
  const width = totalInk(sample) / totalInk(edges);
  const left = first.mass / totalInk(primary);
  const right = second.mass / totalInk(secondary);
  return (width - left) * (width - right) <= 0
    ? { ...limited, emphasisAlternative: second.face }
    : limited;
}

function measureInk(font: string, edges = false): Float32Array {
  const context = getTextMeasureContext();
  context.save();
  try {
    context.font = font;
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
    context.clearRect(0, 0, WIDTH, HEIGHT);
    Array.from(PROBE).forEach((char, index) => {
      const box = context.measureText(char);
      const x =
        CELL * ((index % 5) + 0.5) +
        (box.actualBoundingBoxLeft - box.actualBoundingBoxRight) / 2;
      const y =
        CELL * (Math.floor(index / 5) + 0.5) +
        (box.actualBoundingBoxAscent - box.actualBoundingBoxDescent) / 2;
      context.fillText(char, x, y);
    });
    const pixels = context.getImageData(0, 0, WIDTH, HEIGHT).data;
    if (edges) return measureStrokeEdges(pixels);
    const result = new Float32Array(PROBE.length * TILES * TILES);
    for (let y = 0; y < HEIGHT; y++) {
      const row = Math.floor(y / SIDE) * (WIDTH / SIDE);
      for (let x = 0; x < WIDTH; x++) {
        result[row + Math.floor(x / SIDE)] += pixels[(y * WIDTH + x) * 4 + 3];
      }
    }
    return result;
  } finally {
    context.clearRect(0, 0, WIDTH, HEIGHT);
    context.restore();
  }
}

function measureStrokeEdges(pixels: Uint8ClampedArray): Float32Array {
  const count = PROBE.length * TILES * TILES;
  const result = new Float32Array(count * 2);
  for (let y = 0; y < HEIGHT; y++) {
    const row = Math.floor(y / SIDE) * (WIDTH / SIDE);
    for (let x = 0; x < WIDTH; x++) {
      const tile = row + Math.floor(x / SIDE);
      const i = (y * WIDTH + x) * 4 + 3;
      const alpha = pixels[i];
      result[tile] += Math.abs(alpha - (x ? pixels[i - 4] : 0));
      result[tile + count] += Math.abs(alpha - (y ? pixels[i - WIDTH * 4] : 0));
    }
  }
  return result;
}

/** Soft Dice distance retains stroke mass as well as spatial structure. */
export function registeredInkDistance(
  a: Float32Array,
  b: Float32Array,
): number {
  let residual = 0;
  let energy = 0;
  for (let i = 0; i < a.length; i++) {
    residual += (a[i] - b[i]) ** 2;
    energy += a[i] ** 2 + b[i] ** 2;
  }
  return energy ? residual / energy : 1;
}

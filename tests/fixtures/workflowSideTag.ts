export const panelIndex = (x: number, y: number) => (196 + y) * 1000 + 274 + x;
export const rimX = (y: number) => 11 + 0.43 * y - 0.0027 * y * y;

export type Shape =
  | "bowed"
  | "blocked"
  | "normal"
  | "tilted"
  | "offset"
  | "heavy"
  | "missing"
  | "faded";

function isPrinted(x: number, y: number, shape: Shape) {
  const top = shape === "heavy" ? 11 : 9;
  const second = shape === "bowed" ? 41 : 34;
  return (
    (x >= 6 && x <= 30 && y >= top && y <= top + 2) ||
    (x >= 8 && x <= 32 && y >= second && y <= second + 4) ||
    (x >= 23 &&
      x <= 27 &&
      y > second + 4 &&
      y <= 53 &&
      !(shape === "blocked" && y <= 47))
  );
}

function curve(y: number, shape: Shape) {
  if (y <= 6) return shape === "tilted" ? 15.7 : rimX(y);
  if (shape === "bowed" && y >= 15 && y <= 38)
    return 17 + 0.009 * (y - 26) ** 2;
  if (y >= 15 && y <= 31) return rimX(y);
  if (shape === "offset") return y >= 78 ? 55 : undefined;
  if (shape === "missing") return;
  if (y >= 57) return rimX(y);
}

function tone(x: number, y: number, shape: Shape) {
  if (y < (shape === "heavy" ? 9 : 4)) return 0;
  if (shape === "blocked" && y === 43 && Math.abs(x - rimX(y)) < 1) return 189;
  const center = curve(y, shape);
  if (center === undefined) return 255;
  const coverage = Math.min(1, Math.max(0, 1.32 - Math.abs(x - center)));
  return Math.round(255 - 225 * coverage);
}

// A small upright reaction straddles a balloon twice beside a panel rule.
// The detector also claims part of the pen between the two printed strokes.
export function paintSideTag(
  c: { source: Buffer; bitmap: Buffer },
  logits: Float32Array,
  shape: Shape = "normal",
) {
  const shade = (x: number, y: number, g: number) => {
    const i = panelIndex(x, y) * 4;
    c.source.fill(g, i, i + 3);
    c.bitmap.fill(g, i, i + 3);
  };
  logits.fill(-10);
  const supportedTo = shape === "bowed" ? 26 : 23;
  for (let y = 0; y < 100; y++)
    for (let x = 0; x < 60; x++) {
      const mark = isPrinted(x, y, shape);
      const v = mark ? 0 : tone(x, y, shape);
      shade(x, y, shape === "faded" ? Math.min(v, 245) : v);
      if (mark || (v < 177 && y >= 15 && y <= supportedTo))
        logits[panelIndex(x, y)] = 10;
    }
  return shade;
}

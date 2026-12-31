import { restoreCaptionOpacity } from "../src/main/inpainting/ideogramCaptionOpacity";
type Screen =
  | "shift"
  | "unchanged"
  | "flat"
  | "frame"
  | "faint"
  | "uniform"
  | "partial"
  | "colour"
  | "corrected"
  | "darker"
  | "sparse";
export function shiftedScreen(kind: Screen) {
  const width = 264,
    height = 240,
    inkBounds = { x: 24, y: 24, w: 216, h: 192 };
  const stencil = new Uint8Array(width * height);
  const original = Buffer.alloc(stencil.length * 4, 255),
    decoded = Buffer.from(original);
  function shade(x: number, y: number) {
    const light = kind !== "uniform" && y < 120;
    const high = kind === "darker" ? 6 : 76;
    if (kind === "flat") return 86;
    if (light) return (x + y) % 4 === 0 ? high : 255;
    return (x + y) % 2 === 0 ? high : 218;
  }
  const density = (x: number) => (kind === "partial" && x > 132 ? 0.86 : 0.38);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x,
        k = i * 4,
        d = shade(x, y),
        gain = density(x);
      const source = Math.round(255 - gain * (255 - shade(x + 1, y)));
      const visible = kind === "unchanged" ? source : d;
      const marked =
        x >= 24 &&
        x < 240 &&
        y >= 24 &&
        y < 216 &&
        (kind === "frame" || x % 12 < 6);
      stencil[i] = Number(marked && (kind !== "sparse" || y < 72));
      const dark = stencil[i] && kind !== "faint" && x % 3 === 0;
      decoded.fill(visible, k, k + 3);
      original.fill(dark ? 8 : source, k, k + 3);
    }
  if (kind === "colour") original[4 * width * 17 + 4 * 17] = 16;
  const pixels = Buffer.from(decoded);
  if (kind === "corrected")
    for (let i = 0; i < pixels.length; i += 4) pixels.fill(212, i, i + 3);
  const previous = Buffer.from(pixels);
  const run = () =>
    restoreCaptionOpacity(
      { width, height, original, stencil, inkBounds },
      decoded,
      pixels,
    );
  return { stencil, original, decoded, pixels, previous, run };
}

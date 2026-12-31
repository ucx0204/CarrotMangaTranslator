import type {
  ComicPageDetection,
  ComicPageDetectionResult,
} from "../../src/main/bubbleLayout/contracts";
export const size = 512;
const center = 120;
export function text(x = 120): ComicPageDetection {
  const logits = new Float32Array(128 * 128);
  for (let i = 25; i < 35; i++)
    logits.fill(1, i * 128 + x / 4 - 5, i * 128 + x / 4 + 5);
  return {
    label: "text",
    labelId: 0,
    score: 0.33,
    box: [x - 20, 100, x + 20, 140],
    mask: { logits, width: 128, height: 128 },
  };
}
export function page(first = text()): ComicPageDetectionResult {
  return {
    imageWidth: size,
    imageHeight: size,
    detections: [first, text(260)],
  };
}
export function ink(test: (x: number, y: number) => boolean, turn = 0) {
  const pixels = Buffer.alloc(size * size * 4, 255);
  for (let y = -20; y < 20; y++)
    for (let x = -20; x < 20; x++) {
      const u = x + 0.5,
        v = y + 0.5;
      if (
        test(
          u * Math.cos(turn) + v * Math.sin(turn),
          v * Math.cos(turn) - u * Math.sin(turn),
        )
      ) {
        const i = 4 * ((center + y) * size + center + x);
        pixels.fill(0, i, i + 3);
      }
    }
  return pixels;
}
export function curve(x: number, y: number) {
  const a = Math.abs(x),
    b = Math.abs(y);
  return a <= 17 && b <= 17 && Math.abs(Math.hypot(17 - a, 17 - b) - 14) < 1.7;
}

export function fanFixture(
  slopes = [-0.56, 0, 0.56],
  wide = false,
  weight = 2.6,
) {
  const region = text();
  region.box = wide ? [100, 108, 140, 132] : [108, 100, 132, 140];
  const draw = ink((x, y) => {
    const [u, v] = wide ? [y, x] : [x, y];
    return slopes.some(
      (s, i) => Math.abs(u) < 5 && Math.abs(v - (i - 1) * 12 - s * u) < weight,
    );
  });
  return { original: page(region), draw };
}

export function pairedShapes(
  petals = 5,
  diagonal = true,
  rotate = 0,
  second = petals,
) {
  const size = 1024,
    w = 76,
    bitmap = Buffer.alloc(4 * size * size, 255);
  const d = text();
  d.box = [80, 80, 80 + w, 80 + w];
  const source = { ...page(d), imageWidth: size, imageHeight: size };
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) {
      for (const [cx, cy, count] of [
        [19, diagonal ? 55 : 38, petals],
        [56, diagonal ? 20 : 38, second],
      ]) {
        const u = x + 0.5 - cx,
          v = y + 0.5 - cy;
        const theta = Math.atan2(v, u);
        if (
          Math.abs(
            Math.hypot(u, v) - (11.6 + 4.2 * Math.cos(count * theta + rotate)),
          ) > 1.32
        )
          continue;
        const at = 4 * ((y + 80) * size + x + 80);
        bitmap.fill(12, at, at + 3);
      }
    }
  return { bitmap, source };
}

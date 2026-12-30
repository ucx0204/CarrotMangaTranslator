import { assert, expect, it } from "vitest";
import { sampleContour } from "../src/main/inpainting/dialogueContourTrace";
import { traceBalloonPen } from "../src/main/inpainting/balloonPenProfile";

function strip(
  options: { pale?: boolean; left?: number; straight?: boolean } = {},
) {
  const width = 126,
    height = 90,
    gray = new Uint8Array(width * height).fill(255),
    data = new Uint8Array(gray.length);
  const dy = options.straight ? 0 : -0.32,
    dx = Math.sqrt(1 - dy * dy);
  const p = {
    x: options.left ?? 25,
    y: 54,
    dx,
    dy,
    width: 3.6,
    noise: 0.01,
    shade: 0,
    length: 15,
  };
  const q = { ...p, x: 100, dx: -dx };
  const at = (x: number, y: number) => y * width + x;
  const span = options.pale ? 2.7 : 1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (x > p.x && x < q.x) continue;
      const t = x <= p.x ? p : q;
      const d = Math.abs((x - t.x) * dy - (y - t.y) * t.dx);
      const a = Math.max(0, Math.min(1, 0.5 + (t.width * 0.5 - d) / span));
      gray[at(x, y)] = Math.round(255 * (1 - a));
    }
  const gap = sampleContour(p, q, q.x - p.x, (q.x - p.x) / 3);
  const field = { gray, data, size: { width, height }, bounds: { w: width } };
  return { p, q, at, gap, field };
}
it("measures both edges of a horizontal pen without turning a faint contour into solid black", () => {
  const scene = strip({ pale: true }),
    sharp = strip();
  const soft = traceBalloonPen(scene.field, scene.gap),
    hard = traceBalloonPen(sharp.field, sharp.gap);
  assert.isDefined(soft);
  assert.isDefined(hard);
  const trace = (sample: (i: number) => number) => {
    const row = Array.from({ length: 16 }, (_, j) =>
      sample(scene.at(59, j + 40)),
    );
    return {
      ink: row.reduce((sum, v) => sum + (255 - v) / 255, 0),
      middle: row.filter((v) => v > 12 && v < 243).length,
    };
  };
  const clear = trace(hard),
    blur = trace(soft);
  expect(blur.ink).toBeCloseTo(3.6, 0);
  expect(blur.middle).toBeGreaterThan(clear.middle);
  expect(Math.abs(blur.ink - clear.ink)).toBeLessThan(0.24);
});
it("stops at a crop boundary, covered samples or a conflicting line width", () => {
  const cropped = strip({ left: 1 });
  expect(traceBalloonPen(cropped.field, cropped.gap)).toBeUndefined();
  const covered = strip();
  covered.field.data.fill(1);
  expect(traceBalloonPen(covered.field, covered.gap)).toBeUndefined();
  const narrow = strip();
  narrow.p.width = 6;
  expect(traceBalloonPen(narrow.field, narrow.gap)).toBeUndefined();
  const parallel = strip({ straight: true });
  expect(traceBalloonPen(parallel.field, parallel.gap)).toBeUndefined();
});

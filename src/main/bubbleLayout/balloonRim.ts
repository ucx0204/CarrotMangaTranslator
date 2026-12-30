import type { ComicDetectionBox, ComicPageDetection } from "./contracts";

type Size = { width: number; height: number };

function besideText(box: ComicDetectionBox, text: ComicDetectionBox) {
  const [x, y, r, b] = box,
    [l, t, right, bottom] = text;
  const w = r - x,
    h = b - y,
    bw = right - l,
    bh = bottom - t;
  return (
    bh > 1.25 * bw &&
    w >= 0.17 * bw &&
    w <= 1.28 * bw &&
    h <= 0.84 * bh &&
    x > right &&
    x - right <= 0.6 * w &&
    y <= t + 0.18 * h &&
    y >= t - 0.66 * h
  );
}
function sharesBalloon(
  box: ComicDetectionBox,
  text: ComicDetectionBox,
  bubble: ComicDetectionBox,
) {
  const [x, y, r, b] = box,
    [l, t, right, bottom] = bubble;
  const centerX = (text[0] + text[2]) / 2,
    centerY = (text[1] + text[3]) / 2;
  return (
    centerX >= l &&
    centerX < right &&
    centerY >= t &&
    centerY < bottom &&
    x < right &&
    r >= right - 0.9 * (r - x) &&
    r < right + 0.76 * (r - x) &&
    b > t &&
    b < bottom &&
    y < bottom
  );
}

function compactRim(box: ComicDetectionBox, { width, height }: Size) {
  const [x, y, r, b] = box,
    w = r - x,
    h = b - y;
  return !(
    !box.every(Number.isFinite) ||
    w < 12 ||
    h < 1.33 * w ||
    h > 3.2 * w ||
    h >= height * 0.155 ||
    w >= width * 0.102 ||
    w * h > 32768 ||
    x < 4 ||
    y < 4 ||
    r > width - 4 ||
    b > height - 4
  );
}

/** Recheck the same geometry against the actual erasure pass. Do not lower
 * detector thresholds or take pixels from an existing text/effect box. */
export function matchBalloonRim(
  detections: readonly ComicPageDetection[],
  box: ComicDetectionBox,
  size: Size,
) {
  if (!compactRim(box, size)) return;
  const bodies = detections.filter(
    (d) => d.label === "text" && d.score >= 0.58 && besideText(box, d.box),
  );
  if (bodies.length !== 1) return;
  const body = bodies[0];
  if (
    detections.some(
      (d) => d.labelId < 2 && d !== body && overlapsRim(box, d.box),
    )
  )
    return;
  const holders = detections.filter(
    (d) =>
      d.label === "bubble" &&
      d.score >= 0.65 &&
      d.mask &&
      sharesBalloon(box, body.box, d.box),
  );
  if (holders.length === 1) return body.box;
}

function overlapsRim(
  [x, y, r, b]: ComicDetectionBox,
  [left, top, right, bottom]: ComicDetectionBox,
) {
  return x < right + 3 && y < bottom + 3 && left < r + 3 && top < b + 3;
}
/** The leading stroke of う and other small marks can extend above the
 * detector box. Offer both crops enough room without growing into the body. */
export function rimWindow([x, y, right, bottom]: ComicDetectionBox) {
  const left = Math.floor(x),
    w = Math.ceil(right) - left;
  const top = Math.floor(y) - Math.ceil(0.23 * w);
  return { x: left, y: top, w, h: Math.ceil(bottom) - top };
}

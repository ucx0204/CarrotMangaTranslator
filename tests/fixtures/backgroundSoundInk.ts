// The reference layers are built analytically, independently from the detector.
// All masks refer to the offset frame. Raw pixels refer to the whole page.
type Options = {
  scale?: 1 | 2;
  mirror?: boolean;
  count?: number;
  flat?: boolean;
  white?: boolean;
  noBars?: boolean;
  noDiagonal?: boolean;
  dialogue?: boolean | "side";
  thinBalloon?: boolean;
};
const points = [
  [103, 41],
  [203, 83],
  [88, 139],
  [194, 194],
  [78, 242],
  [172, 299],
];
function pigment(x: number, y: number, opts: Options) {
  let result = 255;
  for (const [cx, cy] of points.slice(0, opts.count ?? points.length)) {
    const dx = x - cx,
      dy = y - cy;
    const lane = (d: number, t: number, a: number, b: number) => {
      if (t >= a && t <= b && Math.abs(d) <= 6)
        result = Math.min(
          result,
          Math.abs(d - 1.65) < 0.83 && !opts.flat ? 80 : 15,
        );
    };
    if (!opts.noBars) lane(dy + dx * 0.075, dx, -52, 39);
    lane(dx + dy * 0.24, dy, -28, 54);
    if (!opts.noDiagonal) lane((dy + dx * 0.67 - 10) * 0.83, dx, -49, 3);
  }
  return result;
}
function foreground(x: number, y: number, opts: Options) {
  if (x < 2 || x > 261 || y < 2 || y > 351) return 19;
  const balloon = Math.hypot((x - 138) / 51, (y - 125) / 48);
  const head = Math.hypot((x - 173) / 62, (y - 298) / 43);
  if (balloon >= (opts.thinBalloon ? 1.022 : 1.04) && head >= 1.03) return;
  if (balloon >= 1 && head >= 1) return 19;
  if (opts.dialogue === "side")
    return x >= 165 && x <= 167 && y >= 108 && y <= 132 ? 20 : 255;
  if (
    opts.dialogue &&
    Math.abs(x - 138) < 26 &&
    Math.abs(y - 125) < 24 &&
    x % 14 < 4
  )
    return 20;
  return 255;
}

export function backgroundSoundScene(opts: Options = {}) {
  const scale = opts.scale ?? 1;
  const frame = { x: 19, y: 13, w: 264 * scale, h: 354 * scale };
  const width = frame.w + 42,
    height = frame.h + 36;
  const raw = { width, height, data: Buffer.alloc(width * height * 4, 255) };
  const expected = new Uint8Array(frame.w * frame.h),
    art = new Uint8Array(expected.length),
    paper = new Uint8Array(expected.length);
  for (let j = 0; j < frame.h; j++)
    for (let i = 0; i < frame.w; i++) {
      const x = (opts.mirror ? frame.w - i - 1 : i) / scale,
        y = j / scale;
      const v = pigment(x, y, opts),
        sky = opts.white
          ? 255
          : 213 + Math.floor(14 * Math.cos((x + 3 * y) * 0.04));
      const front = foreground(x, y, opts);
      const k = j * frame.w + i;
      const tone = front ?? Math.min(sky, v);
      art[k] = Number(front !== undefined);
      expected[k] = Number(!art[k] && v <= 119);
      paper[k] = front ?? sky;
      const p = ((j + frame.y) * width + frame.x + i) * 4;
      raw.data[p] = raw.data[p + 1] = raw.data[p + 2] = tone;
    }
  return { frame, raw, expected, art, paper };
}

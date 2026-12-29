type Options = {
  count?: number;
  mirror?: boolean;
  lines?: boolean;
  blocked?: boolean;
};
const centers = [84, 182, 277, 374, 470, 574];
// Dark lettering is laid over narrow speed lines and then occluded
// by a white speech balloon; retain each layer as independent evidence.
function glyph(x: number, y: number, cx: number, index: number) {
  const dx = x - cx,
    dy = y - (65 + index * 5);
  if (Math.abs(dy + dx * 0.19) < 4.5 && dx > -47 && dx < 41) return true;
  if (Math.abs(dx - dy * 0.11) < 4.5 && dy > -48 && dy < 74) return true;
  return Math.abs(dx + dy * 0.66 - 8) < 5.3 && dy > 7 && dy < 73;
}
function foreground(x: number, y: number, blocked: boolean) {
  if (Math.abs(y - 5 - x * 0.026) < 1.6) return 16;
  if (!blocked) return;
  const d = Math.hypot((x - 390) / 65, (y - 193) / 84);
  if (d >= 1.06) return;
  if (d >= 1) return 16;
  if (x > 382 && x < 397 && y > 144 && y < 189 && y % 13 < 7) return 16;
  return 255;
}
export function backgroundLineScene(opts: Options = {}) {
  const frame = { x: 12, y: 9, w: 640, h: 238 };
  const width = frame.w + 27,
    height = frame.h + 18;
  const raw = { width, height, data: Buffer.alloc(width * height * 4, 255) };
  const art = new Uint8Array(frame.w * frame.h);
  const expected = new Uint8Array(art.length),
    paper = new Uint8Array(art.length);
  const row = centers.slice(0, opts.count ?? centers.length);
  for (let y = 0; y < frame.h; y++)
    for (let j = 0; j < frame.w; j++) {
      const k = y * frame.w + j;
      const x = opts.mirror ? frame.w - j - 1 : j;
      const front = foreground(x, y, opts.blocked !== false);
      const line =
        opts.lines !== false &&
        x % 17 < 1 &&
        y > 5 + x * 0.026 &&
        y < 179 + (x % 13) * 4;
      art[k] = Number(front !== undefined);
      expected[k] = Number(
        !art[k] && row.some((cx, index) => glyph(x, y, cx, index)),
      );
      paper[k] = front ?? (line ? 78 : 255);
      const v = expected[k] ? 14 : paper[k];
      const p = ((y + frame.y) * raw.width + frame.x + j) * 4;
      raw.data[p] = raw.data[p + 1] = raw.data[p + 2] = v;
    }
  return { frame, raw, art, expected, paper };
}

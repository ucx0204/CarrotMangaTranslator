import { screenLuma } from "./ideogramScreen";
import type { PixelRect as Rect } from "./maskGeometry";
type Field = {
  source: Buffer;
  result: Buffer;
  mask: Uint8Array;
  width: number;
  height: number;
  box: Rect;
};
type Diamond = { x: number; y: number; r: number };
function cyan(s: Buffer, i: number) {
  return s[i] >= s[i + 1] && s[i + 1] > s[i + 2] && s[i] - s[i + 2] >= 18;
}
function reference(f: Field, y: number, end: number) {
  const { width, source: s, box: b } = f,
    levels: number[] = [];
  let dark = 0,
    ink = 0;
  const split = Math.floor((end + b.x) / 2);
  for (let x = b.x; x < split; x++) {
    const p = 4 * (y * width + x),
      v = screenLuma(s, p);
    if (
      Math.max(s[p], s[p + 1], s[p + 2]) - Math.min(s[p], s[p + 1], s[p + 2]) >
      14
    )
      return;
    if (v < 148) dark++;
    levels.push(v);
  }
  for (let x = split; x < end; x++) if (cyan(s, 4 * (y * width + x))) ink++;
  if (dark < 0.93 * levels.length || ink < 0.35 * (end - split)) return;
  return levels.sort((a, b) => a - b)[levels.length >> 1];
}
function blank(f: Field, y: number, end: number) {
  const { width, source: s, box: b } = f;
  let count = 0;
  for (let x = b.x; x < end; x++)
    if (screenLuma(s, 4 * (y * width + x)) > 205) count++;
  return count > 0.8 * (end - b.x);
}
// Require a three-row black rule on pale paper, with cyan overprint running
// down into all three rows from the same shadow above it.
function proof(f: Field, y: number, end: number) {
  const { box: b } = f,
    split = Math.floor((end + b.x) / 2);
  if (
    y + 3 > b.y + b.h ||
    y + 3 >= f.height ||
    !blank(f, y - 1, split) ||
    !blank(f, y + 3, split)
  )
    return;
  const profile: number[] = [];
  for (let row = y; row < y + 3; row++) {
    const v = reference(f, row, end);
    if (v === undefined) return;
    profile.push(v);
  }
  if (profile[1] > 44 || profile[0] < 60 || profile[2] < 60) return;

  if (joinedShadow(f, y, split, end)) return profile;
}
function joinedShadow(f: Field, y: number, split: number, end: number) {
  const { width, source: s } = f;
  let joined = 0;
  for (let x = split; x < end; x++) {
    const p = (y * width + x) * 4;
    if (cyan(s, p) && cyan(s, p - 4 * width) && cyan(s, p - 8 * width))
      joined++;
  }
  return joined > 0.55 * (end - split);
}
export function originalRule(f: Field, c: Diamond) {
  const { box: b, width, source } = f,
    end = c.x - c.r - 4;
  if (end - b.x < 0.34 * b.w) return;
  const right = Math.floor((end + b.x) / 2);
  for (let y = c.y - Math.floor(0.25 * c.r); y < b.y + b.h; y++) {
    let line = 0;
    for (let x = b.x; x < right; x++) {
      const p = (y * width + x) * 4;
      if (
        screenLuma(source, p) < 148 &&
        screenLuma(source, p - 4 * width) > 205
      )
        line++;
    }
    if (line > 0.93 * (right - b.x))
      return { y, end, profile: proof(f, y, end) };
  }
}
export function restoreRule(
  f: Field,
  line: NonNullable<ReturnType<typeof originalRule>>,
) {
  const { box: b, source: s, result: r } = f;
  for (let y = line.y; y < b.y + b.h; y++)
    for (let x = b.x; x < b.x + b.w; x++) {
      const k = y * f.width + x,
        p = k * 4;
      if (!f.mask[k]) continue;
      const level = line.profile?.[y - line.y];
      if (level !== undefined && x < line.end && cyan(s, p)) {
        const v = Math.min(screenLuma(s, p), level + 8);
        r[p] = r[p + 1] = r[p + 2] = v;
      } else r.writeUInt32LE(s.readUInt32LE(p), p);
    }
}

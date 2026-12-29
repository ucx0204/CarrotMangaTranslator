import type { PixelRect } from "./maskGeometry";

type Crop = { bounds: PixelRect; gray: Uint8Array; edit: Uint8Array };
type Rail = { x: number; shade: number }[];

// A white keyline can thin one side of a straight panel rule. Require the
// same pen, including its anti-aliased shoulders, on both sides of the text.
function profile({ bounds: { w, h }, gray }: Crop, x: number) {
  const values = [];
  for (let y = 3; y < 10; y++)
    values.push(gray[y * w + x], gray[(h - y - 1) * w + x]);
  values.sort((a, b) => a - b);
  if (values[13] < 205 && values[13] - values[0] < 42) return values[7];
}

function rails(c: Crop) {
  const runs: Rail[] = [];
  let run: Rail = [];
  for (let x = 3; x < c.bounds.w - 3; x++) {
    const shade = profile(c, x);
    if (shade === undefined) run = [];
    else {
      if (!run.length) runs.push(run);
      run.push({ x, shade });
    }
  }
  return runs.filter(
    (r) =>
      r.length >= 3 &&
      r.length <= 7 &&
      r.filter((v) => v.shade < 30).length >= 2,
  );
}

function touchesInk(c: Crop, run: Rail, y: number) {
  const offset = y * c.bounds.w;
  for (let x = run[0].x - 2; x <= run[run.length - 1].x + 2; x++)
    if (c.edit[offset + x] && c.gray[offset + x] < 150) return true;
  return false;
}

function clippedRows(c: Crop, run: Rail) {
  const { w, h } = c.bounds;
  let first = -1,
    last = -1,
    overlap = 0,
    ink = false;
  for (let y = 3; y < h - 3; y++) {
    const i = y * w;
    if (run.some((p) => c.gray[i + p.x] < p.shade - 55)) return;
    if (!run.some((p) => c.gray[i + p.x] > p.shade + 68)) continue;
    if (last >= 0 && last + 1 !== y) return;
    if (first < 0) first = y;
    last = y;
    overlap += Number(run.some((p) => c.edit[i + p.x]));
    if (touchesInk(c, run, y)) ink = true;
  }
  const n = last - first + 1;
  if (n >= 2 && n <= Math.min(16, h * 0.22) && ink && overlap >= 0.55 * n)
    return { first, last };
}

function continuous(c: Crop, p: Rail[number]) {
  if (p.shade >= 30) return false;
  const { w, h } = c.bounds;
  for (let y = 3; y < h - 3; y++) if (c.gray[y * w + p.x] > 65) return false;
  return true;
}

/** Never extrapolate from a corner or through an empty gap. One dark
 * original column must continue through the entire narrowed section. */
export function interruptedSideRule(c: Crop) {
  if (c.bounds.h < 38) return;
  const matches = rails(c);
  if (matches.length !== 1) return;
  const run = matches[0];
  if (!run.some((p) => continuous(c, p))) return;
  const gap = clippedRows(c, run);
  if (!gap) return;
  return { run, ...gap };
}

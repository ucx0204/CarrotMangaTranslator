export type PenField = {
  gray: Uint8Array;
  rim?: boolean;
  owned: (i: number) => boolean;
  detected: (i: number) => boolean;
  core: (i: number) => boolean;
  cols: number;
  rows: number;
  across: number;
  pageStep: number;
  index: (x: number, y: number) => number;
  page: (i: number) => number;
};

export type PenTip = {
  x: number;
  center: number;
  sign: number;
  length: number;
  slope: number;
  mass: number;
};
function nextToStroke(f: PenField, i: number, y: number, sign: number) {
  for (let k = 1; k <= 9; k++) {
    const v = y + k * sign;
    if (v < 0 || v >= f.rows) return false;
    const j = i + k * sign * f.across;
    if (f.gray[j] >= 130) continue;
    return k >= 4 && f.detected(j) && f.core(j) && f.owned(j);
  }
  return false;
}
type Collect = (field: PenField, i: number, extra: number[]) => void;
// A pen grazing a keyline has no black interruption. Require a solid
// detected brush on the same side of the entire pale interval.
function along(
  f: PenField,
  a: PenTip,
  b: PenTip,
  sign: number,
  include: Collect,
) {
  const centers: number[] = [],
    extra: number[] = [];
  const n = b.x - a.x;
  for (let t = 1; t < n; t++) {
    const y = Math.round(a.center + ((b.center - a.center) * t) / n),
      i = f.index(a.x + t, y);
    if (!nextToStroke(f, i, y, sign) || f.detected(i)) return;
    if (!f.owned(i)) {
      if (Math.min(t, n - t) > 3 || f.gray[i] < 150) return;
      include(f, i, extra);
    } else if (f.gray[i] < 200 || !f.core(i)) return;
    centers.push(f.page(i));
  }
  if (extra.length < 4 || extra.length > 18) return;
  return { centers, extra, mass: (a.mass + b.mass) / 2, step: f.pageStep };
}
export function penRim(f: PenField, a: PenTip, b: PenTip, include: Collect) {
  if (
    b.x - a.x > 32 ||
    Math.min(a.length, b.length) < 8 ||
    Math.max(a.mass, b.mass) >= 1.5 * Math.min(a.mass, b.mass)
  )
    return;
  return along(f, a, b, 1, include) ?? along(f, a, b, -1, include);
}

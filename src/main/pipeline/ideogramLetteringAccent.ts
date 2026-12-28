import type { InkFrame, InkSample, InkCluster } from "./ideogramLetteringEdges";
import type { RGB } from "./ideogramLetteringPixels";

// A small patch of brighter ink can be a highlighted word. It must be
// bracketed along the line, centered, and not mixed with the main strokes.
function insideLine(rays: InkSample[], first: InkCluster, f: InkFrame) {
  const vertical = f.h > f.w;
  const long = vertical ? "y" : "x",
    across = vertical ? "x" : "y";
  const short = Math.min(f.w, f.h);
  let start = Infinity,
    end = 0;
  for (const s of rays) {
    if (Math.abs(s[across] - f[across] - short * 0.5) > short * 0.38)
      return false;
    start = Math.min(start, s[long]);
    end = Math.max(end, s[long]);
  }
  if (end - start < first.width * 3) return false;
  let before = 0,
    after = 0,
    inside = 0;
  for (const s of first.samples) {
    if (s[long] < start) before++;
    else if (s[long] > end) after++;
    else inside++;
  }
  return before >= 12 && after >= 12 && inside < rays.length * 0.23;
}

function clearAccent(g: InkCluster, first: InkCluster, supported: boolean) {
  if (g.total >= first.total * 0.045) return true;
  return (
    supported &&
    g.purity >= 0.7 &&
    g.rim >= 0.9 &&
    g.samples.length >= first.samples.length * 0.05
  );
}

// A smaller highlight may have only thin printed strokes. In an approved
// vertical column require paired edges on both axes, spanning the glyph.
// A rule or a single colored stroke cannot supply both directions.
function crossedStrokes(g: InkCluster, width: number) {
  if (g.rim < 0.92 || g.purity < 0.4 || g.spread >= 0.23) return false;
  let n = 0,
    lo = Infinity,
    hi = 0;
  for (const ray of g.samples) {
    if (ray.step === 1) n++;
    lo = Math.min(ray.x, lo);
    hi = Math.max(ray.x, hi);
  }
  return Math.min(n, g.samples.length - n) >= 4 && hi - lo >= 3 * width;
}
export function confirmedAccent(
  g: InkCluster,
  first: InkCluster,
  f: InkFrame,
  supported: boolean,
  reviewed: boolean,
) {
  if (
    !insideLine(g.samples, first, f) ||
    g.width < first.width * 0.62 ||
    g.width > first.width * 1.62
  )
    return false;
  if (
    g.samples.length >= 28 &&
    g.purity >= 0.58 &&
    g.rim >= 0.78 &&
    clearAccent(g, first, supported)
  )
    return true;
  return reviewed && crossedStrokes(g, first.width);
}

type AccentProfile = {
  main: Uint16Array;
  mark: Uint16Array;
  regular: RGB;
  accent: RGB;
};
export type InkBand = { start: number; end: number; boundary: number };
export function accentRows(p: AccentProfile, bands: InkBand[], height: number) {
  if (bands.some((b, i) => i > 0 && b.start - bands[i - 1].end < 3)) return;
  const rows = [];
  const ratio = p.main.length / height;
  let transitions = 0,
    marked = false;
  for (const band of bands) {
    const y0 = Math.round(band.start * ratio),
      y1 = Math.round(band.end * ratio);
    let normal = 0,
      tinted = 0;
    for (let y = y0; y < y1; y++) {
      normal += p.main[y];
      tinted += p.mark[y];
    }
    if (
      Math.max(normal, tinted) < Math.max(12, y1 - y0) ||
      Math.min(normal, tinted) * 3 > Math.max(normal, tinted)
    )
      return;
    const next = tinted > normal;
    if (!rows.length && next) return;
    if (marked !== next) transitions++;
    marked = next;
    const rgb = marked ? p.accent : p.regular;
    rows.push({ bottom: band.boundary, cells: [{ right: 1, rgb }] });
  }
  if (transitions === 2 && !marked) return rows;
}

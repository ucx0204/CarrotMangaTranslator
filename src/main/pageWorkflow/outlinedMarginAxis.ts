import { tryCaptionOutlines } from "../runtimeSupport/nativeSourcePaper";
import type { BBox } from "../../shared/textTypes";
import { median } from "../pipeline/automaticFontMatchingV2PageConsistencyMorphology";
import { visitLetteringCounters } from "../pipeline/ideogramLetteringStroke";

type Scan = {
  pixels: Buffer;
  dark: Uint8Array;
  cores: Uint8Array;
  w: number;
  h: number;
  face: number;
};

// A pale stroke counts only if it is completely cut off from the outside
// paper by neutral dark ink. Neither a panel line nor a white page qualifies.
function scanInk(
  pixels: Buffer,
  w: number,
  h: number,
  face: number,
): Scan | undefined {
  if (pixels.length !== 4 * w * h) return;
  const dark = new Uint8Array(w * h),
    cores = new Uint8Array(w * h);
  let ink = 0;
  for (let i = 0; i < dark.length; i++) {
    const at = 4 * i,
      a = pixels[at],
      b = pixels[at + 1],
      c = pixels[at + 2];
    if (pixels[at + 3] !== 255) return;
    const hi = Math.max(a, b, c),
      lo = Math.min(a, b, c);
    if (hi < 105 && hi - lo <= 28) {
      dark[i] = 1;
      ink++;
    } else if (lo > 214 && hi - lo <= 18) cores[i] = 1;
  }
  if (ink < 0.15 * h * face || ink > h * face) return;
  return { pixels, dark, cores, w, h, face };
}

function repeatedCores({ dark, cores, w, face }: Scan) {
  let pieces = 0,
    largest = 0,
    total = 0;
  visitLetteringCounters(dark.slice(), w, (queue, count) => {
    let light = 0;
    for (let i = 0; i < count; i++) {
      const pos = queue[i];
      if (cores[pos]) {
        cores[pos] = 2;
        light++;
      }
    }
    if (light >= 0.015 * face * face) {
      pieces++;
      total += light;
      largest = Math.max(largest, light);
    }
  });
  return pieces >= 4 && largest <= 0.35 * total;
}

// Permit an antialiased edge. A second glyph or a rule further away
// must not contribute to the measured thickness of this edge.
function rim(scan: Scan, row: number, start: number, step: number) {
  let n = 0;
  for (let x = start + step; x >= 0 && x < scan.w; x += step) {
    if (Math.abs(x - start) > Math.min(2 + n, scan.face * 0.25 + 2)) break;
    if (scan.dark[row + x]) n++;
    else if (n) break;
  }
  return n;
}

function printedRow(scan: Scan, row: number) {
  let first = scan.w,
    last = -1,
    count = 0;
  for (let x = 0; x < scan.w; x++) {
    if (scan.cores[row + x] !== 2) continue;
    count++;
    first = Math.min(first, x);
    last = x;
  }
  if (count < 0.04 * scan.face) return;
  const thickness = Math.min(
    rim(scan, row, first, -1),
    rim(scan, row, last, 1),
  );
  return { count, center: (first + last + 1) / 2, thickness };
}

function samples(scan: Scan) {
  const { w, h, face } = scan;
  const bands = Array.from({ length: 12 }, (): number[] => []);
  const strokes: number[] = [];
  let rows = 0,
    ink = 0;
  for (let y = 0; y < h; y++) {
    const line = printedRow(scan, y * w);
    if (!line) continue;
    rows++;
    ink += line.count;
    bands[Math.floor((y * bands.length) / h)].push(line.center);
    if (line.thickness >= Math.max(2, Math.round(0.085 * face)))
      strokes.push(line.thickness);
  }
  if (
    rows < 0.61 * h ||
    ink < 0.16 * face * h ||
    ink > 0.47 * face * h ||
    strokes.length < 0.4 * h ||
    strokes.length < 0.6 * rows
  )
    return;
  const centers = bands.flatMap((xs, i) =>
    xs.length > h / 80
      ? [{ x: median(xs), y: ((i + 0.5) * h) / bands.length - h / 2 }]
      : [],
  );
  if (centers.length < 10) return;
  return { centers, thickness: median(strokes) / face };
}

// A black title bar contains white type too. The paper must be visible
// outside the fitted core on both sides of the reading.
function paperAtEdges(scan: Scan, center: number, slope: number) {
  const { w, h, face, pixels } = scan;
  const sides = [
    { n: 0, light: 0 },
    { n: 0, light: 0 },
  ];
  for (let y = 0; y < h; y++) {
    const mid = center + (y - h / 2) * slope;
    for (let x = 0; x < w; x++) {
      const along = (x - mid) / face;
      if (Math.abs(along) < 0.59 || Math.abs(along) > 0.94) continue;
      const side = sides[Number(along > 0)];
      side.n++;
      const k = 4 * (y * w + x);
      if (Math.min(pixels[k], pixels[k + 1], pixels[k + 2]) > 178) side.light++;
    }
  }
  return sides.every(({ n, light }) => n >= h && light >= 0.6 * n);
}

// At the end of a rail a balloon can curve into the last narrow printed
// stroke. Require a continuous, thin neutral contour across more than one
// face. A corner, dotted background or a single glyph is not sufficient.
function edgeLine({ w, h, face, pixels }: Scan, right: boolean) {
  const rows = Math.ceil(1.5 * face);
  let good = 0,
    last = -1,
    close = 0;
  for (let y = h - rows; y < h; y++) {
    let first = w,
      end = -1;
    for (let i = 0; i < w / 2 - 0.28 * face; i++) {
      const x = right ? w - 1 - i : i,
        k = 4 * (y * w + x);
      const hi = Math.max(pixels[k], pixels[k + 1], pixels[k + 2]);
      const lo = Math.min(pixels[k], pixels[k + 1], pixels[k + 2]);
      if (hi > 175 || hi - lo > 24) continue;
      first = Math.min(first, i);
      end = i;
    }
    if (end < 0 || end - first + 1 > Math.max(3, 0.14 * face)) continue;
    if (last < 0 || Math.abs(end - last) <= 2) {
      good++;
      if (w / 2 - end - 1 < 0.56 * face) close++;
    }
    last = end;
  }
  return good >= 0.86 * rows && close >= 0.55 * rows;
}

function terminalInset(scan: Scan) {
  const { w, h, face } = scan;
  const right = edgeLine(scan, true),
    left = edgeLine(scan, false);
  if (left === right) return { center: w / 2, bottom: 0 };
  // Keep the first character anchored, retain room for a full-size glyph
  // and keep the shift inside the original crop on the clear side.
  const spare = Math.max(0, Math.floor((w - 1.1 * face) / 2) - 1);
  const shift = Math.min(Math.floor(face * 0.1), spare);
  return {
    center: w / 2 + (right ? -shift : shift),
    bottom: Math.floor(Math.min(0.6 * face, 0.05 * h)),
  };
}

export function outlinedMarginAxis(
  source: Electron.NativeImage,
  box: BBox,
  face: number,
) {
  const { x, y, w: width, h: height } = box;
  const pixels = source.crop({ x, y, width, height }).toBitmap();
  const measured =
    pixels.length === 4 * width * height
      ? tryCaptionOutlines(
          pixels,
          width,
          { x: 0, y: 0, w: width, h: height },
          face,
          "margin",
        )
      : undefined;
  if (measured === null) return;
  if (measured)
    return fittedAxis(measured[0], measured[1], measured[2], measured[3]);
  const scan = scanInk(pixels, width, height, face);
  if (!scan) return;
  const data = repeatedCores(scan) && samples(scan);
  if (!data) {
    if (!paperAtEdges(scan, width / 2, 0)) return;
    const { center, bottom } = terminalInset(scan);
    return fittedAxis(center, bottom, 0, 0);
  }
  const { centers, thickness } = data;
  // Fit distant sections so a single asymmetric glyph cannot tilt a caption.
  const slope = median(
    centers.flatMap((a, i) =>
      centers.slice(i + 3).map((b) => (b.x - a.x) / (b.y - a.y)),
    ),
  );
  const center = median(centers.map((a) => a.x - a.y * slope));
  const off = centers.filter(
    (a) => Math.abs(a.x - center - a.y * slope) > 0.15 * face,
  );
  if (
    off.length > 2 ||
    Math.abs(slope) > 0.21 ||
    !paperAtEdges(scan, center, slope)
  )
    return;
  return fittedAxis(center, 0, slope, thickness);
}

function fittedAxis(
  center: number,
  bottom: number,
  slope: number,
  thickness: number,
) {
  return {
    center,
    bottom,
    rotationDeg:
      Math.abs(slope) < 0.025 ? 0 : (-Math.atan(slope) * 180) / Math.PI,
    outlineWidthScale: thickness
      ? Math.min(3.15, Math.max(1.5, thickness / 0.044))
      : undefined,
  };
}

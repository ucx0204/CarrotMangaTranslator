import { isRgba, letterArtStage, type Image } from "./nativeLettering";

/** An echo has two independent ink samples. The local pen supplies slopes
 * and the ordered points for placement. A shared pen needs only its short
 * side and a mask to prepare the style reference. */
export function tryEchoInk(src: Image, clean: Image, local: boolean) {
  const measure = letterArtStage("echoInk", src, clean);
  const area = src.width * src.height;
  if (!measure || area > 4_000_000) return;
  const mask = new Uint8Array(area);
  const packed = new Uint32Array(Math.min(32768, Math.ceil(area * 0.42)));
  const stats = new Float64Array(8);
  const count = measure(
    src.width,
    src.data,
    clean.data,
    Uint8Array.of(Number(local)),
    mask,
    packed,
    stats,
  );
  if (count === 0) return null;
  if (count === undefined || count < 28 || count > packed.length) return;
  const [ink, rim, retained, hollow, width, uniformity, through, across] =
    stats;
  return {
    field: { mask, ink, rim, retained },
    hollow: !!hollow,
    points: packed.subarray(0, count),
    side: local ? 0 : width,
    nib: local
      ? {
          pen: width,
          uniformity,
          through: through === 1 ? undefined : through,
          across: across === 1 ? undefined : across,
        }
      : undefined,
  };
}

export function tryEchoTracks(
  points: Uint32Array,
  n: number,
  { dx, dy }: { dx: number; dy: number },
  { width, height }: Pick<Image, "width" | "height">,
) {
  const fit = letterArtStage("echoTracks");
  if (!fit || !Number.isInteger(n) || n < 1 || n > 16) return;
  const rows = new Float64Array((n + 1) * 4);
  const status = fit(width, points, Float64Array.of(height, dx, dy), rows);
  if (status === 0) return null;
  if (status === undefined || status > 4) return;
  const flags = status - 1;
  const poses = Array.from({ length: n }, (_, i) => {
    const j = 4 * (i + 1);
    return {
      cx: rows[j],
      cy: rows[j + 1],
      w: rows[j + 2],
      h: rows[j + 3],
      dx,
      dy,
    };
  });
  return {
    poses,
    vertical: !!(flags & 1),
    split: !!(flags & 2),
    extent: { x: rows[0], y: rows[1], w: rows[2], h: rows[3] },
  };
}

export function tryIsolateInk(source: Image, mask: Uint8Array, out: Image) {
  if (!isRgba(out) || mask.length !== source.width * source.height)
    return false;
  return (
    letterArtStage("isolateInk", source)?.(
      source.width,
      source.data,
      mask,
      Uint32Array.of(out.width),
      out.data,
    ) === 1
  );
}

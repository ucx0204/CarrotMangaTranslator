import { letterArtStage } from "./nativeLettering";

export type PenRaster = { mask: Uint8Array; w: number; h: number };
type Point = { x: number; y: number; r: number };
export type PenSection = {
  a: Point;
  b: Point;
  seed: number;
  head: boolean;
  tail: boolean;
  dry: number;
};
type Brush = {
  rough: number;
  dry: number;
  sharp: number;
  round: number;
  flare?: number;
  flatTail?: number;
};

function valid({ mask, w, h }: PenRaster) {
  return Number.isInteger(w) && Number.isInteger(h) && w * h === mask.length;
}

export function tryPenPaths(
  raster: PenRaster,
  paths: PenSection[],
  brush: Brush,
) {
  const draw = letterArtStage("penPaths");
  if (!draw || !paths.length || paths.length > 4096 || !valid(raster))
    return false;
  const settings = Float64Array.of(
    brush.rough,
    brush.dry,
    brush.sharp,
    brush.round,
    brush.flare ?? 0,
    Number(!!brush.flatTail),
  );
  const records = new Float64Array(paths.length * 11);
  let i = 0;
  for (const { a, b, head, tail, seed, dry } of paths) {
    records[i++] = a.x;
    records[i++] = a.y;
    records[i++] = a.r;
    records[i++] = b.x;
    records[i++] = b.y;
    records[i++] = b.r;
    records[i++] = Number(head);
    records[i++] = Number(tail);
    records[i++] = seed;
    records[i++] = dry;
    records[i++] = dry > 0 ? 0.44 + 0.22 * Math.sin(seed) : 0;
  }
  return draw(raster.w, records, settings, raster.mask) === 1;
}

export function tryPenProof(
  dst: PenRaster,
  raster: PenRaster,
  glyph: { components: number; holes: number; punctuation: boolean },
  x: number,
  y: number,
  strict: boolean,
) {
  const proof = letterArtStage("penProof");
  if (!proof || !valid(dst) || !valid(raster)) return;
  const args = [
    dst.w,
    x,
    y,
    glyph.components,
    glyph.holes,
    Number(glyph.punctuation),
    Number(strict),
  ];
  if (args.some((n) => n !== (n | 0))) return;
  const status = proof(raster.w, raster.mask, new Int32Array(args), dst.mask);
  if (status === 0) return "retry";
  if (status === 1 || status === 2) return status === 1;
}

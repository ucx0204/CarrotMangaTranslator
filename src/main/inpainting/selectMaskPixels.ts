import { tryBrushComposite } from "../runtimeSupport/nativeArtwork";
/** Build the binary plane directly, even for a full-page distance field. */
export function selectMaskPixels(
  values: Uint8Array | Float32Array,
  include: (value: number, index: number) => boolean,
): Uint8Array {
  const mask = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++)
    mask[i] = include(values[i], i) ? 1 : 0;
  return mask;
}

export function closeBrushMask(
  width: number,
  distance: (ink: Uint8Array) => Float32Array,
  matte: Uint8Array,
  trim: Float32Array,
) {
  const native = tryBrushComposite(width, matte, trim);
  if (native) return native;
  const outer = selectMaskPixels(distance(matte), (v) => v > 21);
  const closed = selectMaskPixels(
    distance(outer),
    (v, i) => v > 18 || !!matte[i],
  );
  return selectMaskPixels(distance(closed), (v, i) => v <= 10 && trim[i] > 3);
}

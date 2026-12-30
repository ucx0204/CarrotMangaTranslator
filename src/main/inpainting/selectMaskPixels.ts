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

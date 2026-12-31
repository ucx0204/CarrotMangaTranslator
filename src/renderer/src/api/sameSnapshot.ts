// Snapshots from the desktop bridge contain arrays, plain records and
// primitives. Do not serialize entire libraries or compare only timestamps.
// Unknown objects and excessive nesting should trigger a normal update.
export function sameSnapshot(
  left: unknown,
  right: unknown,
  depth = 0,
): boolean {
  if (Object.is(left, right)) return true;
  if (depth >= 32 || !isObject(left) || !isObject(right)) return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++)
      if (!sameSnapshot(left[i], right[i], depth + 1)) return false;
    return true;
  }
  return sameRecord(left, right, depth);
}

function isObject(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

function sameRecord(left: object, right: object, depth: number) {
  if (
    Object.getPrototypeOf(left) !== Object.prototype ||
    Object.getPrototypeOf(right) !== Object.prototype
  )
    return false;
  // Optional fields can be explicitly unset in memory and omitted on
  // disk. Compare their values without sorting keys or copying inline art.
  const l = left as Record<string, unknown>,
    r = right as Record<string, unknown>;
  for (const key of Object.keys(left)) {
    if (
      l[key] !== undefined &&
      (!Object.hasOwn(right, key) || !sameSnapshot(l[key], r[key], depth + 1))
    )
      return false;
  }
  for (const key of Object.keys(right))
    if (
      r[key] !== undefined &&
      (!Object.hasOwn(left, key) || l[key] === undefined)
    )
      return false;
  return true;
}

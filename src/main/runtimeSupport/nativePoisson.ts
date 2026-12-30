import {
  acquireRaster,
  disableRaster,
  isPrivateView,
} from "./nativeRasterBinding";

function localPositions(positions: Int32Array) {
  return positions instanceof Int32Array && isPrivateView(positions);
}

function validPlan(storage: Int32Array, words: number, n: number) {
  return (
    words >= 3 + 5 * n &&
    words <= storage.length &&
    storage[0] === n &&
    storage[1] >= 0 &&
    storage[1] <= n
  );
}

// The hierarchy adds at most one quarter of the previous level's cells.
// Each level stores its header, 4 neighbours and the two-colour order,
// followed by the groups of four children. No native allocation is retained.
export function tryPoissonPlan(positions: Int32Array, width: number) {
  const n = positions.length;
  if (
    n < 512 ||
    n > 300_000 ||
    !localPositions(positions) ||
    !Number.isSafeInteger(width) ||
    width <= 0 ||
    width > 0x7fffffff
  )
    return;
  const runtime = acquireRaster();
  if (!runtime?.poissonPlan || !runtime.poissonStep) return;
  const storage = new Int32Array(n * 8 + 48);
  try {
    const words = runtime.poissonPlan(
      positions,
      n,
      width,
      storage,
      storage.length,
    );
    if (!validPlan(storage, words, n)) return;
    return {
      plan: storage.subarray(0, words),
      neighbors: storage.subarray(3, 3 + 4 * n),
      order: storage.subarray(3 + 4 * n, 3 + 5 * n),
      redCount: storage[1],
    };
  } catch (error) {
    disableRaster(error);
  }
}

function exclusive(plan: Int32Array, values: Float32Array, rhs: Float32Array) {
  return (
    plan instanceof Int32Array &&
    values instanceof Float32Array &&
    rhs instanceof Float32Array &&
    isPrivateView(plan) &&
    isPrivateView(values) &&
    isPrivateView(rhs) &&
    values.buffer !== rhs.buffer &&
    values.buffer !== plan.buffer
  );
}

// One bounded cycle at a time so the host keeps control of cancellation.
export function tryPoissonStep(
  plan: Int32Array,
  values: Float32Array,
  rhs: Float32Array,
) {
  if (
    !exclusive(plan, values, rhs) ||
    !values.length ||
    values.length !== rhs.length ||
    plan[0] !== values.length
  )
    return;
  const step = acquireRaster()?.poissonStep;
  if (!step) return;
  try {
    const status = step(plan, plan.length, values, rhs, values.length);
    if (status === 0 || status === 1) return status === 1;
  } catch (error) {
    disableRaster(error);
  }
}

import { assert, expect, vi } from "vitest";
import { deepStrictEqual } from "node:assert/strict";
import * as binding from "../src/main/runtimeSupport/nativeRasterBinding";
type Runtime = NonNullable<ReturnType<typeof binding.acquireRaster>>;
export function useRuntime(methods: Partial<Runtime>) {
  return vi.spyOn(binding, "acquireRaster").mockReturnValue(methods as Runtime);
}

type Kernel = keyof Runtime;
export function compare<T>(kernels: Kernel[], run: () => T) {
  const lib = binding.acquireRaster();
  assert(lib);
  const use = vi.spyOn(binding, "acquireRaster");
  try {
    use.mockReturnValue(null);
    const portable = run();
    const used = new Set<string>();
    use.mockReturnValue(
      new Proxy(lib, {
        get(target, key, receiver) {
          const method = Reflect.get(target, key, receiver);
          if (typeof method !== "function") return method;
          return (...args: unknown[]) => {
            const status = method(...args);
            if (status !== -1 && status !== undefined) used.add(String(key));
            return status;
          };
        },
      }),
    );
    const result = run();
    for (const k of kernels) expect(used.has(k), k).toBe(true);
    deepStrictEqual(result, portable);
    return result;
  } finally {
    use.mockRestore();
  }
}

export const width = 128,
  height = 128,
  size = { width, height },
  n = width * height;
export const frame = { x: 0, y: 0, w: width, h: height };
export const word = { x: 24, y: 24, w: 80, h: 80 };
export const ink = Uint8Array.from({ length: n }, (_, i) => {
  const x = i % width,
    y = Math.floor(i / width);
  return Number(
    x >= 30 &&
      x < 99 &&
      y >= 30 &&
      y < 99 &&
      x % 24 < 17 &&
      y % 24 < 18 &&
      (x % 24 < 6 || y % 24 < 6 || y % 24 > 13),
  );
});
export function raster() {
  const bgra = Buffer.alloc(n * 4 + 3, 255).subarray(3);
  for (let i = 0; i < n; i++) if (ink[i]) bgra.fill(17, i * 4, i * 4 + 3);
  return bgra;
}

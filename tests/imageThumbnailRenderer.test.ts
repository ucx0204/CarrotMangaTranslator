import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";
import { createImageThumbnailResponse } from "../src/main/imageThumbnailResponse";
import {
  createImageThumbnailRenderer,
  THUMBNAIL_RENDERER_DOCUMENT_URL,
} from "../src/main/imageThumbnailRenderer";

function fakeWindow(executeJavaScript: (script: string) => Promise<unknown>) {
  let destroyed = false;
  return {
    loadURL: vi.fn(async () => undefined),
    destroy: vi.fn(() => {
      destroyed = true;
    }),
    isDestroyed: () => destroyed,
    webContents: { executeJavaScript: vi.fn(executeJavaScript) },
  };
}
const original = "mgt-image://library/v1/example";

describe("isolated browser thumbnail lifetime", () => {
  it("reuses one renderer sequentially and releases it at terminal cleanup", async () => {
    const png = PNG.sync.write(new PNG({ width: 8, height: 12 }));
    let running = 0,
      peak = 0;
    const window = fakeWindow(async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      return {
        pixels: 1600 * 900,
        png: "data:image/png;base64," + png.toString("base64"),
      };
    });
    const create = vi.fn(() => window);
    const render = createImageThumbnailRenderer(create);
    const results = await Promise.all([
      render(original, 32),
      render(original, 32),
    ]);
    expect(results).toEqual([png, png]);
    expect(peak).toBe(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(window.loadURL).toHaveBeenCalledWith(
      THUMBNAIL_RENDERER_DOCUMENT_URL,
    );
    await render.close();
    expect(window.destroy).toHaveBeenCalledTimes(1);
    expect(await render(original, 32)).toBeNull();
  });

  it("retires a paused decoder without evicting PNGs or interrupting a scroll", async () => {
    vi.useFakeTimers();
    const png = PNG.sync.write(new PNG({ width: 8, height: 12 }));
    const windows: ReturnType<typeof fakeWindow>[] = [];
    const render = createImageThumbnailRenderer(() => {
      const window = fakeWindow(async () => ({
        pixels: 1600 * 900,
        png: "data:image/png;base64," + png.toString("base64"),
      }));
      windows.push(window);
      return window;
    });
    const thumbnail = createImageThumbnailResponse(render);
    try {
      await thumbnail(original, 32);
      await vi.advanceTimersByTimeAsync(4_000);
      await thumbnail(original, 64);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(windows).toHaveLength(1);
      expect(windows[0].isDestroyed()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(windows[0].isDestroyed()).toBe(true);
      const cached = await thumbnail(original, 32);
      if (!cached) throw new Error("Expected the encoded PNG");
      expect(Buffer.from(await cached.arrayBuffer())).toEqual(png);
      expect(windows).toHaveLength(1);
      await thumbnail(original, 128);
      expect(windows).toHaveLength(2);
    } finally {
      await render.close();
      vi.useRealTimers();
    }
    for (const window of windows) expect(window.destroy).toHaveBeenCalledOnce();
  });

  it("keeps originals for small/animated results and destroys an unhealthy renderer", async () => {
    const window = fakeWindow(async () => null);
    const render = createImageThumbnailRenderer(() => window);
    expect(await render(original, 32)).toBeNull();
    window.webContents.executeJavaScript.mockRejectedValueOnce(
      new Error("decode failed"),
    );
    expect(await render(original, 32)).toBeNull();
    expect(window.destroy).toHaveBeenCalledTimes(1);
    await render.close();
  });

  it("retries a smaller edge after an original fit without caching a transient null", async () => {
    const window = fakeWindow(async () => null);
    window.webContents.executeJavaScript.mockResolvedValueOnce({
      pixels: 128 * 90,
      png: null,
    });
    const render = createImageThumbnailRenderer(() => window);
    try {
      expect(await render(original, 128)).toBeNull();
      expect(await render(original, 256)).toBeNull();
      expect(window.webContents.executeJavaScript).toHaveBeenCalledOnce();
      expect(await render(original, 64)).toBeNull();
      expect(await render(original, 64)).toBeNull();
      expect(window.webContents.executeJavaScript).toHaveBeenCalledTimes(3);
    } finally {
      await render.close();
    }
  });

  it("bounds decoded raster retention while preserving the final thumbnail before turnover", async () => {
    const png = PNG.sync.write(new PNG({ width: 8, height: 12 }));
    const windows: ReturnType<typeof fakeWindow>[] = [];
    const render = createImageThumbnailRenderer(() => {
      const window = fakeWindow(async () => ({
        pixels: 4000 * 4000,
        png: "data:image/png;base64," + png.toString("base64"),
      }));
      windows.push(window);
      return window;
    });
    try {
      expect(await render(original, 32)).toEqual(png);
      expect(windows[0].isDestroyed()).toBe(false);
      expect(await render(original, 64)).toEqual(png);
      expect(windows[0].isDestroyed()).toBe(true);
      expect(await render(original, 128)).toEqual(png);
      expect(windows).toHaveLength(2);
    } finally {
      await render.close();
    }
    for (const window of windows) expect(window.destroy).toHaveBeenCalledOnce();
  });

  it("remembers only bounded, version-specific original-only decisions across sizes", async () => {
    const window = fakeWindow(async () => "original");
    const render = createImageThumbnailRenderer(() => window);
    try {
      await Promise.all([render(original, 128), render(original, 256)]);
      expect(window.webContents.executeJavaScript).toHaveBeenCalledOnce();
      await render(original + "?m=2", 128);
      expect(window.webContents.executeJavaScript).toHaveBeenCalledTimes(2);
      for (let version = 3; version <= 129; version++) {
        await render(original + "?m=" + version, 128);
      }
      await render(original, 128);
      expect(window.webContents.executeJavaScript).toHaveBeenCalledTimes(130);
    } finally {
      await render.close();
    }
  });

  it.each([
    "invalid",
    {},
    { pixels: "10" },
    { pixels: 0 },
    { pixels: 1.5 },
    { pixels: 32_000_001 },
    { pixels: 100 },
    { pixels: 100, png: "blob:invalid" },
    { pixels: 100, png: "data:image/png;base64,AAAA" },
  ])("discards a malformed renderer result %o", async (value) => {
    const window = fakeWindow(async () => value);
    const render = createImageThumbnailRenderer(() => window);
    try {
      expect(await render(original, 32)).toBeNull();
      expect(window.destroy).toHaveBeenCalledOnce();
    } finally {
      await render.close();
    }
  });
});

import { compare } from "./nativeRasterCompare.fixture";
import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { deepStrictEqual } from "node:assert/strict";
import { renderPagePsdExport } from "../src/main/jobs/pagePsdExportRunner";
import {
  buildPagePsd,
  cropTransparentPixelData,
} from "../src/main/jobs/pagePsdExport";
import { tryPsdLayerGroups } from "../src/main/jobs/pagePsdGroups";
import { rasterStage } from "../src/main/runtimeSupport/nativeRaster";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

function scene() {
  const width = 144,
    height = 116;
  const page = {
    ...makePage(),
    width,
    height,
    blocks: Array.from({ length: 6 }, (_, i) => ({
      ...makeBlock(),
      id: String(i),
    })),
  };
  const background = new PNG({ width, height });
  background.data.fill(255);
  const originalBackgroundPng = PNG.sync.write(background);
  const draw = (ids: string[], filterType = -1, overlap = false) => {
    const layer = new PNG({ width, height });
    const dot = (x: number, y: number, v: number) =>
      layer.data.set([17, v, 7, v], 4 * (y * width + x));
    for (const id of ids) {
      const i = Number(id);
      if (i === 5) continue;
      // Bounding rectangles overlap, yet no ink is shared. Include a
      // one-level shadow and an entirely empty layer.
      for (let x = 0; x < 24; x++) {
        dot(x + i * 20, i * 7, 1);
        dot(x + i * 20 + 18, i * 7 + 13, 254);
      }
      if (overlap) dot(92, 90, 22);
    }
    return PNG.sync.write(layer, { filterType });
  };
  const expected = (overlap = false) =>
    buildPagePsd({
      page,
      originalBackgroundPng,
      compositePng: originalBackgroundPng,
      textLayers: page.blocks.map((block) => ({
        block,
        png: draw([block.id], -1, overlap),
      })),
    });
  return { draw, page, originalBackgroundPng, expected };
}

export function verifyPsdStages() {
  it("crops sparse and partly transparent single layers without losing hidden RGB", () => {
    const { page, draw, originalBackgroundPng } = scene();
    const { width, height } = page;
    const opaque = new PNG({ width, height });
    opaque.data.fill(255);
    for (let i = 0; i < width * height; i++) opaque.data[4 * i + 2] = i % 29;
    const ink = PNG.sync.read(draw(["1", "2"]));
    ink.data.set([122, 88, 2, 0], 4 * (9 * width + 36));
    const pagePng = PNG.sync.write(opaque);
    for (const filterType of [0, 1, 2, 3, 4]) {
      const png = PNG.sync.write(ink, { filterType });
      compare(
        ["psdChannel", "psdFrame", "psdDecode", "psdCrop", "windowCrop"],
        () => ({
          psd: buildPagePsd({
            page,
            originalBackgroundPng,
            compositePng: pagePng,
            textLayers: [{ block: page.blocks[1], png }],
          }),
          layer: cropTransparentPixelData(ink),
          full: cropTransparentPixelData(opaque),
          blank: cropTransparentPixelData(new PNG({ width, height })),
        }),
      );
    }
  });
  it("assigns distinct equal-weight exposure codes across every supported layer count", () => {
    const plan = rasterStage("psdPlan");
    assert(plan);
    for (let n = 5; n <= 70; n++) {
      const codes = new Uint8Array(n);
      const exposures = plan(n, codes);
      assert(exposures);
      expect(exposures).toBeLessThan(n);
      expect(new Set(codes).size).toBe(n);
      for (const code of codes) {
        expect(code).toBeLessThan(2 ** exposures);
        expect(code.toString(2).replaceAll("0", "").length).toBe(
          Math.floor(exposures / 2),
        );
      }
    }
  });
  it("writes exactly the individual PSD including the empty layer and all PNG predictors", async () => {
    const { draw, page, originalBackgroundPng, expected } = scene();
    const baseline = expected();
    for (const filter of [0, 1, 2, 3, 4, -1]) {
      let captures = 0;
      const output = await renderPagePsdExport({
        page,
        omitText: false,
        check() {},
        renderSession: {
          close() {},
          renderPage: async () => originalBackgroundPng,
          renderTransparentPage: async (_, options) => {
            captures++;
            return draw(options?.visibleBlockIds ?? [], filter);
          },
        },
      });
      expect(captures).toBe(4);
      deepStrictEqual(output, baseline);
    }
  });
  it("discards same-colour overlaps and restores original paint order on individual capture", async () => {
    const { draw, page, originalBackgroundPng, expected } = scene();
    const singles: string[] = [];
    const output = await renderPagePsdExport({
      page,
      omitText: false,
      check() {},
      renderSession: {
        close() {},
        renderPage: async () => originalBackgroundPng,
        renderTransparentPage: async (_, options) => {
          const ids = options?.visibleBlockIds ?? [];
          if (ids.length === 1) singles.push(ids[0]);
          return draw(ids, -1, true);
        },
      },
    });
    expect(singles).toEqual(page.blocks.map((b) => b.id));
    deepStrictEqual(output, expected(true));
  });
  it("vetoes hidden colours, unstable paints, invalid geometry and cancellations", async () => {
    const { draw, page } = scene();
    const zero = () => {};
    let tick = 0;
    const bad = async (kind: string) =>
      tryPsdLayerGroups(
        page,
        async (_, opts) => {
          const a = PNG.sync.read(draw(opts?.visibleBlockIds ?? []));
          if (kind === "hidden") a.data[4 * page.width * 101] = 19;
          if (kind === "paint") a.data[0] = ++tick;
          if (kind === "geometry") return Buffer.alloc(0);
          return PNG.sync.write(a);
        },
        zero,
      );
    for (const kind of ["hidden", "paint", "geometry"])
      expect(await bad(kind)).toBeUndefined();
    const source = async () => draw([]);
    expect(
      await tryPsdLayerGroups(
        { ...page, blocks: page.blocks.slice(0, 4) },
        source,
        zero,
      ),
    ).toBeUndefined();
    expect(
      await tryPsdLayerGroups(
        { ...page, blocks: [...page.blocks, page.blocks[0]] },
        source,
        zero,
      ),
    ).toBeUndefined();
    const empty = await tryPsdLayerGroups(page, source, zero);
    expect(empty?.every((t) => "cropped" in t && !t.cropped)).toBe(true);
    let checks = 0;
    await expect(
      tryPsdLayerGroups(page, source, () => {
        if (++checks === 2) throw new Error("cancelled");
      }),
    ).rejects.toThrow("cancelled");
  });
}

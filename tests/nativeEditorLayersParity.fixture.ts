import { PNG } from "pngjs";
import { expect, it } from "vitest";
import {
  prepareErasedSource,
  previewErasedCrop,
  stampErasedCrop,
} from "../src/main/runtimeSupport/nativeEditorLayers";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import {
  encodeRows,
  readColorRows,
  readRgbaPng,
} from "../src/main/runtimeSupport/rasterPng";
import { compare, useRuntime } from "./nativeRasterCompare.fixture";

const width = 139,
  height = 117;
const area = { x: 11, y: 17, w: 97, h: 73 };
const start = area.y * width + area.x;

function image(w = width, h = height) {
  const png = new PNG({ width: w, height: h });
  png.data = Buffer.alloc(w * h * 4 + 3, 23).subarray(3);
  return png;
}

function layers(overlap: boolean, record: boolean) {
  const before = image(),
    after = image();
  const owner = new Uint8Array(width * height + 3).subarray(3);
  for (let i = 0; i < owner.length; i++) {
    owner[i] = i % 3 === 0 ? 255 : i % 5 === 0 ? 1 : 0;
    after.data.writeUInt32LE((i * 1013904223) >>> 0, 4 * i);
  }
  owner.fill(0, start + width, start + width + area.w);
  owner.set([0, 255, 1, 1], start);
  after.data.set([70, 80, 90, 0, 12, 34, 56, 1], 4 * (start + 1));
  const crop = image(area.w, area.h);
  const active = previewErasedCrop(before, after, owner, area, crop);
  const original = overlap ? Buffer.from(before.data) : before.data;
  const mask = record
    ? new Uint8Array(width * height + 1).subarray(1)
    : undefined;
  if (overlap) {
    before.data.fill(53, 4 * start, 4 * start + 4);
    if (mask) mask[start] = 1;
  }
  crop.data.set([1, 2, 3, 0], 12);
  stampErasedCrop(before, original, mask, area, crop);
  return { active, crop: crop.data, page: before.data, mask };
}

export function verifyEditorLayersStages() {
  it.each([0, 2, 6] as const)(
    "restores only required row prefixes for color type %i and keeps alpha",
    (type) => {
      const channels = type === 0 ? 1 : type === 2 ? 3 : 4;
      const stride = width * channels + 1;
      const raw = Buffer.alloc(height * stride);
      for (let y = 0; y < height; y++) {
        raw[y * stride] = y <= area.y ? 4 : y % 5;
        for (let x = 1; x < stride; x++) raw[y * stride + x] = x * 13 + y * 73;
      }
      const bytes = encodeRows(raw, width, height, 1, type);
      const owner = Uint8Array.from({ length: width * height }, (_, i) =>
        i % 4 === 1 ? 0 : 255,
      );
      let expanded = 0,
        parsed = 0;
      const result = compare(["editorPreview"], () => {
        const before = image(),
          crop = image(area.w, area.h);
        const source = prepareErasedSource(
          before,
          [area],
          () => {
            expanded++;
            return readRgbaPng(bytes);
          },
          () => {
            parsed++;
            return readColorRows(bytes);
          },
        );
        const active = previewErasedCrop(before, source, owner, area, crop);
        return { active, data: crop.data };
      });
      expect(result.active).toBe(true);
      expect([expanded, parsed]).toEqual([1, 1]);
    },
  );

  it("shares a full raster across expensive prefixes and rejects a bad tag outside the pick", () => {
    const before = image();
    const full = { x: 0, y: 0, w: width, h: height };
    const read = () => {
      throw new Error("Unexpected row parsing");
    };
    for (const picks of [[area, full], [{ ...area, w: 1 }], []]) {
      expect(prepareErasedSource(before, picks, () => before, read)).toBe(
        before,
      );
    }
    expect(
      prepareErasedSource(
        before,
        [area],
        () => before,
        () => undefined,
      ),
    ).toBe(before);
    const raw = Buffer.alloc(height * (width + 1));
    raw[(height - 1) * (width + 1)] = 5;
    const bytes = encodeRows(raw, width, height, 1, 0);
    const encoded = prepareErasedSource(
      before,
      [area],
      () => readRgbaPng(bytes),
      () => readColorRows(bytes),
    );
    const crop = image(area.w, area.h);
    expect(() =>
      previewErasedCrop(
        before,
        encoded,
        new Uint8Array(width * height),
        area,
        crop,
      ),
    ).toThrow("Invalid PNG filter");
    expect(crop.data.every((v) => v === 23)).toBe(true);
  });

  it("keeps masked preview holes, alpha and overlapping retry context for staged and saved SFX", () => {
    for (const overlap of [false, true])
      for (const record of [false, true]) {
        const result = compare(["editorPreview", "editorStamp"], () =>
          layers(overlap, record),
        );
        expect(result.active).toBe(true);
        expect([...result.page.subarray(4 * start, 4 * start + 16)]).toEqual([
          ...Array(4).fill(overlap ? 53 : 23),
          23,
          23,
          23,
          23,
          12,
          34,
          56,
          1,
          23,
          23,
          23,
          23,
        ]);
        if (record)
          expect(result.mask?.slice(start, start + 4)).toEqual(
            Uint8Array.of(Number(overlap), 0, 1, 0),
          );
      }
  });
  it("returns an unchanged preview, with context, even when every selected pixel is transparent", () => {
    const run = () => {
      const before = image(),
        after = image(),
        crop = image(area.w, area.h);
      after.data.fill(0);
      before.data[4 * start] = 119;
      before.data[4 * start + 3] = 0;
      const owner = new Uint8Array(width * height).fill(1);
      const changed = previewErasedCrop(before, after, owner, area, crop);
      return { changed, crop: crop.data };
    };
    const result = compare(["editorPreview"], run);
    expect(result.changed).toBe(false);
    expect([...result.crop.subarray(0, 4)]).toEqual([119, 23, 23, 0]);
    const legacy = useRuntime({});
    try {
      expect(run()).toEqual(result);
    } finally {
      legacy.mockRestore();
    }
  });
  it("rejects overlapping destinations and clipped buffers before applying a pick", () => {
    const lib = acquireRaster(),
      page = image().data;
    const rect = Uint32Array.of(area.x, area.y, area.w, area.h);
    const plan = Uint32Array.of(...rect, 1, 1);
    const patch = image(area.w, area.h).data.fill(41);
    const mask = new Uint8Array(width * height).fill(1);
    expect(
      lib?.editorPreview?.(
        width,
        page,
        page,
        mask,
        rect,
        page.subarray(0, patch.length),
      ),
    ).toBeUndefined();
    expect(
      lib?.editorStamp?.(width, patch, page, plan, page, mask),
    ).toBeUndefined();
    expect(
      lib?.editorStamp?.(
        width,
        patch,
        Buffer.from(page),
        plan,
        page,
        mask.subarray(1),
      ),
    ).toBeUndefined();
    expect(page.every((v) => v === 23)).toBe(true);
    expect(mask.every((v) => v === 1)).toBe(true);
  });
}

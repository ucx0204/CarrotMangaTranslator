import { runInNewContext } from "node:vm";
import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";
import {
  buildImageThumbnailScript,
  thumbnailHeaderAllowed,
} from "../src/main/imageThumbnailBrowser";

function pngHeader(width = 3001, height = 4003, extra?: string): Buffer {
  const png = PNG.sync.write(new PNG({ width: 2, height: 3 }));
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  if (!extra) return png;
  const chunk = Buffer.alloc(12);
  chunk.write(extra, 4, "ascii");
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}
function jpegSegment(marker: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}
function jpegHeader(width = 600, height = 400, icc = false): Buffer {
  const frame = Buffer.from([8, 0, 0, 0, 0, 0]);
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...(icc
      ? [jpegSegment(0xe2, Buffer.from("ICC_PROFILE\0\x01\x01", "ascii"))]
      : []),
    jpegSegment(0xc0, frame),
    Buffer.from([0xff, 0xda]),
  ]);
}
function browserFixture(
  bytes: Buffer,
  mime: string,
  width = 3001,
  height = 4003,
) {
  const decode = vi.fn(async () => undefined),
    drawImage = vi.fn();
  const context = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: "low",
    drawImage,
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => context),
    toDataURL: vi.fn(() => "data:image/png;base64,RESULT"),
  };
  const createObjectURL = vi.fn(() => "blob:thumbnail-test"),
    revokeObjectURL = vi.fn();
  const fetch = vi.fn(
    async () =>
      new Response(Uint8Array.from(bytes), {
        headers: { "content-type": mime },
      }),
  );
  class ImageFixture {
    src = "";
    naturalWidth = width;
    naturalHeight = height;
    decode = decode;
  }
  const globals = {
    fetch,
    Uint8Array,
    DataView,
    Image: ImageFixture,
    URL: { createObjectURL, revokeObjectURL },
    document: { createElement: () => canvas },
  };
  return {
    globals,
    decode,
    canvas,
    context,
    createObjectURL,
    revokeObjectURL,
    fetch,
  };
}
async function execute(bytes: Buffer, mime: string) {
  const fixture = browserFixture(bytes, mime);
  const result: unknown = await runInNewContext(
    buildImageThumbnailScript("mgt-image://library/v1/test", 512),
    fixture.globals,
  );
  return { ...fixture, result };
}

describe("serialized browser thumbnail guards", () => {
  it("does not admit a truncated or mislabeled header for any derivative size", () => {
    const jpeg = jpegHeader();
    const png = pngHeader();
    expect(thumbnailHeaderAllowed(jpeg, "image/jpeg")).toBe(true);
    expect(thumbnailHeaderAllowed(png, "image/png")).toBe(true);
    expect(thumbnailHeaderAllowed(jpeg, "image/png")).toBe(false);
    expect(thumbnailHeaderAllowed(png, "image/jpeg")).toBe(false);
    expect(thumbnailHeaderAllowed(png, "image/webp")).toBe(false);
    for (let n = 0; n < jpeg.length; n++)
      expect(thumbnailHeaderAllowed(jpeg.subarray(0, n), "image/jpeg")).toBe(
        false,
      );
    for (const data of [
      jpegHeader(500, 400, true),
      jpegHeader(4096, 8192),
      Buffer.from([0xff, 0xd8, 0, 1]),
      Buffer.from([0xff, 0xd8, 0xff, 0x01, 0xff, 0xd9]),
      Buffer.from([0xff, 0xd8, 0xff, 0xff, 0xc0, 0, 2]),
    ])
      expect(thumbnailHeaderAllowed(data, "image/jpeg")).toBe(false);
    for (const chunk of ["acTL", "iCCP", "cICP", "cHRM"])
      expect(thumbnailHeaderAllowed(pngHeader(8, 9, chunk), "image/png")).toBe(
        false,
      );
  });

  it.each(["acTL", "iCCP", "cICP", "cHRM"])(
    "retains PNG %s originals before allocating a raster",
    async (chunk) => {
      const fixture = await execute(pngHeader(3001, 4003, chunk), "image/png");
      expect(fixture.result).toBeNull();
      expect(fixture.decode).not.toHaveBeenCalled();
      expect(fixture.createObjectURL).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["PNG above32M", pngHeader(8001, 4000), "image/png"],
    ["PNG zero dimension", pngHeader(0, 4000), "image/png"],
    ["PNG incomplete header", pngHeader().subarray(0, 32), "image/png"],
    ["JPEG above32M", jpegHeader(8001, 4000), "image/jpeg"],
    ["JPEG ICC", jpegHeader(600, 400, true), "image/jpeg"],
    ["JPEG absent frame", Buffer.from([0xff, 0xd8, 0xff, 0xda]), "image/jpeg"],
    ["JPEG truncated segment", jpegHeader().subarray(0, 8), "image/jpeg"],
    ["WebP", Buffer.alloc(16), "image/webp"],
  ])("keeps %s original", async (_name, bytes, mime) => {
    const fixture = await execute(bytes, mime);
    expect(fixture.result).toBeNull();
    expect(fixture.decode).not.toHaveBeenCalled();
  });
  it.each([
    [pngHeader(8000, 4000), "image/png"],
    [jpegHeader(8000, 4000), "image/jpeg"],
  ])(
    "accepts a header at the exact32M boundary and runs the complete isolated script",
    async (bytes, mime) => {
      const fixture = await execute(bytes, mime);
      expect(fixture.result).toEqual({
        png: "data:image/png;base64,RESULT",
        pixels: 3001 * 4003,
      });
      expect(fixture.decode).toHaveBeenCalledTimes(1);
      expect(fixture.context.drawImage).toHaveBeenCalledWith(
        expect.anything(),
        0,
        0,
        384,
        512,
      );
      expect(fixture.context.imageSmoothingQuality).toBe("high");
      expect(fixture.canvas.getContext).toHaveBeenCalledWith("2d", {
        alpha: true,
      });
      expect(fixture.canvas.width).toBe(0);
      expect(fixture.canvas.height).toBe(0);
      expect(fixture.revokeObjectURL).toHaveBeenCalledWith(
        "blob:thumbnail-test",
      );
    },
  );
  it("marks a rejected header reusable only after receiving the declared original", async () => {
    const bytes = jpegHeader(600, 400, true);
    for (const length of [bytes.length, bytes.length + 1]) {
      const fixture = browserFixture(bytes, "image/jpeg");
      fixture.fetch.mockResolvedValueOnce(
        new Response(Uint8Array.from(bytes), {
          headers: {
            "content-type": "image/jpeg",
            "content-length": String(length),
          },
        }),
      );
      expect(
        await runInNewContext(
          buildImageThumbnailScript("mgt-image://library/v1/test", 128),
          fixture.globals,
        ),
      ).toBe(length === bytes.length ? "original" : null);
      expect(fixture.decode).not.toHaveBeenCalled();
    }
  });
  it("retains a small source and cleans up a failed decoder", async () => {
    const small = browserFixture(pngHeader(16, 20), "image/png", 16, 20);
    expect(
      await runInNewContext(
        buildImageThumbnailScript("mgt-image://library/v1/test", 128),
        small.globals,
      ),
    ).toEqual({ pixels: 16 * 20, png: null });
    expect(small.context.drawImage).not.toHaveBeenCalled();
    expect(small.revokeObjectURL).toHaveBeenCalledTimes(1);
    const failed = browserFixture(pngHeader(), "image/png");
    failed.decode.mockRejectedValueOnce(new Error("decoder failure"));
    await expect(
      runInNewContext(
        buildImageThumbnailScript("mgt-image://library/v1/test", 128),
        failed.globals,
      ),
    ).rejects.toThrow("decoder failure");
    expect(failed.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(failed.canvas.width).toBe(0);
  });
  it("serializes the URL as inert data with no ambient lexical dependencies", async () => {
    const fixture = browserFixture(pngHeader(), "image/png");
    const url = 'mgt-image://library/v1/a";globalThis.injected=true;//';
    await runInNewContext(buildImageThumbnailScript(url, 128), fixture.globals);
    expect(fixture.fetch).toHaveBeenCalledWith(url, {
      redirect: "error",
      credentials: "omit",
    });
    expect(fixture.globals).not.toHaveProperty("injected");
  });
});

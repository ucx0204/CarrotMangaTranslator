import { isRasterRect, rasterStage } from "../runtimeSupport/nativeRaster";
import { writeRgbaPng } from "../runtimeSupport/rasterPng";
import type { PNG } from "pngjs";
import { McpEditError } from "../application/mcpEditPolicy";
import { restoreHiddenPixels } from "../imageRedactionPixels";
import { decodeMcpUploadPng } from "./mcpImageUploadPng";
import type {
  McpExternalRasterInput,
  McpImageOperations,
} from "./mcpImageWorkerProtocol";

export function composeExternalLetteringRaster(assets: McpExternalRasterInput) {
  let image = decodeMcpUploadPng(bytes(assets.image), {
    ...assets,
    purpose: "image",
  }).png;
  const mask = effectiveMask(assets);
  let outputMask = mask.selected;
  if (assets.letteringPatch) {
    const patched = patchLetteringAsset(
      assets.letteringPatch,
      image,
      mask.selected,
    );
    image = patched.image;
    outputMask = patched.mask;
  } else if (
    rasterStage("clearLetters")?.(image.width, mask.selected, image.data) !== 1
  ) {
    for (let i = 0; i < mask.selected.length; i++)
      if (!mask.selected[i]) image.data.fill(0, i * 4, i * 4 + 4);
  }
  const result = writeRgbaPng(image);
  if (result.length > 2 * 1024 * 1024)
    throw new McpEditError(
      "invalid_edit",
      "Lettering PNG exceeds the 2 MiB per-layer limit; no resizing was performed.",
    );
  return {
    bytes: Uint8Array.from(result),
    mask: outputMask,
    width: image.width,
    height: image.height,
    selectedPixels: mask.selectedPixels,
    protectedPixels: mask.protectedPixels,
    changedPixels: 0,
  };
}

/** Replace only selected RGBA pixels in exact asset coordinates; outside bytes remain identical. */
function patchLetteringAsset(
  patch: NonNullable<McpExternalRasterInput["letteringPatch"]>,
  incoming: PNG,
  selected: Uint8Array,
) {
  const base = bytes(patch.base);
  if (base.length < 24)
    throw new McpEditError("invalid_edit", "Invalid existing lettering PNG.");
  const width = base.readUInt32BE(16),
    height = base.readUInt32BE(20);
  if (!width || !height || width * height > 16_000_000)
    throw new McpEditError(
      "invalid_edit",
      "Lettering patch exceeds the raster budget.",
    );
  const image = decodeMcpUploadPng(base, {
    width,
    height,
    purpose: "image",
  }).png;
  const { rect } = patch;
  if (!validPatchRect(rect, width, height, incoming))
    throw new McpEditError(
      "invalid_edit",
      "Lettering patch must exactly fit an original ASSET pixel rectangle.",
    );
  const mask = new Uint8Array(width * height);
  const applied = rasterStage("pasteLetters")?.(
    width,
    Uint32Array.of(rect.x, rect.y, rect.w, rect.h),
    incoming.data,
    selected,
    image.data,
    mask,
  );
  if (applied !== undefined) return { image, mask };
  for (let y = 0; y < rect.h; y++)
    for (let x = 0; x < rect.w; x++) {
      const source = y * rect.w + x,
        target = (y + rect.y) * width + x + rect.x;
      if (!selected[source]) continue;
      incoming.data.copy(image.data, target * 4, source * 4, source * 4 + 4);
      mask[target] = 1;
    }
  return { image, mask };
}

export function composeExternalBackgroundRaster(
  input: McpImageOperations["background"]["input"],
) {
  const image = decodeMcpUploadPng(bytes(input.image), {
    ...input,
    purpose: "image",
  }).png;
  const mask = effectiveMask(input);
  const before = bytes(input.before);
  const after = Buffer.alloc(before.length);
  before.copy(after);
  const pageMask = new Uint8Array(input.pageWidth * input.pageHeight);
  const changedPixels = applyPatchPixels({
    rect: input.rect,
    imageData: image.data,
    pixels: bytes(input.pixels),
    mask: mask.selected,
    before,
    after,
    pageMask,
    width: input.pageWidth,
  });
  restoreHiddenPixels(before, after, pageMask, "editable");
  return {
    bitmap: after,
    mask: pageMask,
    width: input.pageWidth,
    height: input.pageHeight,
    selectedPixels: mask.selectedPixels,
    protectedPixels: mask.protectedPixels,
    changedPixels,
  };
}

function effectiveMask(assets: McpExternalRasterInput) {
  const declared = {
    width: assets.width,
    height: assets.height,
    purpose: "mask" as const,
  };
  const n = assets.width * assets.height;
  const selected = new Uint8Array(n);
  const decode = (mask: Uint8Array | undefined) =>
    mask && decodeMcpUploadPng(bytes(mask), declared).png.data;
  const choice = decode(assets.mask);
  const guard = decode(assets.protectedMask);
  if (!choice && !guard) {
    selected.fill(1);
    return { selected, selectedPixels: n, protectedPixels: 0 };
  }
  const counts = new Uint32Array(2);
  const flags = Uint8Array.of(Number(!!choice), Number(!!guard));
  if (
    rasterStage("selectionMask")?.(
      assets.width,
      choice ?? flags,
      guard ?? flags,
      flags,
      selected,
      counts,
    ) === 1
  )
    return { selected, selectedPixels: counts[0], protectedPixels: counts[1] };
  let protectedPixels = 0,
    selectedPixels = 0;
  for (let i = 0; i < n; i++) {
    if (guard?.[i * 4]) protectedPixels++;
    else if (!choice || choice[4 * i]) {
      selected[i] = 1;
      selectedPixels++;
    }
  }
  return { selected, selectedPixels, protectedPixels };
}
function bytes(value: Uint8Array): Buffer {
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

function applyPatchPixels(input: {
  rect: { x: number; y: number; w: number; h: number };
  imageData: Buffer;
  pixels: Buffer;
  mask: Uint8Array;
  before: Buffer;
  after: Buffer;
  pageMask: Uint8Array;
  width: number;
}) {
  const { rect, imageData, pixels, mask, before, after, pageMask, width } =
    input;
  const native = rasterStage("pasteBackground");
  if (native && isRasterRect(rect)) {
    const status = native(
      width,
      Uint32Array.of(rect.x, rect.y, rect.w, rect.h),
      imageData,
      pixels,
      mask,
      after,
      pageMask,
    );
    if (status === 0) throw invalidOpacity();
    if (status !== undefined) return status - 1;
  }
  let changedPixels = 0;
  for (let y = 0; y < rect.h; y++) {
    for (let x = 0; x < rect.w; x++) {
      const source = y * rect.w + x,
        target = (y + rect.y) * width + x + rect.x;
      if (!mask[source]) continue;
      if (imageData[source * 4 + 3] !== 255) throw invalidOpacity();
      pageMask[target] = 1;
      const value = pixels.subarray(source * 4, source * 4 + 4);
      if (!before.subarray(target * 4, target * 4 + 4).equals(value))
        changedPixels++;
      value.copy(after, target * 4);
    }
  }
  return changedPixels;
}

function validPatchRect(
  rect: {
    x: number;
    y: number;
    w: number;
    h: number;
  },
  width: number,
  height: number,
  incoming: PNG,
) {
  return (
    Object.values(rect).every(Number.isSafeInteger) &&
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.w === incoming.width &&
    rect.h === incoming.height &&
    rect.x + rect.w <= width &&
    rect.y + rect.h <= height
  );
}

function invalidOpacity() {
  return new McpEditError(
    "invalid_edit",
    "Selected background pixels must be opaque. Transparent lettering belongs in a lettering layer.",
  );
}

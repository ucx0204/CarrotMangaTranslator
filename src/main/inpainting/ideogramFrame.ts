import {
  tryScaledReference,
  tryScaledOutput,
} from "../runtimeSupport/nativeModelResize";
import {
  plainCropColors,
  usesBgra,
  tryEncodePaddedReference,
} from "../runtimeSupport/nativeImagePng";
import {
  tryFrameTensor,
  decodeFrameTensor,
  inspectFrame,
  tryFrameReference,
  tryFramePad,
  tryFrameGlow,
} from "../runtimeSupport/nativeModelFrame";
import { nativeImage, type NativeImage } from "electron";
import { resolveFluxProcessSize } from "./maskGeometry";
import type { readNativeCropInputs } from "./fluxCropIO";

type Crop = Awaited<ReturnType<typeof readNativeCropInputs>>;
type Size = { width: number; height: number };

const minSide = 256;
const grid = 32;
const maxSide = 6 * minSide;
const align = (n: number) => Math.max(minSide, Math.ceil(n / grid) * grid);

// Keep the native pixel grid when possible. Pad short or unaligned edges after
// fitting the content. Independent rounding of the source axes moves thin ink.
export function fitIdeogramFrame(w: number, h: number, budget: number) {
  const cap = Math.min(1024 * 768, Math.floor(budget));
  if (
    !Number.isSafeInteger(cap) ||
    cap < minSide ** 2 ||
    w < 32 ||
    h < 32 ||
    w * h > 32 * 1024 ** 2
  )
    throw new Error("Ideogram에서 처리할 수 없는 이미지 크기입니다.");
  const { width, height } = resolveFluxProcessSize(
    align(w),
    align(h),
    cap,
    grid,
  );
  const scale = Math.min(
    1,
    width / w,
    height / h,
    maxSide / Math.max(w, h),
    (Math.floor(cap / minSide / grid) * grid) / Math.max(w, h),
  );
  const content = {
    width: Math.floor(w * scale),
    height: Math.floor(h * scale),
  };
  const frame = { width: align(content.width), height: align(content.height) };
  if (
    Math.min(content.width, content.height) < 16 ||
    frame.width * frame.height > cap
  )
    throw new Error(
      "Ideogram에서 주변 그림을 판별하기에 선택 영역이 너무 좁습니다.",
    );
  const crop = {
    ...content,
    x: Math.floor((frame.width - content.width) / 2),
    y: Math.floor((frame.height - content.height) / 2),
  };
  return { frame, crop };
}

const transparentReference =
  "투명한 영역이 포함되어 원문을 안전하게 지울 수 없습니다.";
const missingReference = "원문 주변에 복원할 그림을 확인할 수 없습니다.";

function referenceBuilder(inputs: Crop) {
  const state = inspectFrame(inputs);
  if (state === "transparent") throw new Error(transparentReference);
  if (state === "missing") throw new Error(missingReference);
  return (mark: boolean) => {
    if (state === "opaque" && !mark) return inputs.source;
    const copy = state && tryFrameReference(inputs, mark);
    if (!copy) return opaqueSource(inputs, mark);
    return nativeImage.createFromBitmap(copy, {
      width: inputs.width,
      height: inputs.height,
    });
  };
}
function opaqueSource(
  { original, stencil, source, width, height }: Crop,
  mark: boolean,
) {
  let known = 0;
  let copy: Buffer | undefined;
  for (let i = 0; i < stencil.length; i++) {
    const p = i * 4;
    const alpha = original[p + 3];
    if (stencil[i]) {
      if (alpha !== 255) throw new Error(transparentReference);
      if (mark) {
        copy ??= Buffer.from(original);
        copy.writeUInt32LE(0xff00ff00, p);
      }
    } else if (alpha !== 255) {
      copy ??= Buffer.from(original);
      flattenReference(copy, p, alpha);
    } else known++;
  }
  if (known < 128 || !stencil.some(Boolean)) throw new Error(missingReference);
  return copy ? nativeImage.createFromBitmap(copy, { width, height }) : source;
}

// Chromium stores premultiplied BGRA. Flatten only the model reference.
function flattenReference(copy: Buffer, p: number, alpha: number) {
  for (let c = 0; c < 3; c++)
    copy[p + c] = Math.min(255, copy[p + c] + 255 - alpha);
  copy[p + 3] = 255;
}

function resize(image: NativeImage, { width, height }: Size) {
  const size = image.getSize();
  return size.width === width && size.height === height
    ? image
    : image.resize({ width, height, quality: "best" });
}

function encodeFrame(
  image: NativeImage,
  { frame, crop }: ReturnType<typeof fitIdeogramFrame>,
) {
  const inner = resize(image, crop);
  if (frame.width === crop.width && frame.height === crop.height)
    return inner.toPNG();
  const pixels = inner.toBitmap();
  const encoded = tryEncodePaddedReference(pixels, frame, crop);
  if (encoded) return encoded;
  const output = Buffer.alloc(frame.width * frame.height * 4);
  if (tryFramePad(pixels, output, frame.width, crop))
    return nativeImage.createFromBitmap(output, frame).toPNG();
  for (let y = 0; y < frame.height; y++) {
    const row = Math.max(0, Math.min(crop.height - 1, y - crop.y)) * crop.width;
    for (let x = 0; x < frame.width; x++) {
      const col = Math.max(0, Math.min(crop.width - 1, x - crop.x));
      output.writeUInt32LE(
        pixels.readUInt32LE(4 * (row + col)),
        4 * (y * frame.width + x),
      );
    }
  }
  return nativeImage.createFromBitmap(output, frame).toPNG();
}

// Padding already discards source metadata. An unpadded profile must go
// through Electron's PNG colour conversion, including under the native lease.
function directFrames(
  sources: NativeImage[],
  geometry: ReturnType<typeof fitIdeogramFrame>,
) {
  if (!usesBgra()) return;
  const { frame, crop } = geometry;
  const unpadded = frame.width === crop.width && frame.height === crop.height;
  const refs: Buffer[] = [];
  for (const source of sources) {
    const scaled = tryScaledReference(source, geometry, 3);
    if (scaled) {
      if (unpadded && !plainCropColors(source)) return;
      refs.push(scaled);
      continue;
    }
    const inner = resize(source, crop);
    if (unpadded && !plainCropColors(inner)) return;
    const pixels = tryFrameTensor(inner.toBitmap(), geometry);
    if (!pixels) return;
    refs.push(pixels);
  }
  return refs;
}

export function prepareIdeogramFrame(
  inputs: Crop,
  budget: number,
  guide: boolean,
  format?: "rgb24",
) {
  const geometry = fitIdeogramFrame(inputs.width, inputs.height, budget);
  const { frame, crop } = geometry;
  const source = referenceBuilder(inputs);
  const sources = [source(false)];
  if (guide) sources.push(source(true));
  const rgb = format === "rgb24" ? directFrames(sources, geometry) : undefined;
  const refs = rgb ?? sources.map((image) => encodeFrame(image, geometry));
  return {
    ...frame,
    refs,
    transport: rgb ? format : undefined,
    decode(resultBytes: Buffer) {
      if (rgb) {
        const scaled = tryScaledOutput(resultBytes, geometry, inputs);
        if (scaled && scaled.length === inputs.original.length) return scaled;
        const local = decodeFrameTensor(resultBytes, geometry);
        if (inputs.width === crop.width && inputs.height === crop.height)
          return local;
        const restored = resize(
          nativeImage.createFromBitmap(local, {
            width: crop.width,
            height: crop.height,
          }),
          inputs,
        ).toBitmap();
        if (restored.length !== inputs.original.length)
          throw new Error("Ideogram 출력 크기가 원본과 일치하지 않습니다.");
        return restored;
      }
      const result = nativeImage.createFromBuffer(resultBytes);
      const size = result.getSize();
      if (
        result.isEmpty() ||
        size.width !== frame.width ||
        size.height !== frame.height
      )
        throw new Error("Ideogram에서 반환한 그림의 크기가 올바르지 않습니다.");
      const bitmap = resize(result.crop(crop), inputs).toBitmap();
      if (bitmap.length !== inputs.original.length)
        throw new Error("Ideogram 출력 크기가 원본과 일치하지 않습니다.");
      return bitmap;
    },
  };
}

// The bright type and its solid colour panel can occupy very different
// widths. Give both equal weight when locating the centre of the printed row.
function glowCentre(
  { width, height, original, stencil }: Crop,
  inkHeight: number,
) {
  let pale = 0,
    colour = 0,
    area = 0;
  let top = height,
    end = -1,
    panelTop = height,
    panelEnd = -1;
  for (let i = 0; i < stencil.length; i++) {
    if (!stencil[i]) continue;
    area++;
    const p = 4 * i,
      y = Math.floor(i / width);
    const low = Math.min(original[p], original[p + 1], original[p + 2]);
    const high = Math.max(original[p], original[p + 1], original[p + 2]);
    if (low >= 160) {
      pale++;
      top = Math.min(top, y);
      end = y;
    }
    if (low < 92 && high > 210) {
      colour++;
      panelTop = Math.min(panelTop, y);
      panelEnd = y;
    }
  }
  if (pale < 0.04 * area || colour < 0.1 * area) return;
  if (Math.min(end - top, panelEnd - panelTop) < 0.55 * inkHeight) return;
  return (top + end + panelTop + panelEnd + 2) / 4;
}

function glowWindow(inputs: Crop, budget: number) {
  const { inkBounds: b, width, height } = inputs;
  const rows = height - grid / 2;
  if (
    !b ||
    rows % grid ||
    width % grid ||
    rows < minSide ||
    width < rows ||
    width > maxSide ||
    width * rows > budget
  )
    return;
  const native = tryFrameGlow(inputs, b.h);
  const centre = native === undefined ? glowCentre(inputs, b.h) : native;
  if (centre == null) return;
  const preferred = Math.round(centre - rows / 2);
  const top = Math.max(0, Math.min(height - rows, preferred));
  if (
    Math.abs(preferred - top) > 0.02 * b.h ||
    Math.min(b.y - top, top + rows - b.y - b.h) < 3 * grid
  )
    return;
  return { top, rows, inkBounds: { ...b, y: b.y - top } };
}

/** For a measured glow on dark stock, avoid padding a half-grid margin.
 * Only unused context may be trimmed. Put the response back on the original
 * pixel grid before colour calibration and verification. */
export function prepareIdeogramGlowFrame(
  inputs: Crop,
  budget: number,
  format?: "rgb24",
) {
  const window = glowWindow(inputs, budget);
  if (!window) return prepareIdeogramFrame(inputs, budget, false, format);
  const { top, rows, inkBounds } = window;
  const { width, original, stencil, source } = inputs;
  const first = top * width,
    last = first + rows * width;
  const frame = prepareIdeogramFrame(
    {
      width,
      height: rows,
      inkBounds,
      source: source.crop({ x: 0, y: top, width, height: rows }),
      original: original.subarray(first * 4, last * 4),
      stencil: stencil.subarray(first, last),
    },
    budget,
    false,
    format,
  );
  return {
    ...frame,
    decode(resultBytes: Buffer) {
      const pixels = Buffer.from(original);
      frame.decode(resultBytes).copy(pixels, first * 4);
      return pixels;
    },
  };
}

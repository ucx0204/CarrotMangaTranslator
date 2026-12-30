// Stable entry points shared with ABI 7 and 8.
export type NativeRasterBase = {
  chapterBlocks?: (
    source: Uint8Array,
    bytes: number,
    slots: Uint32Array,
    capacity: number,
  ) => number;
  bytePlanes: (
    source: Uint8Array,
    output: Uint8Array,
    bytes: number,
    inverse: number,
  ) => number;
  letteringGray: (
    source: Uint8Array,
    bytes: number,
    stride: number,
    width: number,
    output: Uint8Array,
    pixels: number,
  ) => number;
  patternSamples: (
    source: Uint8Array,
    bytes: number,
    stride: number,
    width: number,
    step: number,
    grid: Float32Array,
    pixels: number,
    samples: Float64Array,
    count: number,
    histogram: Uint32Array,
    bins: number,
  ) => number;
  patternInk: (
    source: Uint8Array,
    bytes: number,
    stride: number,
    width: number,
    grid: Float32Array,
    mask: Uint8Array,
    pixels: number,
    limits: Float64Array,
    size: number,
  ) => number;
  colorScanlines: (
    source: Uint8Array,
    sourceLength: number,
    output: Uint8Array,
    outputLength: number,
    width: number,
    channels: number,
  ) => number;
  rgbaScanlines: (
    source: Uint8Array,
    sourceLength: number,
    output: Uint8Array,
    outputLength: number,
    width: number,
  ) => number;
  scanlines: (
    source: Uint8Array,
    sourceLength: number,
    output: Uint8Array,
    outputLength: number,
    width: number,
    decode: number,
  ) => number;
  distance: (
    mask: Uint8Array,
    target: Uint16Array,
    length: number,
    width: number,
    inverse: number,
  ) => number;
  maskDistance: (
    mask: Uint8Array,
    target: Float32Array,
    length: number,
    width: number,
  ) => number;
  disk: (
    mask: Uint8Array,
    target: Uint8Array,
    length: number,
    width: number,
    radius: number,
  ) => number;
  difference: (
    before: Uint8Array,
    after: Uint8Array,
    target: Uint8Array,
    length: number,
  ) => number;
};

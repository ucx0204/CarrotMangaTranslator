// Optional on the ABI 7/8 runtimes kept by already open workers.
export type NativeRasterExtended = {
  balloonMask?: (
    mask: Uint8Array,
    output: Uint8Array,
    pixels: number,
    width: number,
    erosion: number,
  ) => number;
  balloonDistances?: (
    mask: Uint8Array,
    output: Float32Array,
    pixels: number,
    width: number,
  ) => number;
  fontCore?: (
    page: Uint8Array,
    bytes: number,
    stride: number,
    width: number,
    output: Uint8Array,
    pixels: number,
    counts: Uint32Array,
    size: number,
  ) => number;
  fontForeground?: (
    rgb: Uint8Array,
    bytes: number,
    width: number,
    output: Uint8Array,
    pixels: number,
  ) => number;
  fontView?: (
    rgb: Uint8Array,
    bytes: number,
    width: number,
    plan: Float64Array,
    count: number,
    output: Float32Array,
    values: number,
  ) => number;
  fontInk?: (
    rgb: Uint8Array,
    bytes: number,
    width: number,
    mode: number,
    gray: Uint8Array,
    labels: Int32Array,
    pixels: number,
    parts: Uint32Array,
    count: number,
  ) => number;
  fontMorphology?: (
    rgb: Uint8Array,
    bytes: number,
    width: number,
    summary: Float64Array,
    count: number,
  ) => number;
  detectorInput?: (
    page: Uint8Array,
    bytes: number,
    output: Float32Array,
    values: number,
    plan: Uint32Array,
    count: number,
    first: number,
    end: number,
  ) => number;
  blendPatch?: (
    bitmap: Uint8Array,
    bytes: number,
    generated: Uint8Array,
    size: number,
    mask: Uint8Array,
    pixels: number,
    allowed: Uint8Array | null,
    limit: number,
    plan: Uint32Array,
    count: number,
  ) => number;
  square?: (
    mask: Uint8Array,
    output: Uint8Array,
    pixels: number,
    width: number,
    radius: number,
  ) => number;
  alphaPlan?: (
    width: number,
    height: number,
    frames: Uint32Array,
    count: number,
    rows: Uint32Array,
    size: number,
  ) => number;
  alphaLayer?: (
    plan: Uint32Array,
    count: number,
    rows: Uint32Array,
    size: number,
    weights: Float32Array,
    slots: number,
    core: Uint8Array,
    pixels: number,
    allowed: Uint8Array | null,
    region: number,
    mask: Uint8Array | null,
    page: number,
  ) => number;
  blendSparse?: (
    bitmap: Uint8Array,
    generated: Uint8Array,
    bytes: number,
    width: number,
    rows: Uint32Array,
    size: number,
    weights: Float32Array,
    slots: number,
    mask: Uint8Array | null,
    pixels: number,
  ) => number;
  blendBinary?: (
    bitmap: Uint8Array,
    generated: Uint8Array,
    bytes: number,
    mask: Uint8Array,
    pixels: number,
  ) => number;
  projectMask?: (
    source: Uint8Array,
    pixels: number,
    output: Uint8Array,
    size: number,
    frames: Uint32Array,
    count: number,
  ) => number;
  maskBounds?: (
    source: Uint8Array,
    pixels: number,
    width: number,
    frame: Uint32Array,
    count: number,
  ) => number;
  instanceMask?: (
    logits: Float32Array,
    values: number,
    output: Uint8Array,
    size: number,
    params: Uint32Array,
    count: number,
  ) => number;
  printedPigment?: (
    tone: Uint8Array,
    pixels: number,
    width: number,
    output: Uint8Array,
  ) => number;
  fitPaper?: (
    page: Uint8Array,
    bytes: number,
    stride: number,
    width: number,
    x: number,
    y: number,
    w: number,
    h: number,
    output: Uint8Array,
    length: number,
    errors: Uint8Array,
    pixels: number,
    summary: Float64Array,
    count: number,
  ) => number;
  maskComponents?: (
    mask: Uint8Array,
    pixels: number,
    width: number,
    neighbors: number,
    minimum: number,
    words: Uint32Array,
    capacity: number,
  ) => number;
  printedGlyphs?: (
    page: Uint8Array,
    bytes: number,
    stride: number,
    width: number,
    selection: Uint8Array,
    pixels: number,
    margin: number,
    words: Uint32Array,
    capacity: number,
  ) => number;
};

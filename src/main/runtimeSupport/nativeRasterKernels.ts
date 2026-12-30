// Fixed-width parameters for the raster CPU kernels. Optional for older hosts.
export type NativeRasterKernels = {
  fitRegistration?: (
    source: Float32Array,
    other: Float32Array,
    n: number,
    width: number,
    rect: Uint32Array,
    words: number,
    mask: Uint8Array | null,
    pixels: number,
    fit: Float64Array,
    size: number,
  ) => number;
  compositeRegistered?: (
    base: Uint8Array,
    bytes: number,
    source: Uint8Array,
    size: number,
    rect: Uint32Array,
    words: number,
    warp: Float64Array,
    values: number,
    mask: Uint8Array | null,
    n: number,
    alpha: Float64Array | null,
    count: number,
  ) => number;
  ownershipField?: (
    logits: Float32Array,
    n: number,
    width: number,
    plan: Float64Array,
    count: number,
    costs: Float32Array,
    distances: Float64Array,
    size: number,
  ) => number;
  partitionMask?: (
    mask: Uint8Array,
    dest: Uint8Array,
    n: number,
    width: number,
    plan: Float64Array,
    count: number,
    costs: Float32Array | null,
    grid: number,
    fields: Float64Array | null,
    size: number,
  ) => number;
  layoutMask?: (
    src: Float32Array,
    values: number,
    side: number,
    x: number,
    y: number,
    out: Float32Array,
    n: number,
  ) => number;
  clipLogits?: (
    src: Float32Array,
    n: number,
    width: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ) => number;
  claimLogits?: (src: Float32Array, owners: Uint8Array, n: number) => number;
  mergeLogits?: (src: Float32Array, more: Float32Array, n: number) => number;
  losslessCut?: (
    left: Uint8Array,
    right: Uint8Array,
    guard: Uint8Array,
    n: number,
    geometry: Float64Array,
    count: number,
    dest: Float64Array,
    values: number,
  ) => number;
  detectionMask?: (
    logits: Float32Array,
    mask: Uint8Array,
    n: number,
    w: number,
    tail: number,
    gain: number,
    stats: Uint32Array,
    count: number,
  ) => number;
  maskProfile?: (
    src: Uint8Array,
    n: number,
    width: number,
    out: Float64Array,
    count: number,
  ) => number;
  maskIntersection?: (a: Uint8Array, b: Uint8Array, n: number) => number;
  maskUnion?: (src: Uint8Array, out: Uint8Array, n: number) => number;
  expressionCells?: (
    src: Int32Array,
    n: number,
    width: number,
    parts: Uint32Array,
    count: number,
    out: Float32Array,
    values: number,
  ) => number;
  textureCells?: (
    src: Uint8Array,
    n: number,
    width: number,
    dark: number,
    parts: Uint32Array,
    count: number,
    out: Float32Array,
    values: number,
  ) => number;
  alignInk?: (
    guide: Uint8Array,
    layer: Uint8Array,
    bytes: number,
    width: number,
    contrast: number,
  ) => number;
  growAlpha?: (
    source: Uint8Array,
    target: Uint8Array,
    n: number,
    width: number,
    radius: number,
  ) => number;
  followInk?: (
    guide: Uint8Array,
    ink: Uint8Array,
    out: Uint8Array,
    n: number,
    width: number,
    stroke: number,
  ) => number;
  glyphSupport?: (
    page: Uint8Array,
    bytes: number,
    width: number,
    geometry: Float64Array,
    count: number,
    out: Float32Array,
    values: number,
  ) => number;
  balloonFlood?: (
    source: Uint8Array,
    bytes: number,
    stride: number,
    frame: Uint32Array,
    words: number,
    request: Float64Array,
    count: number,
    output: Uint8Array,
    pixels: number,
    stats: Float64Array,
    size: number,
  ) => number;
  poissonPlan?: (
    positions: Int32Array,
    n: number,
    width: number,
    plan: Int32Array,
    words: number,
  ) => number;
  poissonStep?: (
    plan: Int32Array,
    words: number,
    values: Float32Array,
    rhs: Float32Array,
    n: number,
  ) => number;
  printedKeyline?: (
    instance: Uint8Array,
    tone: Float32Array,
    output: Uint8Array,
    pixels: number,
    width: number,
    sound: number,
  ) => number;
  flatDialogue?: (
    page: Uint8Array,
    bytes: number,
    plan: Uint32Array,
    count: number,
    mask: Uint8Array,
    pixels: number,
    color: Uint8Array,
    channels: number,
  ) => number;
};

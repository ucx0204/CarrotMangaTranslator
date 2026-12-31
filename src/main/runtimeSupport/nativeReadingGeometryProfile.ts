import {
  MAX_BUBBLE_LAYOUT_REGIONS,
  MAX_BUBBLE_REGION_SPANS,
  type BubbleLayout,
  type BubbleShapeRegion,
  type BubbleShapeSpan,
} from "../../shared/bubbleLayout";
import { acquireRaster } from "./nativeRasterBinding";

// A synchronous call consumes both buffers before returning JS objects.
// One full region fits here. Allocate a larger pair only for long lobes.
const capacity = 4 + 1 + 4 * MAX_BUBBLE_REGION_SPANS;
const inputBuffer = new Float64Array(capacity);
const outputBuffer = new Float64Array(capacity);

// Each region has its own centre and its own ordered safe spans. Keep the
// region counts together so the native pass can return one shared crop.
function packSpans(layout: BubbleLayout, ratio: number, epsilon: number) {
  const n = layout.regions.length;
  if (!n || n > MAX_BUBBLE_LAYOUT_REGIONS) return;
  let total = 0;
  for (const { spans } of layout.regions) {
    if (!spans.length || spans.length > MAX_BUBBLE_REGION_SPANS) return;
    total += spans.length;
  }
  const size = 2 + n + total * 4;
  const input =
    size <= capacity ? inputBuffer.subarray(0, size) : new Float64Array(size);
  input[0] = ratio;
  input[1] = epsilon;
  let offset = 2 + n;
  for (let i = 0; i < n; i++) {
    const { spans } = layout.regions[i];
    input[2 + i] = spans.length;
    for (const span of spans) {
      input[offset++] = span.blockStart;
      input[offset++] = span.blockEnd;
      input[offset++] = span.inlineStart;
      input[offset++] = span.inlineEnd;
    }
  }
  return input;
}

function readRegions(
  layout: BubbleLayout,
  output: Float64Array,
  count: number,
) {
  const regions: BubbleShapeRegion[] = [];
  const n = layout.regions.length;
  let offset = 4 + n;
  for (let i = 0; i < n; i++) {
    const size = output[4 + i];
    if (
      !Number.isInteger(size) ||
      size < 0 ||
      size > layout.regions[i].spans.length
    )
      return;
    if (!size) continue;
    const spans = new Array<BubbleShapeSpan>(size);
    for (let j = 0; j < size; j++) {
      spans[j] = {
        blockStart: output[offset++],
        blockEnd: output[offset++],
        inlineStart: output[offset++],
        inlineEnd: output[offset++],
      };
    }
    regions.push({ spans });
  }
  if (offset !== 4 + n + 4 * count) return;
  return regions;
}

export function tryBubblePadding(
  layout: BubbleLayout,
  ratio: number,
  epsilon: number,
) {
  const pad = acquireRaster()?.bubblePadding;
  if (!pad) return;
  const input = packSpans(layout, ratio, epsilon);
  if (!input) return;
  const n = layout.regions.length;
  const size = input.length + 2;
  const output =
    size <= capacity ? outputBuffer.subarray(0, size) : new Float64Array(size);
  output.fill(0, 0, 4 + n);
  const count = pad(n, input, output);
  if (count === undefined || count * 4 + 4 + n > output.length) return;
  if (!count) return null;
  const regions = readRegions(layout, output, count);
  if (!regions) return;
  return {
    bubbleLayout: { ...layout, regions },
    envelope: {
      blockStart: output[0],
      blockEnd: output[1],
      inlineStart: output[2],
      inlineEnd: output[3],
    },
  };
}

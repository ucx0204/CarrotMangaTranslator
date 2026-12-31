import type { FluxWorkerRequest } from "../../src/main/inpainting/fluxWorkerTypes";
import { readingEvidence } from "../../src/main/inpainting/ideogramReadingProof";
export function printedCrop() {
  const width = 160,
    height = 128,
    n = width * height;
  const stencil = new Uint8Array(n).fill(1),
    original = Buffer.alloc(4 * n, 255);
  const req: FluxWorkerRequest = {
    input: "",
    mask: "",
    output: "",
    maxPixels: 768 * 448,
    maskPadding: 0,
    steps: 12,
    strength: 1,
    compositeOwnership: stencil.slice(),
    verifyDialogue: true,
    illustratedTitle: "caption",
  };
  for (let k = 0; k < 8; k++) {
    const start = 10 + 18 * k;
    for (let y = 46; y < 62; y++)
      for (let x = start; x < start + 10; x++) {
        const p = (y * width + x) * 4;
        original.fill(20, p, p + 3);
      }
  }
  const crop = { width, height, stencil, original };
  function check(retain: number, overrides: Partial<FluxWorkerRequest> = {}) {
    const restored = Buffer.from(original);
    for (let y = 0; y < height; y++)
      restored.fill(
        255,
        (y * width + 8 + 18 * retain) * 4,
        (y + 1) * width * 4,
      );
    return readingEvidence({ ...req, ...overrides }, crop, restored);
  }
  return { crop, req, check };
}

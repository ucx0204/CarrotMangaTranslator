import { readRgbaPng, writeRgbaPng } from "../runtimeSupport/rasterPng";
import { rasterStage } from "../runtimeSupport/nativeRaster";
import type { PNG } from "pngjs";

/** Keep alpha and empty pixels unchanged while switching the lettering palette. */
export function invertLetteringRgb(image: PNG): void {
  if (rasterStage("invertLetters")?.(image.width, image.data) === 1) return;
  for (let offset = 0; offset < image.data.length; offset += 4) {
    if (image.data[offset + 3] === 0) continue;
    for (let channel = 0; channel < 3; channel++)
      image.data[offset + channel] = 255 - image.data[offset + channel];
  }
}

export function invertedLetteringReference(dataUrl: string): string {
  const image = readRgbaPng(Buffer.from(dataUrl.split(",")[1], "base64"));
  invertLetteringRgb(image);
  return `data:image/png;base64,${writeRgbaPng(image).toString("base64")}`;
}

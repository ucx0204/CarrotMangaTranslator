import type { InpaintingWindowMask } from "./inpaintingEngine";

/** The detector gates need only a lower bound on ink area. Each nonzero
 * byte counts once, even in a mask with non-binary confidence values. */
export function hasDetectedLettering(
  { bounds: { w, h }, data }: InpaintingWindowMask,
  style: "brush" | "display",
) {
  if (style === "brush") {
    if (Math.min(w, h) < 95 || Math.max(w, h) < 145 || w * h > 600_000)
      return false;
  } else if (w * h < 9_000) return false;
  let remaining = style === "brush" ? 5_000 : 4_300;
  for (let i = 0; i < data.length; i++)
    if (data[i] && --remaining === 0) return true;
  return false;
}

/** Version only the pages affected by strip detection, including cached empty pages. */
export function verticalStripRevision(width: number, height: number) {
  // A page needs both substantial shrinkage on the 1920 canvas and an
  // unusually narrow text scale. Ordinary pages and spreads stay single-pass.
  return width > 0 && height > 3840 && height > 5 * width
    ? "vertical-strip-v1"
    : undefined;
}

import type { PixelRect } from "../../shared/region";

export type BackgroundGlyph = PixelRect & {
  /** Direction of the crossbar in radians, then the stem shear dx/dy. */
  angle: number;
  slant: number;
  visible: number;
  stroke: number;
  paper: number;
};

export type BackgroundSound = {
  /** Original lettering and antialiased fringe, one byte per pixel (0/1). */
  ink: Uint8Array;
  /** Exposed background, including ink. Excludes the art in front of it. */
  open: Uint8Array;
  /** Cell positions are relative to the top left of the selected frame. */
  glyphs: BackgroundGlyph[];
  /** Open paper includes vertical speed lines crossing the letters. */
  speedLines?: true;
};

export type DetectBackgroundSound = (
  source: { width: number; height: number; data: Uint8Array },
  frame: PixelRect,
  protectedRects?: readonly PixelRect[],
) => BackgroundSound | undefined;

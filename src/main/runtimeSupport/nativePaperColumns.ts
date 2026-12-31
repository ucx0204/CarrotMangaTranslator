import type { PixelRect } from "../../shared/region";
import { paperRepair } from "./nativePaper";

type Mask = { bounds: PixelRect; data: Uint8Array };
type BalloonPrint = {
  o: { bitmap: Buffer; width: number };
  bounds: PixelRect;
  word: PixelRect;
  print: Mask;
  owner: Mask;
  em: number;
};

const columns = { shared: 1, dense: 2, ellipsis: 3 };

export function tryClippedBalloon(
  { o, bounds, word, print, owner, em }: BalloonPrint,
  column?: { balloon: Mask; kind: keyof typeof columns },
) {
  const stage = paperRepair(
    "clippedBalloon",
    bounds,
    word,
    print.bounds,
    owner.bounds,
    ...(column ? [column.balloon.bounds] : []),
  );
  const n = bounds.w * bounds.h;
  if (!stage || n > 260_000) return;
  const data = new Uint8Array(n);
  const mode = column ? columns[column.kind] : 0;
  const status = stage.apply(
    o.width,
    o.bitmap,
    print.data,
    owner.data,
    column?.balloon.data ?? owner.data,
    Uint32Array.of(mode, ...stage.layout),
    Float64Array.of(em),
    data,
  );
  if (status === 0) return null;
  if (status === 1)
    return { bounds, data, pixels: Uint8Array.of(255, 255, 255) };
}

export function tryCaptionEnd(
  bitmap: Buffer,
  width: number,
  bounds: PixelRect,
  model: Mask,
  allowed: Mask,
  current: Mask,
  em: number,
  edge: number,
) {
  const stage = paperRepair(
    "captionEnd",
    bounds,
    model.bounds,
    allowed.bounds,
    current.bounds,
  );
  const n = bounds.w * bounds.h;
  if (!stage || n > 512 * 1024) return;
  const data = new Uint8Array(n);
  const status = stage.apply(
    width,
    bitmap,
    model.data,
    allowed.data,
    current.data,
    stage.layout,
    Float64Array.of(em, edge),
    data,
  );
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}

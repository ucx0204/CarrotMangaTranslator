import { printMaskGrid } from "./qwenPrintedPigment";
type Grid = ReturnType<typeof printMaskGrid>;
export type Part = ReturnType<Grid["components"]>[number];
export type Field = {
  w: number;
  h: number;
  gray: Uint8Array;
  protected: Uint8Array;
  grid: Grid;
};

export function soundField(w: number, h: number, gray: Uint8Array): Field {
  return {
    w,
    h,
    gray,
    grid: printMaskGrid(w, h),
    protected: new Uint8Array(w * h),
  };
}
export function visit(part: Part, w: number, apply: (i: number) => void) {
  const { rect: r, data } = part;
  for (let j = 0; j < data.length; j++)
    if (data[j]) apply((r.y + Math.floor(j / r.w)) * w + r.x + (j % r.w));
}
export function spread(f: Field, mask: Uint8Array, r: number) {
  const d = f.grid.distance(mask),
    out = new Uint8Array(mask.length);
  for (let i = 0; i < out.length; i++) out[i] = Number(d[i] <= r);
  return out;
}
export function shrink(f: Field, mask: Uint8Array, r: number) {
  const above = mask.map((a) => 1 - a);
  const d = f.grid.distance(above);
  for (let i = 0; i < above.length; i++) above[i] = Number(d[i] > r);
  return above;
}

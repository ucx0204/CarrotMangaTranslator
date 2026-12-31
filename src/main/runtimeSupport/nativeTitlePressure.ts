import type { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
import { letterArtStage } from "./nativeLettering";

export function tryTitleSpread(
  mask: Uint8Array,
  width: number,
  depths: number[],
  edge: number,
  grow: boolean,
  step: number,
) {
  const press = letterArtStage("titleSpread");
  if (!press || Buffer.isBuffer(mask) || depths.length !== 2) return;
  const spec = Float64Array.of(...depths, edge, Number(grow), step);
  const next = new Uint8Array(mask.length);
  if (press(width, mask, spec, next) === 1) return next;
}

export function tryTitleIntegrity(
  before: Uint8Array,
  after: Uint8Array,
  width: number,
) {
  const status = letterArtStage("titleIntegrity")?.(width, before, after);
  if (status !== undefined) return status === 1;
}

export function tryEaseWeight(
  mask: Uint8Array,
  width: number,
  area: BBox,
  prior?: number,
) {
  const ease = letterArtStage("easeWeight");
  if (!ease || Buffer.isBuffer(mask)) return;
  const spec = Float64Array.of(area.w, area.h, prior ?? 0);
  const result = new Float64Array(1);
  const status = ease(width, spec, mask, result);
  if (status === 1) return result[0];
  if (status === 0) return null;
}

export function tryTitleCrossbars(
  sheet: PNG,
  { x, y, w, h }: BBox,
  depth: number,
  side: number,
) {
  const press = letterArtStage("titleCrossbars", sheet);
  if (!press) return false;
  const box = [x, y, w, h];
  if (!box.every((v) => Number.isInteger(v) && v >= 0 && v <= 65535))
    return false;
  const rect = Uint32Array.from(box);
  const spec = Float64Array.of(depth, side);
  // Both an accepted change and a topology veto complete this glyph.
  return press(sheet.width, rect, spec, sheet.data) !== undefined;
}

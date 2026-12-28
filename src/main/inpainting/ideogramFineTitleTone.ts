import type { ManualSoundEdit } from "./ideogramManualColumn";
import type { SoundWindows } from "./ideogramSideCaption";
import { nativeInkSampler } from "./ideogramSoundTip";
import { screenLuma } from "./ideogramScreen";
import { MAX_EDGE_TONE_PIXELS } from "./inpaintEdgeTone";
import {
  createPoissonDomain,
  solvePoissonChannel,
  PoissonConvergenceError,
} from "./retouchPoisson";

type Edit = ManualSoundEdit & { options: { signal?: AbortSignal } };
type Field = NonNullable<ReturnType<typeof field>>;
type Bank = NonNullable<ReturnType<typeof bank>>;

function field(edit: Edit, c: SoundWindows, pixels: Buffer) {
  const {
    working: { width: w, height: h, bitmap: source },
  } = edit;
  const { bounds: b, data } = c.inpaintCompositeMasks[0],
    hard = c.inpaintWindowConstraints[0];
  if (!hard || !b.x || !b.y || b.x + b.w >= w || b.y + b.h >= h) return;
  const allowed = nativeInkSampler(hard);
  const keys: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = b.x + (i % b.w),
      y = b.y + Math.floor(i / b.w),
      p = y * w + x;
    if (!c.pageMask[p] || !allowed(x, y)) continue;
    if (screenLuma(pixels, 4 * p) < 160 || keys.length === MAX_EDGE_TONE_PIXELS)
      return;
    keys.push(p);
  }
  return { source, pixels, active: Int32Array.from(keys), w, mask: c.pageMask };
}
// Only the final, approved pixels remain here. The original sky just
// outside that raster is known even where a white halo reaches saturation.
function bank({ source, pixels, active, w, mask }: Field) {
  const steps = [1, -1, w, -w];
  const samples = new Map<number, number[]>();
  const edges: [number, number][] = [];
  for (const [index, i] of active.entries()) {
    for (const step of steps) {
      const j = i + step;
      if (
        mask[j] ||
        source[4 * j + 3] !== 255 ||
        screenLuma(source, 4 * j) < 184
      )
        continue;
      const row = samples.get(j) ?? [0, 0, 0, 0];
      for (let k = 0; k < 3; k++)
        row[k] += source[4 * j + k] - pixels[4 * i + k];
      row[3]++;
      samples.set(j, row);
      edges.push([index, j]);
    }
  }
  if (samples.size >= 64) return { samples, edges };
}
function quality(f: Field, { edges }: Bank, patch?: Uint8ClampedArray) {
  let total = 0,
    visible = 0,
    strong = 0;
  for (const [index, position] of edges) {
    const src = patch ?? f.pixels,
      p = patch ? 3 * index : 4 * f.active[index],
      q = 4 * position;
    const delta = Math.max(
      Math.abs(src[p] - f.source[q]),
      Math.abs(src[p + 1] - f.source[q + 1]),
      Math.abs(src[p + 2] - f.source[q + 2]),
    );
    total += delta;
    if (delta >= 8) visible++;
    if (delta >= 15) strong++;
  }
  return { total, visible, strong };
}

// Propagate just the edge colour discrepancy. Gradients and texture
// predicted within the covered area survive the correction.
function correct(f: Field, { samples }: Bank, signal?: AbortSignal) {
  const { active, w, pixels } = f;
  const domain = createPoissonDomain(active, w);
  const out = new Uint8ClampedArray(3 * active.length);
  const check = () => signal?.throwIfAborted();
  for (let k = 0; k < 3; k++) {
    const shifts = solvePoissonChannel(
      domain,
      (p) => {
        const row = samples.get(p);
        return row ? Math.min(64, Math.max(-64, row[k] / row[3])) / 255 : 0;
      },
      check,
    );
    for (let i = 0; i < active.length; i++)
      out[3 * i + k] = pixels[4 * active[i] + k] + 255 * shifts[i];
  }
  return out;
}
export function matchFineTitleTone(
  edit: Edit,
  c: SoundWindows,
  pixels: Buffer,
) {
  const { signal } = edit.options;
  signal?.throwIfAborted();
  const f = field(edit, c, pixels),
    rim = f && bank(f);
  if (!f || !rim) return false;
  const before = quality(f, rim);
  if (before.visible < 0.04 * rim.edges.length) return false;
  try {
    const patch = correct(f, rim, signal);
    const after = quality(f, rim, patch);
    if (
      after.visible > 0.8 * before.visible ||
      after.strong > before.strong ||
      after.total > 0.85 * before.total
    )
      return false;
    for (let i = 0; i < f.active.length; i++)
      pixels.set(patch.subarray(3 * i, 3 * i + 3), 4 * f.active[i]);
    return true;
  } catch (error) {
    if (!(error instanceof PoissonConvergenceError)) throw error;
    return false;
  }
}

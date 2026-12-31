//! Two-scale repair verification. Keep only the vertical sums for one
//! row of windows instead of a full f64 summed-area image per channel.
use crate::{
    Rect,
    ocr::shape,
    patch::distance_field,
    rgba::{Image, Pixel},
};

const MAX_AREA: usize = 4_000_000;

// Each channel of a 7x7 window sums to at most 12,495. Subtract a
// departing row or column before adding the next, so the three 16-bit
// lanes cannot borrow or carry. Alpha is not part of the tone comparison.
fn rgb([r, g, b, _]: Pixel) -> u64 {
    u64::from(r) | (u64::from(g) << 16) | (u64::from(b) << 32)
}
fn delta([a, b]: [u64; 2], area: usize) -> f32 {
    if a == b {
        return 0.;
    }
    let mut diff = 0f32;
    for shift in [0, 16, 32] {
        // The host stores each mean in Float32 before taking a difference.
        let mean = |v: u64| (f64::from((v >> shift) as u16) / area as f64) as f32;
        diff = diff.max((mean(a) - mean(b)).abs());
    }
    diff
}

struct Pair<'a> {
    source: Image<'a>,
    repaired: Image<'a>,
    permission: &'a [u8],
    step: usize,
}
impl Pair<'_> {
    fn update<const ADD: bool>(&self, y: usize, sums: &mut [[u64; 2]]) {
        let start = y * self.source.width;
        for ((sum, &before), &after) in sums
            .iter_mut()
            .zip(&self.source.pixels[start..])
            .zip(&self.repaired.pixels[start..])
        {
            if ADD {
                sum[0] += rgb(before);
                sum[1] += rgb(after);
            } else {
                sum[0] -= rgb(before);
                sum[1] -= rgb(after);
            }
        }
    }
    fn differences<const R: usize>(&self) -> Vec<f32> {
        let Image { width, height, .. } = self.source;
        let mut values = vec![0.; self.permission.len()];
        let mut columns = vec![[0u64; 2]; width];
        for y in 0..R.min(height) {
            self.update::<true>(y, &mut columns);
        }
        for (y, row) in values.chunks_exact_mut(width).enumerate() {
            if y > R {
                self.update::<false>(y - R - 1, &mut columns);
            }
            if y + R < height {
                self.update::<true>(y + R, &mut columns);
            }
            let rows = (y + R + 1).min(height) - y.saturating_sub(R);
            let mut sum = [0u64; 2];
            for col in columns.iter().take(R) {
                sum[0] += col[0];
                sum[1] += col[1];
            }
            for (x, v) in row.iter_mut().enumerate() {
                if x > R {
                    let col = columns[x - R - 1];
                    sum[0] -= col[0];
                    sum[1] -= col[1];
                }
                if x + R < width {
                    let col = columns[x + R];
                    sum[0] += col[0];
                    sum[1] += col[1];
                }
                let at = y * width + x;
                // Outside the edit only the host's calibration samples
                // contribute to the result. Keep the full raster phase.
                if self.permission[at] != 0 || at.is_multiple_of(self.step) {
                    let span = (x + R + 1).min(width) - x.saturating_sub(R);
                    *v = delta(sum, rows * span);
                }
            }
        }
        values
    }
    fn threshold(&self, values: &[f32], floor: f64) -> f64 {
        let mut noise = Vec::with_capacity(values.len().div_ceil(self.step));
        for i in (0..values.len()).step_by(self.step) {
            if self.permission[i] == 0 {
                noise.push(values[i]);
            }
        }
        let n = noise.len();
        if n < 32 {
            return floor;
        }
        let (low, upper, _) = noise.select_nth_unstable_by(n * 3 / 4, f32::total_cmp);
        let median = f64::from(*low.select_nth_unstable_by(n / 2, f32::total_cmp).1);
        floor.max(median + 3. * (f64::from(*upper) - median))
    }
}

// One zero byte denotes the absence of a painted core.
fn painted(mark: &[u8], n: usize) -> Option<Option<&[u8]>> {
    if mark.len() == n {
        Some(Some(mark))
    } else if mark == [0] {
        Some(None)
    } else {
        None
    }
}

pub fn repair_seed(
    width: usize,
    source: &[u8],
    repaired: &[u8],
    permission: &[u8],
    mark: &[u8],
    seed: &mut [u8],
    limits: &mut [f64],
) -> Option<usize> {
    let n = permission.len();
    if n > MAX_AREA
        || limits.len() != 2
        || seed.len() != n
        || source.len() != 4 * n
        || repaired.len() != source.len()
    {
        return None;
    }
    let core = painted(mark, n)?;
    let pair = Pair {
        source: Image::new(width, source)?,
        repaired: Image::new(width, repaired)?,
        permission,
        step: n.div_ceil(12000),
    };
    let fine = pair.differences::<1>();
    let coarse = pair.differences::<3>();
    limits[0] = pair.threshold(&fine, 24.);
    limits[1] = pair.threshold(&coarse, 14.);
    for (i, v) in seed.iter_mut().enumerate() {
        let changed = f64::from(fine[i]) > limits[0] && f64::from(coarse[i]) > limits[1];
        *v = u8::from(permission[i] != 0 && (changed || core.is_some_and(|m| m[i] != 0)));
    }
    Some(1)
}

fn smooth(t: f64) -> f64 {
    let v = t.clamp(0., 1.);
    v * v * (3. - 2. * v)
}

pub fn repair_opacity(
    width: usize,
    core: &[u8],
    permission: &[u8],
    selection: &[u8],
    mark: &[u8],
    plan: &[u32],
    opacity: &mut [f64],
) -> Option<usize> {
    let &[radius @ 4..=10] = plan else {
        return None;
    };
    let n = permission.len();
    if n > MAX_AREA || core.len() != n || selection.len() != n || opacity.len() != n {
        return None;
    }
    let paint = painted(mark, n)?;
    let inner = distance_field(core, width, radius as u8)?;
    // Tile permissions can end inside the full user selection. Only the
    // selection boundary fades the repair back to the original pixels.
    let outside: Vec<_> = selection.iter().map(|&v| u8::from(v == 0)).collect();
    let edge = distance_field(&outside, width, radius as u8)?;
    let weights: Vec<_> = (0..=radius * radius)
        .map(|s| {
            let t = f64::from(s).sqrt() / f64::from(radius);
            [smooth(1. - t), smooth(t)]
        })
        .collect();
    let mut changed = 0;
    for (i, dst) in opacity.iter_mut().enumerate() {
        *dst = if permission[i] == 0 {
            0.
        } else if paint.is_some_and(|m| m[i] != 0) {
            1.
        } else {
            weights[usize::from(inner[i])][0] * weights[usize::from(edge[i])][1]
        };
        changed += usize::from(*dst != 0.);
    }
    Some(changed)
}

/// The artwork path expands a glyph envelope rather than a measured
/// repair. Keep its distinct exterior smoothstep and the exact f64 order.
pub fn background_weights(
    width: usize,
    mask: &[u8],
    plan: &[u32],
    out: &mut [f64],
) -> Option<usize> {
    let &[_, _, _, _, core @ 2..=16, feather @ 1..=8] = plan else {
        return None;
    };
    let height = shape(out.len(), width)?;
    let local = Rect::read(plan)?;
    if out.len() > MAX_AREA || !local.inside(width, height) || local.pixels()? != mask.len() {
        return None;
    }
    let mut padded = vec![0; out.len()];
    for (y, row) in local.rows().zip(mask.chunks_exact(local.w)) {
        let start = y * width + local.x;
        padded[start..start + local.w].copy_from_slice(row);
    }
    let radius = core + feather;
    let distance = distance_field(&padded, width, radius as u8)?;
    let weights: Vec<_> = (0..=radius * radius)
        .map(|d| {
            let t = (f64::from(d).sqrt() - f64::from(core)) / f64::from(feather);
            1. - smooth(t)
        })
        .collect();
    for (v, &d) in out.iter_mut().zip(&distance) {
        *v = weights[usize::from(d)];
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check_clipped<const R: usize>(w: usize, h: usize) {
        let a: Vec<_> = (0..w * h)
            .flat_map(|i| [255, (i * 53) as u8, 150, 31])
            .collect();
        let b: Vec<_> = (0..w * h)
            .flat_map(|i| [(i * 37) as u8, 254, (i * 7) as u8, 77])
            .collect();
        let pair = Pair {
            source: Image::new(w, &a).unwrap(),
            repaired: Image::new(w, &b).unwrap(),
            permission: &vec![1; w * h],
            step: 1,
        };
        let actual = pair.differences::<R>();
        for (i, &got) in actual.iter().enumerate() {
            let (x, y) = (i % w, i / w);
            let mut expected = 0f32;
            for c in 0..3 {
                let mean = |img: &[u8]| {
                    let mut sum = 0u32;
                    let mut count = 0;
                    for v in y.saturating_sub(R)..(y + R + 1).min(h) {
                        for u in x.saturating_sub(R)..(x + R + 1).min(w) {
                            sum += u32::from(img[4 * (v * w + u) + c]);
                            count += 1;
                        }
                    }
                    (f64::from(sum) / f64::from(count)) as f32
                };
                expected = expected.max((mean(&a) - mean(&b)).abs());
            }
            assert_eq!(got, expected, "radius={R} ({x},{y}) in {w}x{h}");
        }
    }

    #[test]
    fn packed_sliding_windows_match_individual_rgb_means_on_all_borders() {
        for (w, h) in [(1, 1), (1, 19), (19, 1), (2, 3), (7, 8), (19, 23)] {
            check_clipped::<1>(w, h);
            check_clipped::<3>(w, h);
        }
    }

    #[test]
    fn forced_ink_stays_inside_permissions_and_declines_invalid_buffers_before_writing() {
        let mask = [0, 1, 1, 0, 1];
        let core = [1, 0, 1, 1, 0];
        let image = [255; 20];
        let mut seed = [9; 5];
        let mut limits = [-1.; 2];
        assert_eq!(
            repair_seed(5, &image, &image, &mask, &[1], &mut seed, &mut limits),
            None
        );
        assert_eq!(seed, [9; 5]);
        assert_eq!(limits, [-1.; 2]);
        assert_eq!(
            repair_seed(5, &image, &image, &mask, &core, &mut seed, &mut limits),
            Some(1)
        );
        assert_eq!(seed, [0, 0, 1, 0, 0]);
        assert_eq!(limits, [24., 14.]);
        let mut weights = [-1.; 5];
        assert_eq!(
            repair_opacity(5, &seed, &mask, &[1; 5], &core, &[4], &mut weights),
            Some(3)
        );
        assert_eq!(weights, [0., 0.84375, 1., 0., 0.5]);
    }
}

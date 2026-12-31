//! Reproject one square detector plane onto the exact page aspect ratio.
//! Ownership is resolved in the order chosen by the layout decoder.
use crate::windows::{InstanceRows, Interpolation};

fn axis(n: usize, side: usize, extent: f64) -> impl Iterator<Item = Interpolation> {
    (0..n).map(move |i| {
        let cell = (((i as f64 + 0.5) * extent) / n as f64 - 0.5).max(0.);
        Interpolation::at(cell, side)
    })
}

// Between clamped edges and rounding boundaries, consecutive destination
// cells use consecutive pairs of source pixels. Keep contiguous slices for
// these stretches, using the exact fractional weight for each cell.
struct Span {
    start: usize,
    before: usize,
    after: usize,
    len: usize,
}

struct Columns {
    weights: Vec<f64>,
    spans: Vec<Span>,
}

impl Columns {
    fn new(w: usize, side: usize, extent: f64) -> Self {
        let mut spans: Vec<Span> = Vec::new();
        let mut weights = Vec::with_capacity(w);
        for (start, col) in axis(w, side, extent).enumerate() {
            weights.push(col.fraction);
            if let Some(run) = spans.last_mut()
                && col.before == run.before + run.len
                && col.after == run.after + run.len
            {
                run.len += 1;
            } else {
                spans.push(Span {
                    start,
                    before: col.before,
                    after: col.after,
                    len: 1,
                });
            }
        }
        Self { weights, spans }
    }

    #[inline(always)]
    fn sample<T>(&self, source: &[f32], out: &mut [T], mut store: impl FnMut(f64) -> T) {
        for &Span {
            start,
            before,
            after,
            len,
        } in &self.spans
        {
            let weights = &self.weights[start..][..len];
            let a = &source[before..][..len];
            let b = &source[after..][..len];
            let dst = &mut out[start..][..len];
            for i in 0..len {
                let t = weights[i];
                dst[i] = store(f64::from(a[i]) * (1. - t) + f64::from(b[i]) * t);
            }
        }
    }
}

// When an axis spans the whole detector, its weights are exactly 1 and 0.
// All of its neighbours occur elsewhere in the same pass. A non-finite
// value propagates there, and adding a zero-weight neighbour can only
// change a negative zero to positive. Recheck such planes with both axes.
fn needs_neighbour(v: f32) -> bool {
    (v.abs().to_bits() >= f32::INFINITY.to_bits()) | (v.to_bits() == (-0_f32).to_bits())
}

#[inline(always)]
fn blend_row<T: Copy + Into<f64>>(
    row: &mut [f32],
    top: &[T],
    bottom: &[T],
    t: f64,
    reject: impl Fn(f64) -> bool,
) -> bool {
    let mut bad = false;
    for ((dst, &a), &b) in row.iter_mut().zip(top).zip(bottom) {
        let value = a.into() * (1. - t) + b.into() * t;
        bad |= reject(value);
        *dst = value as f32;
    }
    !bad
}

#[inline(always)]
fn aligned_rows(input: &[f32], side: usize, columns: &Columns, out: &mut [f32]) -> bool {
    for (src, dst) in input
        .chunks_exact(side)
        .zip(out.chunks_exact_mut(columns.weights.len()))
    {
        // Separate interpolation and the bit check while this row is hot.
        // This lets both loops use their natural vector width.
        columns.sample(src, dst, |v| v as f32);
        let mut bad = false;
        for &value in dst.iter() {
            bad |= needs_neighbour(value);
        }
        if bad {
            return false;
        }
    }
    true
}

#[inline(always)]
fn aligned_columns(input: &[f32], side: usize, extent: f64, out: &mut [f32]) -> bool {
    if extent == side as f64 {
        let mut bad = false;
        for (dst, &v) in out.iter_mut().zip(input) {
            bad |= needs_neighbour(v);
            *dst = v;
        }
        return !bad;
    }
    let height = out.len() / side;
    for (row, y) in out.chunks_exact_mut(side).zip(axis(height, side, extent)) {
        let top = &input[y.before * side..][..side];
        let bottom = &input[y.after * side..][..side];
        if !blend_row(row, top, bottom, y.fraction, |v| needs_neighbour(v as f32)) {
            return false;
        }
    }
    true
}

/// Resample only the selected query. Validate the bilinear result before
/// clipping so a bad value is still reported by the portable decoder.
pub fn layout_mask(input: &[f32], side: usize, extent: [f64; 2], out: &mut [f32]) -> bool {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    if is_x86_feature_detected!("avx2") {
        // SAFETY: the feature was verified on the executing CPU.
        return unsafe { project_wide(input, side, extent, out) };
    }
    project(input, side, extent, out)
}

// Both variants use the same checked slices and f64 interpolation order.
// Inline the loops so the compiler can widen them on supported CPUs.
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
#[target_feature(enable = "avx2")]
fn project_wide(input: &[f32], side: usize, extent: [f64; 2], out: &mut [f32]) -> bool {
    project(input, side, extent, out)
}

#[inline(always)]
fn project(input: &[f32], side: usize, extent: [f64; 2], out: &mut [f32]) -> bool {
    if side == 0
        || side > 4096
        || input.len() != side * side
        || extent
            .iter()
            .any(|&v| !v.is_finite() || v <= 0. || v > side as f64 + 1e-6)
    {
        return false;
    }
    let [w, h] = extent.map(|v| (v.round() as usize).max(1));
    if out.len() != w * h {
        return false;
    }
    let full_width = extent[0] == side as f64;
    if full_width && aligned_columns(input, side, extent[1], out) {
        return true;
    }
    let columns = Columns::new(w, side, extent[0]);
    if !full_width && extent[1] == side as f64 && aligned_rows(input, side, &columns, out) {
        return true;
    }
    let Some(mut samples) = InstanceRows::new(w) else {
        return false;
    };
    for (row, y) in out.chunks_exact_mut(w).zip(axis(h, side, extent[1])) {
        let (top, bottom) = samples.sample(y, |i, dst| {
            columns.sample(&input[i * side..][..side], dst, |v| v);
        });
        if !blend_row(row, top, bottom, y.fraction, |v| !v.is_finite()) {
            return false;
        }
    }
    true
}

fn suppressed(row: &mut [f32]) {
    for v in row {
        *v = if *v > -1. { -1. } else { *v };
    }
}

/// Clip to a half-open, fractional detector rectangle. Bits with negative
/// confidence below -1 keep their original magnitude for later interpolation.
pub fn clip_logits(logits: &mut [f32], width: usize, bounds: [f64; 4]) -> bool {
    if width == 0
        || logits.is_empty()
        || !logits.len().is_multiple_of(width)
        || !bounds.iter().all(|v| v.is_finite())
    {
        return false;
    }
    let [left, top, right, bottom] = bounds;
    let cut = |v: f64| ((v - 0.5).ceil() as usize).min(width);
    let x = cut(left);
    let end = cut(right).max(x);
    for (y, row) in logits.chunks_exact_mut(width).enumerate() {
        let center = y as f64 + 0.5;
        if center < top || center >= bottom {
            suppressed(row);
        } else {
            suppressed(&mut row[..x]);
            suppressed(&mut row[end..]);
        }
    }
    true
}

/// Ordered ownership changes only shared positive pixels. The magnitude
/// of a rejected pixel still participates in edge interpolation.
pub fn claim_logits(logits: &mut [f32], owners: &mut [u8]) -> bool {
    if logits.is_empty() || owners.len() != logits.len() {
        return false;
    }
    // Lettering is already clipped. Most consecutive pixels are outside
    // that box, so skip touching the ownership map for whole empty spans.
    const SPAN: usize = 128;
    for (row, owner) in logits.chunks_mut(SPAN).zip(owners.chunks_mut(SPAN)) {
        let mut empty = true;
        for &v in row.iter() {
            empty &= v <= 0.;
        }
        if empty {
            continue;
        }
        for (v, taken) in row.iter_mut().zip(owner) {
            let occupied = *taken != 0;
            // The portable loop skips v <= 0, including both signed zeros.
            let hit = (*v > 0.) | v.is_nan();
            *taken = if hit & !occupied { 1 } else { *taken };
            *v = if hit & occupied { -*v } else { *v };
        }
    }
    true
}

/// Merge two already-validated sound effects. Keep the JS choice of
/// positive zero over negative zero, including equal logit planes.
pub fn merge_logits(values: &mut [f32], addition: &[f32]) -> bool {
    if values.is_empty() || values.len() != addition.len() {
        return false;
    }
    for (a, &b) in values.iter_mut().zip(addition) {
        if b > *a || (*a == 0. && b == 0. && b.is_sign_positive()) || b.is_nan() {
            *a = b;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cached_spans_match_four_corner_sampling_without_narrowing_between_axes() {
        let side = 73;
        let edge = side as f64;
        let input: Vec<_> = (0..side * side)
            .map(|i| match i % 23 {
                0..=1 => -0.,
                2 => 0.,
                3 => f32::MIN_POSITIVE,
                _ => ((i * 1013 % 623) as f32 - 509.) / 117.,
            })
            .collect();
        let finite: Vec<_> = input
            .iter()
            .enumerate()
            .map(|(i, &v)| if v == 0. { (i % 79) as f32 + 0.125 } else { v })
            .collect();
        for input in [input, finite] {
            for extent in [
                [edge, edge],
                [edge, 54.5],
                [54.499, edge],
                [edge.next_down(), 42.16],
                [22.1, edge.next_up()],
                [edge.next_down(), edge],
                [edge, edge.next_up()],
                [0.1, 1.5],
            ] {
                let [w, h] = extent.map(|v| (v.round() as usize).max(1));
                let mut out = vec![0.; w * h];
                assert!(layout_mask(&input, side, extent, &mut out));
                let mut portable = vec![0.; w * h];
                assert!(project(&input, side, extent, &mut portable));
                for (y, row) in axis(h, side, extent[1]).enumerate() {
                    let top = &input[row.before * side..];
                    let bottom = &input[row.after * side..];
                    for (x, col) in axis(w, side, extent[0]).enumerate() {
                        let v = col.sample(top) * (1. - row.fraction)
                            + col.sample(bottom) * row.fraction;
                        assert_eq!(out[y * w + x].to_bits(), (v as f32).to_bits());
                        assert_eq!(portable[y * w + x].to_bits(), (v as f32).to_bits());
                    }
                }
            }
        }
    }

    #[test]
    fn rejects_invalid_interpolation_even_at_zero_weight() {
        let mut output = [0.; 6];
        let mut source = [1., 2., 3., 4., 5., 6., 7., 8., 9.];
        assert!(layout_mask(&source, 3, [2., 3.], &mut output));
        assert_eq!(output, [1., 2., 4., 5., 7., 8.]);
        source[8] = f32::NAN;
        assert!(!layout_mask(&source, 3, [2., 3.], &mut output));
        assert!(!layout_mask(&source, 3, [3., 2.], &mut output));
        assert!(!layout_mask(&source, 3, [3., 3.], &mut [0.; 9]));
        assert!(!layout_mask(&source, 3, [4., 3.], &mut output));
        assert!(!layout_mask(&source, 3, [1.6, 2.4], &mut output));
    }
    #[test]
    fn tip_of_short_edge_remains_on_grid() {
        let mut output = [0.; 3];
        assert!(layout_mask(&[4.; 9], 3, [3., 0.04], &mut output));
        assert_eq!(output, [4.; 3]);
    }
    #[test]
    fn clipped_background_spans_skip_ownership_without_changing_signed_zero() {
        let mut input = vec![-4.; 467];
        let mut owners = vec![0; input.len()];
        for i in [0, 127, 256, 257, 466] {
            input[i] = 3.;
            owners[i] = (i % 2) as u8 * 7;
        }
        input[128] = -0.;
        input[129] = 0.;
        input[451] = f32::NAN;
        let mut expected = input.clone();
        let mut expected_owners = owners.clone();
        for (v, taken) in expected.iter_mut().zip(&mut expected_owners) {
            if *v <= 0. {
                continue;
            }
            if *taken == 0 {
                *taken = 1;
            } else {
                *v = -*v;
            }
        }
        assert!(claim_logits(&mut input, &mut owners));
        assert_eq!(owners, expected_owners);
        for (a, b) in input.iter().zip(expected) {
            assert_eq!(a.to_bits(), b.to_bits());
        }
    }

    #[test]
    fn exact_centres_and_first_owner_win() {
        let mut values = [0.5, 2., 4., -3., 5., 4.];
        assert!(clip_logits(&mut values, 3, [0.5, 0.5, 2.5, 1.5]));
        assert_eq!(values, [0.5, 2., -1., -3., -1., -1.]);
        let mut owners = [0, 1, 0, 1, 0, 1];
        assert!(claim_logits(&mut values, &mut owners));
        assert_eq!(values, [0.5, -2., -1., -3., -1., -1.]);
        assert_eq!(owners, [1, 1, 0, 1, 0, 1]);
        assert!(!claim_logits(&mut values, &mut owners[..3]));
        let mut a = [-0., 1., -5.];
        assert!(merge_logits(&mut a, &[0., 1.5, -6.]));
        assert!(a[0].is_sign_positive());
        assert_eq!(a, [0., 1.5, -5.]);
    }
}

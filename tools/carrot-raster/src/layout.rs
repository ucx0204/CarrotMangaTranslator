//! Reproject one square detector plane onto the exact page aspect ratio.
//! Ownership is resolved in the order chosen by the layout decoder.
use crate::windows::Interpolation;

fn axis(n: usize, side: usize, extent: f64) -> Vec<Interpolation> {
    (0..n)
        .map(|i| {
            let cell = (((i as f64 + 0.5) * extent) / n as f64 - 0.5).max(0.);
            Interpolation::at(cell, side)
        })
        .collect()
}

/// Resample only the selected query. Validate the bilinear result before
/// clipping so a bad value is still reported by the portable decoder.
pub fn layout_mask(input: &[f32], side: usize, extent: [f64; 2], out: &mut [f32]) -> bool {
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
    let xs = axis(w, side, extent[0]);
    let ys = axis(h, side, extent[1]);
    for (row, y) in out.chunks_exact_mut(w).zip(ys) {
        let top = &input[y.before * side..][..side];
        let bottom = &input[y.after * side..][..side];
        for (dst, &x) in row.iter_mut().zip(&xs) {
            let value = x.sample(top) * (1. - y.fraction) + x.sample(bottom) * y.fraction;
            if !value.is_finite() {
                return false;
            }
            *dst = value as f32;
        }
    }
    true
}

fn suppressed(row: &mut [f32]) {
    for v in row {
        if *v > -1. {
            *v = -1.;
        }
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
    for (v, taken) in logits.iter_mut().zip(owners) {
        if *v <= 0. {
            continue;
        }
        if *taken == 0 {
            *taken = 1;
        } else {
            *v = -*v;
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
    fn rejects_invalid_interpolation_even_at_zero_weight() {
        let mut output = [0.; 6];
        let mut source = [1., 2., 3., 4., 5., 6., 7., 8., 9.];
        assert!(layout_mask(&source, 3, [2., 3.], &mut output));
        assert_eq!(output, [1., 2., 4., 5., 7., 8.]);
        source[8] = f32::NAN;
        assert!(!layout_mask(&source, 3, [2., 3.], &mut output));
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

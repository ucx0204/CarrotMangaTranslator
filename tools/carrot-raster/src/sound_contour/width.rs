//! The pressure estimator only consumes the histogram. Binary paper has
//! distance zero, so the two chamfer sweeps can operate on each ink run
//! independently, adding the final value directly to the histogram.
use super::rows::binary_spans;
use crate::OUTSIDE;

const LAST: usize = 767;

fn forward(mask: &[u8], edge: &[u16], row: &mut [u16]) {
    let w = mask.len();
    binary_spans(mask, |a, b, ink| {
        if !ink {
            return;
        }
        if a == 0 {
            row[0] = OUTSIDE;
        }
        if b == w {
            row[w - 1] = OUTSIDE;
        }
        let start = a.max(1);
        let end = b.min(w - 1);
        let mut left = row[start - 1];
        let above = edge[start - 1..end + 1].windows(3);
        for (dst, p) in row[start..end].iter_mut().zip(above) {
            left = OUTSIDE.min(left.min(p[1]) + 12).min(p[0].min(p[2]) + 17);
            *dst = left;
        }
    });
}

fn backward(mask: &[u8], edge: &[u16], row: &mut [u16], bins: &mut [u32]) {
    let w = mask.len();
    bins[LAST] += u32::from(row[0] != 0) + u32::from(row[w - 1] != 0);
    binary_spans(mask, |a, b, ink| {
        if !ink {
            return;
        }
        let start = a.max(1);
        let end = b.min(w - 1);
        let mut right = row[end];
        let below = edge[start - 1..end + 1].windows(3);
        for (dst, p) in row[start..end].iter_mut().zip(below).rev() {
            right = (*dst).min(right.min(p[1]) + 12).min(p[0].min(p[2]) + 17);
            *dst = right;
            bins[usize::from(right).min(LAST)] += 1;
        }
    });
}

pub(crate) fn binary_bins(w: usize, mask: &[u8], bins: &mut [u32]) -> Option<usize> {
    if w == 0 || !mask.len().is_multiple_of(w) || mask.len() > 16 << 20 || bins.len() != LAST + 1 {
        return None;
    }
    let h = mask.len() / w;
    bins.fill(0);
    if w < 3 || h < 3 {
        bins[LAST] = mask.iter().filter(|&&v| v >= 128).count() as u32;
        return Some(1);
    }
    let mut values = vec![0u16; mask.len()];
    // The top/bottom rows and outer columns retain their initial values.
    for start in [0, mask.len() - w] {
        for (dst, &v) in values[start..start + w].iter_mut().zip(&mask[start..]) {
            if v >= 128 {
                *dst = OUTSIDE;
                bins[LAST] += 1;
            }
        }
    }
    for y in 1..h - 1 {
        let i = y * w;
        let (prev, row) = values.split_at_mut(i);
        forward(&mask[i..i + w], &prev[i - w..], &mut row[..w]);
    }
    for y in (1..h - 1).rev() {
        let i = y * w;
        let (row, next) = values.split_at_mut(i + w);
        backward(&mask[i..i + w], &next[..w], &mut row[i..], bins);
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sound_contour::depth;

    #[test]
    fn run_histograms_match_dense_chamfer_including_edge_seeds() {
        for (w, h) in [
            (1, 1),
            (3, 1),
            (2, 5),
            (5, 4),
            (7, 9),
            (18, 48),
            (37, 101),
            (134, 170),
        ] {
            for pattern in 0..4 {
                let mask: Vec<_> = (0..w * h)
                    .map(|i| match pattern {
                        0 => 255,
                        1 => (i * 59 + (i / w) * 29) as u8,
                        2 => {
                            if i % w < w / 2 {
                                255
                            } else {
                                0
                            }
                        }
                        _ => {
                            if i % (3 * w) < w && i % 7 == 0 {
                                0
                            } else {
                                199
                            }
                        }
                    })
                    .collect();
                let binary: Vec<_> = mask
                    .iter()
                    .map(|&v| if v >= 128 { 255 } else { 0 })
                    .collect();
                let mut expected = [0; 768];
                for (&v, d) in binary.iter().zip(depth(&binary, w, true).unwrap()) {
                    if v != 0 {
                        expected[usize::from(d).min(LAST)] += 1;
                    }
                }
                let mut actual = [0; 768];
                assert_eq!(binary_bins(w, &mask, &mut actual), Some(1));
                assert_eq!(actual, expected, "shape {w}x{h} pattern {pattern}");
            }
        }
    }
}

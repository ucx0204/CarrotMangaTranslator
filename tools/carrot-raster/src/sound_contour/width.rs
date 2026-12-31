//! The pressure estimator only consumes the histogram. Binary paper has
//! distance zero, so the two chamfer sweeps can operate on each ink run
//! independently, adding the final value directly to the histogram.
use super::rows::binary_spans;
use crate::OUTSIDE;

const LAST: usize = 767;

fn forward(
    mask: &[u8],
    edge: &[u16],
    row: &mut [u16],
    mut record: impl FnMut(usize, usize, &[u16]),
) {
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
            let next = (p[1] + 12).min(p[0].min(p[2]) + 17);
            left = (left + 12).min(next.min(OUTSIDE));
            *dst = left;
        }
        record(a, b, &row[a..b]);
    });
}

fn backward(a: usize, b: usize, edge: &[u16], row: &mut [u16], bins: &mut [u32]) {
    let start = a.max(1);
    let end = b.min(row.len() - 1);
    let mut right = row[end];
    let below = edge[start - 1..end + 1].windows(3);
    for (dst, p) in row[start..end].iter_mut().zip(below).rev() {
        let next = (*dst).min(p[1] + 12).min(p[0].min(p[2]) + 17);
        right = (right + 12).min(next);
        *dst = right;
        bins[usize::from(right).min(LAST)] += 1;
    }
}

fn border(mask: &[u8], edge: &mut [u16], bins: &mut [u32]) {
    for (dst, &v) in edge.iter_mut().zip(mask) {
        *dst = if v >= 128 { OUTSIDE } else { 0 };
        bins[LAST] += u32::from(v >= 128);
    }
}

/// Keep forward distances only under ink. Replaying the runs also
/// avoids finding all transitions a second time. The two scratch rows,
/// packed distances and run coordinates together use at most 1.5 bytes
/// per pixel. Solid or fragmented masks revert to the dense sweep.
fn sparse(w: usize, mask: &[u8], bins: &mut [u32]) -> bool {
    let h = mask.len() / w;
    if !(48..=u16::MAX as usize).contains(&w) || h < 16 {
        return false;
    }
    let mut edge = vec![0; w];
    let mut row = vec![0; w];
    let mut packed = Vec::with_capacity(mask.len() / 2);
    let mut runs = Vec::with_capacity(mask.len() / 16);
    border(mask, &mut edge, bins);
    for band in mask[w..mask.len() - w].chunks_exact(w) {
        if packed.len() + w > packed.capacity() || runs.len() + 1 + w.div_ceil(2) > runs.capacity()
        {
            return false;
        }
        row.fill(0);
        runs.push((0, 0));
        forward(band, &edge, &mut row, |a, b, values| {
            runs.push((a as u16, b as u16));
            packed.extend_from_slice(values);
        });
        std::mem::swap(&mut edge, &mut row);
    }
    border(&mask[mask.len() - w..], &mut edge, bins);
    let mut at = packed.len();
    for _ in 1..h - 1 {
        row.fill(0);
        while let Some((a, b)) = runs.pop() {
            if b == 0 {
                break;
            }
            let (a, b) = (a as usize, b as usize);
            let end = at;
            at -= b - a;
            row[a..b].copy_from_slice(&packed[at..end]);
            backward(a, b, &edge, &mut row, bins);
        }
        bins[LAST] += u32::from(row[0] != 0) + u32::from(row[w - 1] != 0);
        std::mem::swap(&mut edge, &mut row);
    }
    true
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
    if sparse(w, mask, bins) {
        return Some(1);
    }
    bins.fill(0);
    let mut values = vec![0u16; mask.len()];
    // The top/bottom rows and outer columns retain their initial values.
    for start in [0, mask.len() - w] {
        border(&mask[start..], &mut values[start..start + w], bins);
    }
    for y in 1..h - 1 {
        let i = y * w;
        let (prev, row) = values.split_at_mut(i);
        forward(&mask[i..i + w], &prev[i - w..], &mut row[..w], |_, _, _| {});
    }
    for y in (1..h - 1).rev() {
        let i = y * w;
        let (row, next) = values.split_at_mut(i + w);
        let row = &mut row[i..];
        bins[LAST] += u32::from(row[0] != 0) + u32::from(row[w - 1] != 0);
        binary_spans(&mask[i..i + w], |a, b, ink| {
            if ink {
                backward(a, b, &next[..w], row, bins);
            }
        });
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sound_contour::depth;

    #[test]
    fn packed_rows_restore_side_seeds_and_empty_lines_before_reverse_sweep() {
        let (w, h) = (253, 141);
        let mut mask = vec![0; w * h];
        for (i, row) in mask.chunks_exact_mut(w).enumerate() {
            if i % 6 != 4 {
                row[..1 + i % 63].fill(255);
                row[w - 1 - i % 29..].fill(255);
                row[122..122 + i % 20].fill(255);
            }
        }
        let mut packed = [0; 768];
        assert!(sparse(w, &mask, &mut packed));
        let mut expected = [0; 768];
        for (&v, d) in mask.iter().zip(depth(&mask, w, true).unwrap()) {
            if v != 0 {
                expected[usize::from(d).min(LAST)] += 1;
            }
        }
        assert_eq!(packed, expected);
        mask.fill(255);
        assert!(!sparse(w, &mask, &mut [0; 768]));
    }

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

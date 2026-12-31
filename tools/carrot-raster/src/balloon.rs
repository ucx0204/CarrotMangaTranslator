//! Enclosed holes, source font cores and safe writes at balloon edges.
use crate::{
    components::{Neighbors, plane, scan},
    font_ink::Grayscale,
    pattern::rows,
};

/// The outside is four-connected. Keep the exact original value of
/// existing pixels and normalize only the newly enclosed background.
pub fn fill_enclosed(mask: &[u8], width: usize, dst: &mut [u8]) -> bool {
    if width == 0 || mask.len() != dst.len() || !mask.len().is_multiple_of(width) {
        return false;
    }
    let height = mask.len() / width;
    if width < 3 || height < 3 {
        dst.copy_from_slice(mask);
        return true;
    }
    let Some(mut empty) = plane(mask.len()) else {
        return false;
    };
    dst.copy_from_slice(mask);
    fill_background(dst, width, &mut empty)
}

/// The layout guard overwrites its input after prompt coverage. Borrow
/// that storage for the visited bytes instead of allocating a third mask.
pub(crate) fn fill_background(dst: &mut [u8], width: usize, empty: &mut [u8]) -> bool {
    if width == 0 || empty.len() != dst.len() || !dst.len().is_multiple_of(width) {
        return false;
    }
    let height = dst.len() / width;
    for (pixel, &value) in empty.iter_mut().zip(dst.iter()) {
        *pixel = u8::from(value == 0);
    }
    scan(empty, width, Neighbors::Four, 1, |c, runs| {
        if c.interior(width, height) {
            for run in runs {
                dst[run.range()].fill(1);
            }
        }
        Some(())
    })
    .is_some()
}

/// Fast path for the one-pixel write guard. A diagonal neighbour alone
/// cannot violate a strict greater-than-one clearance.
pub fn erode_one(mask: &[u8], width: usize, dst: &mut [u8]) -> bool {
    if width == 0 || mask.len() != dst.len() || !mask.len().is_multiple_of(width) {
        return false;
    }
    let height = mask.len() / width;
    if width < 5 || height < 5 {
        dst.fill(0);
        return true;
    }
    dst[..2 * width].fill(0);
    dst[(height - 2) * width..].fill(0);
    for y in 2..height - 2 {
        let start = y * width;
        erode_row(&mask[start - width..], &mut dst[start..start + width]);
    }
    true
}

fn erode_row(source: &[u8], target: &mut [u8]) {
    let width = target.len();
    let above = &source[..width];
    let line = &source[width..2 * width];
    let below = &source[2 * width..3 * width];
    target[..2].fill(0);
    target[width - 2..].fill(0);
    for x in 2..width - 2 {
        target[x] = u8::from(
            (line[x] != 0)
                & (line[x - 1] != 0)
                & (line[x + 1] != 0)
                & (above[x] != 0)
                & (below[x] != 0),
        );
    }
}

/// Once enclosed gaps are filled, keep the guard in the same projection.
/// Write each result two rows behind the three input rows until
/// the last window has been read, then restore the original coordinates.
pub(crate) fn erode_in_place(mask: &mut [u8], width: usize) -> bool {
    if width == 0 || !mask.len().is_multiple_of(width) {
        return false;
    }
    let height = mask.len() / width;
    if width < 5 || height < 5 {
        mask.fill(0);
        return true;
    }
    for y in 2..height - 2 {
        let (prefix, source) = mask.split_at_mut((y - 1) * width);
        erode_row(source, &mut prefix[(y - 2) * width..]);
    }
    mask.copy_within(..(height - 4) * width, 2 * width);
    mask[..2 * width].fill(0);
    mask[(height - 2) * width..].fill(0);
    true
}

// The size estimator uses integer class counts and left-associated
// multiplication. It must stay distinct from both font-view thresholds.
fn size_threshold(hist: &[u32; 256], pixels: usize) -> u8 {
    let total: usize = hist.iter().enumerate().map(|(i, &n)| i * n as usize).sum();
    let mut first_count = 0;
    let mut first_sum = 0;
    let mut best = 0.;
    let mut selected = 0;
    for (i, &count) in hist.iter().enumerate() {
        first_count += count as usize;
        if first_count == 0 || first_count == pixels {
            continue;
        }
        first_sum += i * count as usize;
        let second = pixels - first_count;
        let diff =
            first_sum as f64 / first_count as f64 - (total - first_sum) as f64 / second as f64;
        let variance = first_count as f64 * second as f64 * diff * diff;
        if variance > best {
            selected = i as u8;
            best = variance;
        }
    }
    selected
}

/// Estimate typeset ink in a strided source crop. Discard two-pixel
/// dust and large connected borders before measuring foreground ratio.
pub fn source_font_core(
    page: &[u8],
    stride: usize,
    width: usize,
    dst: &mut [u8],
) -> Option<[u32; 2]> {
    let (height, pitch) = rows(page, stride, width, dst.len())?;
    let n = dst.len();
    if n > 1_000_000 {
        return None;
    }
    let mut mask = plane(n)?;
    let mut hist = [0; 256];
    for (line, out) in page.chunks(pitch).zip(mask.chunks_exact_mut(width)) {
        for (pixel, v) in line[..width * 4].as_chunks::<4>().0.iter().zip(out) {
            let [b, g, r, _] = *pixel;
            *v = Grayscale::OpenCv.convert(&[r, g, b]);
            hist[*v as usize] += 1;
        }
    }
    let threshold = size_threshold(&hist, n);
    let num_dark = hist[..=threshold as usize].iter().sum::<u32>() as usize;
    let dark = num_dark <= n - num_dark;
    for v in &mut mask {
        *v = u8::from((*v <= threshold) == dark);
    }
    dst.fill(0);
    let mut count = 0;
    let mut ink = 0;
    scan(&mut mask, width, Neighbors::Eight, 3, |c, runs| {
        let edges = usize::from(c.left == 0)
            + usize::from(c.top == 0)
            + usize::from(c.right == width)
            + usize::from(c.bottom == height);
        if edges < 3 || c.area as f64 / n as f64 <= 0.08 {
            count += 1;
            ink += c.area as u32;
            for r in runs {
                dst[r.range()].fill(1);
            }
        }
        Some(())
    })?;
    Some([count, ink])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::boundary_distances;

    #[test]
    fn diagonally_open_pinholes_fill_but_adjacent_paper_remains() {
        let m = [0, 8, 8, 0, 0, 7, 0, 7, 0, 7, 7, 7, 8, 7, 7];
        let mut out = [0; 15];
        assert!(fill_enclosed(&m, 5, &mut out));
        assert_eq!(out, [0, 8, 8, 0, 0, 7, 1, 7, 0, 7, 7, 7, 8, 7, 7]);
        assert!(!fill_enclosed(&m, 4, &mut out));
    }

    #[test]
    fn fast_guard_matches_strict_distance_on_one_pixel_holes() {
        for w in 1..35 {
            let h = 17;
            let mut mask = vec![1; w * h];
            mask[w * 6 + w / 2] = 0;
            let mut dist = vec![2.; mask.len()];
            let mut out = vec![2; mask.len()];
            assert!(boundary_distances(&mask, w, &mut dist));
            assert!(erode_one(&mask, w, &mut out));
            for (d, bit) in dist.into_iter().zip(out) {
                assert_eq!(u8::from(d > 1.), bit);
            }
        }
    }

    #[test]
    fn guard_keeps_nonzero_neighbors_with_disjoint_channel_bits() {
        let width = 65;
        let mut mask = vec![0; width * 41];
        for (i, v) in mask.iter_mut().enumerate() {
            *v = if i % 61 == 7 { 0 } else { 1 << (i % 8) };
        }
        let mut erased = vec![55; mask.len()];
        assert!(erode_one(&mask, width, &mut erased));
        let mut delayed = mask.clone();
        assert!(erode_in_place(&mut delayed, width));
        assert_eq!(delayed, erased);
        for (i, &value) in erased.iter().enumerate() {
            let (x, y) = (i % width, i / width);
            let inside = (2..width - 2).contains(&x) && (2..39).contains(&y);
            let kept = inside
                && [i - 1, i, i + 1, i - width, i + width]
                    .into_iter()
                    .all(|j| mask[j] != 0);
            assert_eq!(value, u8::from(kept));
        }
    }

    #[test]
    fn delayed_guard_matches_each_narrow_and_partial_last_row() {
        for width in [1, 4, 5, 6, 31, 33, 64, 301] {
            for height in 1..36 {
                let mut mask = (0..width * height)
                    .map(|i| u8::from((i * 1237 + width) % 61 != 0))
                    .collect::<Vec<_>>();
                let mut expected = vec![17; mask.len()];
                assert!(erode_one(&mask, width, &mut expected));
                assert!(erode_in_place(&mut mask, width));
                assert_eq!(mask, expected);
            }
        }
        let mut invalid = [41; 23];
        assert!(!erode_in_place(&mut invalid, 0));
        assert!(!erode_in_place(&mut invalid, 5));
        assert_eq!(invalid, [41; 23]);
    }

    #[test]
    fn source_mask_keeps_diagonals_and_excludes_crop_frame() {
        let w = 13;
        let mut src = vec![255; 4 * 13 * 14];
        for i in 0..13 * 14 {
            if i % w == 0 || i / w == 0 || i / w == 13 || [30, 44, 58, 60, 61].contains(&i) {
                src[4 * i..4 * i + 3].fill(17);
            }
        }
        let mut dst = vec![0; 13 * 14];
        assert_eq!(source_font_core(&src, w, w, &mut dst), Some([1, 3]));
        assert_eq!(dst[30], 1);
        assert_eq!(dst[60], 0);
    }
}

//! Vertical manuscripts use page-wide strips. Locate unbroken gutters
//! before inference and retain only the mask rows needed after overlap
//! resolution. The host still owns crops and the page memory limit.

/// Return the half-open row interval that the instance sampler can read.
/// Keep two rows above the first positive cell and one below the last.
/// An all-negative instance retains its first row, as in the JS decoder.
pub fn strip_rows(width: usize, logits: &[f32], interval: &mut [u32]) -> Option<usize> {
    let [first, end] = interval else { return None };
    if width == 0 || logits.is_empty() || !logits.len().is_multiple_of(width) {
        return None;
    }
    let rows = logits.chunks_exact(width);
    let height = rows.len();
    if height > u32::MAX as usize {
        return None;
    }
    // Only row numbers are needed. A reduction within each row allows the
    // common all-background prefix and suffix to use packed comparisons.
    let top = rows.clone().position(crate::ocr_grid::contains_positive);
    let bottom = rows.rev().position(|row| {
        let mut empty = true;
        for &v in row {
            empty &= v <= 0.;
        }
        !empty
    });
    *first = top.unwrap_or(0).saturating_sub(2) as u32;
    *end = bottom.map_or(1, |skipped| (height - skipped + 1).min(height)) as u32;
    Some(1)
}

fn flat(row: &[[u8; 4]]) -> bool {
    // Ignore the scanner's outer one percent. Compare each colour channel
    // with the first interior pixel. Alpha is not a source of ink.
    let edge = row.len() / 100;
    let [b0, g0, r0, _] = row[edge];
    row[edge + 1..row.len() - edge].chunks(32).all(|block| {
        let mut varied = false;
        for &[b, g, r, _] in block {
            varied |= (b.abs_diff(b0) > 16) | (g.abs_diff(g0) > 16) | (r.abs_diff(r0) > 16);
        }
        !varied
    })
}

/// Return zero for a forced cut. Otherwise return the one-based midpoint
/// within this crop. Equidistant runs keep the first, upper gutter.
pub fn strip_gutter(width: usize, bitmap: &[u8], plan: &[u32]) -> Option<usize> {
    let &[target, minimum] = plan else {
        return None;
    };
    let (pixels, tail) = bitmap.as_chunks::<4>();
    if width == 0
        || minimum == 0
        || !tail.is_empty()
        || pixels.is_empty()
        || !pixels.len().is_multiple_of(width)
    {
        return None;
    }
    let target = target as usize;
    let rows = pixels.chunks_exact(width).map(flat);
    let mut start = 0;
    let mut best: Option<usize> = None;
    for (y, empty) in rows.chain(std::iter::once(false)).enumerate() {
        if empty {
            continue;
        }
        let length = y - start;
        if length >= minimum as usize {
            let middle = start + length / 2;
            if best.is_none_or(|old| target.abs_diff(middle) < target.abs_diff(old)) {
                best = Some(middle);
            }
        }
        start = y + 1;
    }
    Some(best.map_or(0, |y| y + 1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_rows_reachable_by_interpolation_are_retained() {
        let mut plane = vec![-0.; 13 * 7];
        let mut interval = [9; 2];
        for (position, expected) in [
            (None, [0, 1]),
            (Some(0), [0, 2]),
            (Some(27), [0, 4]),
            (Some(43), [1, 5]),
            (Some(90), [4, 7]),
        ] {
            plane.fill(-0.);
            if let Some(i) = position {
                plane[i] = f32::MIN_POSITIVE;
            }
            assert_eq!(strip_rows(13, &plane, &mut interval), Some(1));
            assert_eq!(interval, expected);
        }
        plane[42] = 1.;
        assert_eq!(strip_rows(13, &plane, &mut interval), Some(1));
        assert_eq!(interval, [1, 7]);
        plane.fill(-1.);
        // The portable lower search tests > 0 and the upper one <= 0.
        plane[50] = f32::NAN;
        assert_eq!(strip_rows(13, &plane, &mut interval), Some(1));
        assert_eq!(interval, [0, 5]);
        assert_eq!(strip_rows(0, &plane, &mut interval), None);
        assert_eq!(strip_rows(13, &plane[1..], &mut interval), None);
        assert_eq!(strip_rows(13, &plane, &mut interval[..1]), None);
    }

    #[test]
    fn gutters_keep_upper_ties_scanner_borders_and_the_last_run() {
        let width = 101;
        let mut bitmap = vec![30; 4 * width * 32];
        for (y, row) in bitmap.chunks_exact_mut(4 * width).enumerate() {
            row[..4].fill(255);
            row[4 * (width - 1)..].fill(255);
            row[31] = y as u8;
            row[40 + y % 3] = if !(8..24).contains(&y) { 46 } else { 47 };
        }
        assert_eq!(strip_gutter(width, &bitmap, &[16, 8]), Some(5));
        assert_eq!(strip_gutter(width, &bitmap, &[17, 8]), Some(29));
        assert_eq!(strip_gutter(width, &bitmap, &[44, 8]), Some(29));
        assert_eq!(strip_gutter(width, &bitmap, &[16, 9]), Some(0));
        assert_eq!(strip_gutter(width, &bitmap[1..], &[16, 8]), None);
        assert_eq!(strip_gutter(width, &bitmap, &[16, 0]), None);
        assert_eq!(strip_gutter(0, &bitmap, &[16, 8]), None);
    }
}

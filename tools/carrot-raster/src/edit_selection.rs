//! Finalize an already rasterized edit without allocating a crop for
//! every letter. Only small rejected runs need to survive the scan.
use crate::components::{MAX_PIXELS, Neighbors, Run, plane, scan};

#[derive(Default)]
struct Parts {
    pixels: usize,
    kept: usize,
    dropped: usize,
    discard: Vec<Run>,
}

impl Parts {
    fn record(&mut self, area: usize, minimum: usize, runs: &[Run]) -> Option<()> {
        if area >= minimum {
            self.kept += 1;
            self.pixels += area;
        } else {
            // Highly fragmented inputs can go back to the existing visitor.
            // No output has been touched yet, so the caller can retry.
            if self.discard.len() + runs.len() > 65_536 {
                return None;
            }
            self.discard.try_reserve(runs.len()).ok()?;
            self.discard.extend_from_slice(runs);
            self.dropped += area;
        }
        Some(())
    }
}

/// Keep diagonally adjacent ink connected. Protected pixels split the
/// selection before the size threshold. They never count as dropped ink.
pub fn select_edit(
    width: usize,
    protected: &[u8],
    plan: &[u32],
    selected: &mut [u8],
    counts: &mut [u32],
) -> Option<usize> {
    let &[minimum @ (1 | 12)] = plan else {
        return None;
    };
    let n = selected.len();
    if width == 0 || !n.is_multiple_of(width) || protected.len() != n || counts.len() != 4 {
        return None;
    }
    let mut work = plane(n)?;
    let mut blocked = 0u32;
    for ((dst, &p), &v) in work.iter_mut().zip(protected).zip(selected.iter()) {
        *dst = u8::from(v != 0 && p == 0);
        blocked += u32::from(p != 0);
    }
    let mut parts = Parts::default();
    scan(&mut work, width, Neighbors::Eight, 1, |part, runs| {
        parts.record(part.area, minimum as usize, runs)
    })?;
    // Commit only after every component was accounted for. Never replace
    // the user's protection plane, including values outside the selection.
    for (v, &p) in selected.iter_mut().zip(protected) {
        *v = u8::from(*v != 0 && p == 0);
    }
    for run in parts.discard {
        selected[run.range()].fill(0);
    }
    counts.copy_from_slice(&[
        parts.pixels as u32,
        blocked,
        parts.dropped as u32,
        parts.kept as u32,
    ]);
    Some(1)
}

/// The review image contains no page pixels. White means editable,
/// blue means protected, black means untouched. Output is opaque BGRA.
pub fn edit_overlay(
    width: usize,
    selected: &[u8],
    protected: &[u8],
    output: &mut [u8],
) -> Option<usize> {
    let n = selected.len();
    if n == 0
        || n > MAX_PIXELS
        || width == 0
        || !n.is_multiple_of(width)
        || protected.len() != n
        || output.len() != 4 * n
    {
        return None;
    }
    for ((pixel, &s), &p) in output
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(selected)
        .zip(protected)
    {
        let blue = 0u8.wrapping_sub(u8::from(s | p != 0));
        let white = 0u8.wrapping_sub(u8::from(s != 0));
        *pixel = [blue, white, white, 255];
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protecting_a_column_splits_a_selection_before_area_filtering() {
        let mut mask = vec![127u8; 24 * 3];
        let mut guard = vec![0; mask.len()];
        for i in [3, 27, 51] {
            guard[i] = 255;
        }
        let mut stats = [0; 4];
        assert_eq!(
            select_edit(24, &guard, &[12], &mut mask, &mut stats),
            Some(1)
        );
        assert_eq!(stats, [60, 3, 9, 1]);
        for (i, &v) in mask.iter().enumerate() {
            assert_eq!(v, u8::from(i % 24 > 3));
        }
        let mut pixels = vec![9; 4 * mask.len()];
        assert_eq!(edit_overlay(24, &mask, &guard, &mut pixels), Some(1));
        assert_eq!(
            &pixels[8..20],
            &[0, 0, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255]
        );
    }
    #[test]
    fn retains_diagonal_ink_and_stages_no_partial_result() {
        let mut mask = vec![0; 144];
        for i in (0..144).step_by(13) {
            mask[i] = 255;
        }
        let old = mask.clone();
        let mut out = [38; 4];
        let guard = [0; 144];
        for (w, k) in [(4, 0), (0, 1), (12, 11), (13, 12)] {
            assert_eq!(select_edit(w, &guard, &[k], &mut mask, &mut out), None);
            assert_eq!(mask, old);
            assert_eq!(out, [38; 4]);
        }
        assert_eq!(select_edit(12, &guard, &[12], &mut mask, &mut out), Some(1));
        assert_eq!(out, [12, 0, 0, 1]);
        let mut isolated = vec![0; 516 * 516];
        for row in isolated.as_chunks_mut::<516>().0.iter_mut().step_by(2) {
            for v in row.iter_mut().step_by(2) {
                *v = 93;
            }
        }
        let before = isolated.clone();
        let empty = vec![0; isolated.len()];
        assert!(select_edit(516, &empty, &[12], &mut isolated, &mut out).is_none());
        assert_eq!(out, [12, 0, 0, 1]);
        assert_eq!(isolated, before);
        assert_eq!(
            select_edit(516, &empty, &[1], &mut isolated, &mut out),
            Some(1)
        );
        assert_eq!(out, [258 * 258, 0, 0, 258 * 258]);
    }
}

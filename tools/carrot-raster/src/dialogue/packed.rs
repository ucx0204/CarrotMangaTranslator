//! Horizontal ink runs with a short halo. Each machine
//! word includes a copy of its neighbours' boundary pixels so the inner
//! columns can grow without carrying bits between words or wrapping rows.
use crate::{Rect, components::Run, white_paper::Region};

pub(crate) struct PackedRows<const PAD: usize> {
    pub cols: usize,
    words: Vec<u64>,
}

impl<const PAD: usize> PackedRows<PAD> {
    pub const SPAN: usize = 64 - 2 * PAD;

    pub fn new(width: usize, height: usize) -> Self {
        let cols = width.div_ceil(Self::SPAN);
        Self {
            cols,
            words: vec![0; cols * (height + 2 * PAD)],
        }
    }

    pub fn from_region(mask: Region<'_>, frame: Rect) -> Self {
        let mut packed = Self::new(frame.w, frame.h);
        packed.include(mask, frame);
        packed
    }

    pub fn include(&mut self, mask: Region<'_>, frame: Rect) {
        let Some(overlap) = frame.intersection(mask.bounds) else {
            return;
        };
        for y in overlap.rows() {
            let row = &mask.data[mask.bounds.row(y, overlap)];
            let mut x = 0;
            while let Some(skip) = row[x..].iter().position(|&v| v != 0) {
                x += skip;
                let n = row[x..]
                    .iter()
                    .position(|&v| v == 0)
                    .unwrap_or(row.len() - x);
                self.mark(y - frame.y, x + overlap.x - frame.x, n, |_, _| {});
                x += n;
            }
        }
    }

    pub fn line(&self, y: usize) -> &[u64] {
        let base = (y + PAD) * self.cols;
        &self.words[base..base + self.cols]
    }

    pub fn add_runs(&mut self, runs: &[Run], stride: usize, left: usize, top: usize) {
        for run in runs {
            let r = run.range();
            self.mark(
                r.start / stride - top,
                r.start % stride - left,
                r.len(),
                |_, _| {},
            );
        }
    }

    pub fn mark(&mut self, y: usize, x: usize, length: usize, mut observe: impl FnMut(usize, u64)) {
        let start = x + PAD;
        let end = start + length;
        let first = start.saturating_sub(2 * PAD) / Self::SPAN;
        let last = end.div_ceil(Self::SPAN).min(self.cols);
        for col in first..last {
            let lo = start.saturating_sub(Self::SPAN * col);
            let hi = (end - Self::SPAN * col).min(64);
            let bits = (u64::MAX << lo) & (u64::MAX >> (64 - hi));
            self.words[(y + PAD) * self.cols + col] |= bits;
            observe(col, bits);
        }
    }

    #[inline]
    pub fn dilated(&self, y: usize, col: usize, radius: usize) -> u64 {
        debug_assert!(radius <= PAD);
        let line = (y + PAD) * self.cols + col;
        let mut active = self.words[line];
        let mut dy = 1;
        // After each growth, add exactly the rows whose remaining
        // horizontal reach is floor(sqrt(radius² - dy²)).
        for reach in (0..radius).rev() {
            active |= (active << 1) | (active >> 1);
            while dy * dy + reach * reach <= radius * radius {
                let gap = dy * self.cols;
                active |= self.words[line - gap] | self.words[line + gap];
                dy += 1;
            }
        }
        active
    }

    /// Discrete distance thresholds can have a different horizontal
    /// reach on each pair of rows. A row joined at reach k participates
    /// in exactly k more horizontal expansions.
    #[inline]
    pub fn grown<const N: usize>(&self, y: usize, col: usize, reach: [usize; N]) -> u64 {
        debug_assert!(N <= PAD + 1 && reach[0] <= PAD);
        let i = (y + PAD) * self.cols + col;
        let mut active = self.words[i];
        let mut remaining = reach[0];
        for (dy, &n) in reach.iter().enumerate().skip(1) {
            debug_assert!(n <= remaining);
            for _ in n..remaining {
                active |= (active << 1) | (active >> 1);
            }
            remaining = n;
            let gap = dy * self.cols;
            active |= self.words[i - gap] | self.words[i + gap];
        }
        for _ in 0..remaining {
            active |= (active << 1) | (active >> 1);
        }
        active >> PAD
    }

    /// Visit clipped pixels in row order. Both the window offset and
    /// the unused tail of the last word are outside the growth calculation.
    pub fn visit(
        &self,
        window: Rect,
        bits: impl Fn(usize, usize) -> u64,
        mut sample: impl FnMut(usize, usize),
    ) {
        for y in 0..window.h {
            for col in 0..self.cols {
                let x = col * Self::SPAN;
                let n = (window.w - x).min(Self::SPAN);
                let mut active = bits(y, col) & (u64::MAX >> (64 - n));
                while active != 0 {
                    sample(
                        window.x + x + active.trailing_zeros() as usize,
                        window.y + y,
                    );
                    active &= active - 1;
                }
            }
        }
    }
}

impl PackedRows<5> {
    /// Thresholds of the eight-neighbour distance transform at 1.5,
    /// 4 and 5 px. Diagonal travel costs sqrt(2), so the outer band
    /// excludes (4, 3) and (3, 4) unlike a Euclidean disk.
    pub(crate) fn paper_bands(&self, y: usize, col: usize) -> [u64; 3] {
        [
            self.grown(y, col, [1, 1]),
            self.grown(y, col, [4, 3, 3, 2, 0]),
            self.grown(y, col, [5, 4, 4, 3, 2, 0]),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::masks::dilate_disk;

    #[test]
    fn paper_bands_match_chamfer_even_at_packed_boundaries() {
        for width in [1, 3, 53, 54, 55, 107, 108, 109, 253] {
            let height = 37;
            let mut packed = PackedRows::<5>::new(width, height);
            let mut mask = vec![0u8; width * height];
            for i in (0..mask.len()).step_by(113) {
                let n = (width - i % width).min(1 + i % 5);
                mask[i..i + n].fill(1);
                packed.mark(i / width, i % width, n, |_, _| {});
            }
            let expected = crate::masks::distances(&mask, width).unwrap();
            for (y, row) in expected.chunks_exact(width).enumerate() {
                for (col, chunk) in row.chunks(PackedRows::<5>::SPAN).enumerate() {
                    let bands = packed.paper_bands(y, col);
                    for (bits, limit) in bands.into_iter().zip([1.5, 4., 5.]) {
                        for (x, &d) in chunk.iter().enumerate() {
                            assert_eq!(bits >> x & 1 != 0, d <= limit);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn every_small_radius_matches_the_scalar_disk_through_partial_words() {
        for width in [33, 47, 48, 49, 52, 95, 96, 112, 253] {
            let height = 41;
            let mut packed = PackedRows::<8>::new(width, height);
            let mut mask = vec![0u8; width * height];
            for i in (0..mask.len()).step_by(149) {
                let n = (width - i % width).min(1 + i % 7);
                mask[i..i + n].fill(1);
                packed.mark(i / width, i % width, n, |_, _| {});
            }
            for radius in 1..=8 {
                let mut expected = vec![0; mask.len()];
                assert!(dilate_disk(&mask, width, radius, &mut expected));
                for (i, row) in expected.chunks_exact(width).enumerate() {
                    for (col, chunk) in row.chunks(PackedRows::<8>::SPAN).enumerate() {
                        let bits = packed.dilated(i, col, radius) >> 8;
                        for (x, &hit) in chunk.iter().enumerate() {
                            assert_eq!(bits >> x & 1, u64::from(hit));
                        }
                    }
                }
            }
        }
    }
}

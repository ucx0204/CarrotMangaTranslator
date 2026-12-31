//! Preserve connected ink while testing the expanded fringe against the
//! original image. Normal print radii fit in the padding of a single word.
use super::{Focus, Sample};
use crate::{
    components::{Run, plane},
    dialogue::packed::PackedRows,
    masks::dilate_disk,
    pattern::crosses_edge,
};

type Packed = PackedRows<8>;
pub(super) enum Strokes {
    Packed(Packed),
    Plane(Vec<u8>),
}

impl Strokes {
    pub fn new(w: usize, h: usize, radius: usize) -> Option<Self> {
        if radius <= 8 && w >= 32 && h >= 16 {
            Some(Self::Packed(Packed::new(w, h)))
        } else {
            plane(w * h).map(Self::Plane)
        }
    }

    pub fn add(&mut self, runs: &[Run], width: usize) {
        match self {
            Self::Packed(ink) => ink.add_runs(runs, width, 0, 0),
            Self::Plane(ink) => {
                for run in runs {
                    ink[run.range()].fill(1);
                }
            }
        }
    }

    pub fn paint<T: Copy + Into<f64>>(
        &self,
        sample: &Sample<T>,
        focus: Option<Focus>,
        radius: usize,
        limit: f64,
        out: &mut [u8],
    ) -> Option<usize> {
        let ink = match self {
            Self::Packed(ink) => ink,
            Self::Plane(ink) => {
                if radius == 0 {
                    out.copy_from_slice(ink);
                } else {
                    dilate_disk(ink, sample.width, radius, out).then_some(())?;
                    if let Some(focus) = focus {
                        sample.protect_fringe(focus, ink, out, limit);
                    }
                }
                return Some(out.iter().map(|&v| usize::from(v)).sum());
            }
        };
        // scan consumed each seed, leaving zeroes where nothing is painted.
        let mut count = 0;
        let edge = (limit * 1.2).max(24.);
        for (y, row) in out.chunks_exact_mut(sample.width).enumerate() {
            let source = ink.line(y);
            for (col, dst) in row.chunks_mut(Packed::SPAN).enumerate() {
                let mut bits = (ink.dilated(y, col, radius) >> 8) & ((1u64 << dst.len()) - 1);
                if bits == 0 {
                    continue;
                }
                if let Some(focus) = focus {
                    let x = col * Packed::SPAN;
                    let mut fringe = bits & !(source[col] >> 8);
                    if (focus.top..focus.bottom).contains(&y) {
                        let lo = focus.left.saturating_sub(x).min(dst.len());
                        let hi = focus.right.saturating_sub(x).min(dst.len());
                        if lo < hi {
                            fringe &= !((1u64 << hi) - (1u64 << lo));
                        }
                    }
                    while fringe != 0 {
                        let i = fringe.trailing_zeros() as usize;
                        fringe &= fringe - 1;
                        let v = sample.grid[y * sample.width + x + i].into();
                        if crosses_edge(
                            &sample.grid,
                            sample.width,
                            sample.height,
                            x + i,
                            y,
                            v,
                            edge,
                        ) {
                            bits &= !(1 << i);
                        }
                    }
                }
                count += bits.count_ones() as usize;
                for group in dst.chunks_mut(8) {
                    let values = &OCTET[bits as u8 as usize];
                    group.copy_from_slice(&values[..group.len()]);
                    bits >>= 8;
                }
            }
        }
        Some(count)
    }
}

// The host mask spends one byte per pixel. Expand eight adjacent bits in
// increasing x order, independent of the processor's endianness.
static OCTET: [[u8; 8]; 256] = {
    let mut rows = [[0; 8]; 256];
    let mut i = 0;
    while i < 256 {
        let mut x = 0;
        while x < 8 {
            rows[i][x] = ((i >> x) & 1) as u8;
            x += 1;
        }
        i += 1;
    }
    rows
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::components::{Neighbors, scan};

    #[test]
    fn fringe_protection_matches_the_plane_at_crop_and_focus_boundaries() {
        let (width, height) = (163, 47);
        let n = width * height;
        let grid = (0..n)
            .map(|i| ((i * 73 + i / width * 13) % 256) as u8)
            .collect();
        let field = Sample::measure(width, grid, [255; 3], |v| v * 255.);
        let seed: Vec<_> = (0..n)
            .map(|i| u8::from(i % 331 <= 2 || i % 245 == 13))
            .collect();
        let mut packed = Strokes::new(width, height, 8).unwrap();
        let plane = Strokes::Plane(seed.clone());
        scan(&mut seed.clone(), width, Neighbors::Eight, 1, |_, runs| {
            packed.add(runs, width);
            Some(())
        })
        .unwrap();
        for radius in 0..=8 {
            for bounds in [
                &[][..],
                &[0., 0., 163., 47.],
                &[21.1, 6., 96., 23.5],
                &[99., 1., 22., 20.],
            ] {
                let focus = Focus::from_limits(bounds, width, height).unwrap();
                let mut dense = vec![0; n];
                let mut bits = vec![0; n];
                let expected = plane.paint(&field, focus, radius, 35., &mut dense);
                assert_eq!(
                    packed.paint(&field, focus, radius, 35., &mut bits),
                    expected
                );
                assert_eq!(dense, bits);
            }
        }
    }
}

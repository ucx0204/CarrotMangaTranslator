//! When both source rows have a solid positive center, column signs
//! determine most of the output. Evaluate the original bilinear expression
//! only at the uncertain edges. Fragmented rows keep the dense row cache.
use super::Interpolation;

#[derive(Clone, Copy, Default)]
struct Band {
    outer: [usize; 2],
    inner: [usize; 2],
}

impl Band {
    fn read(source: &[f32], columns: &[Interpolation]) -> Self {
        let first = columns[0].before;
        let samples = &source[first..=columns[columns.len() - 1].after];
        let Some(left) = samples.iter().position(|&v| v > 0.) else {
            return Self::default();
        };
        let right = samples.iter().rposition(|&v| v > 0.).unwrap() + 1;
        // Infinite samples at a zero-weight corner may produce NaN.
        // Admit a span only if every positive pair has finite endpoints.
        let mut solid = true;
        for &value in &samples[left..right] {
            solid &= (value > 0.) & value.is_finite();
        }
        if !solid {
            return Self {
                outer: [0, columns.len()],
                inner: [0, 0],
            };
        }
        let start = first + left;
        let end = first + right;
        Self {
            outer: [
                columns.partition_point(|c| c.after < start),
                columns.partition_point(|c| c.before < end),
            ],
            inner: [
                columns.partition_point(|c| c.before < start),
                columns.partition_point(|c| c.after < end),
            ],
        }
    }
}

pub(super) struct SolidRows {
    source: [(usize, Band); 2],
}

impl SolidRows {
    pub(super) fn new() -> Self {
        Self {
            source: [(usize::MAX, Band::default()); 2],
        }
    }

    pub(super) fn paint(
        &mut self,
        logits: &[f32],
        stride: usize,
        row: Interpolation,
        columns: &[Interpolation],
        target: &mut [u8],
    ) -> Option<bool> {
        let [a, b] = [row.before, row.after].map(|i| {
            let entry = &mut self.source[i % 2];
            if entry.0 != i {
                *entry = (i, Band::read(&logits[i * stride..], columns));
            }
            entry.1
        });
        if a.outer[1] == 0 && b.outer[1] == 0 {
            target.fill(0);
            return Some(false);
        }
        let left = a.inner[0].max(b.inner[0]);
        let right = a.inner[1].min(b.inner[1]);
        if left >= right {
            return None;
        }

        // Every corner in the intersection is strictly positive. Outside
        // the union no corner is positive, including at clipped grid edges.
        let start = a.outer[0].min(b.outer[0]);
        let end = a.outer[1].max(b.outer[1]);
        target[..start].fill(0);
        target[left..right].fill(1);
        target[end..].fill(0);
        let above = &logits[row.before * stride..][..stride];
        let below = &logits[row.after * stride..][..stride];
        for range in [start..left, right..end] {
            for (&col, dst) in columns[range.clone()].iter().zip(&mut target[range]) {
                *dst = u8::from(col.positive_at(above, below, row.fraction));
            }
        }
        Some(true)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{InstanceGrid, rasterize_instance, threshold_instance};
    use crate::Rect;

    #[test]
    fn band_edges_and_empty_strip_rows_match_bilinear_union() {
        for (columns, rows, first, kept) in [
            (1, 7, 0, 7),
            (29, 35, 4, 27),
            (83, 31, 0, 31),
            (207, 226, 1, 218),
        ] {
            let grid = InstanceGrid {
                page_width: 183,
                page_height: 159,
                columns,
                rows,
                first,
                strip_y: 7,
                strip_height: 141,
            };
            for exceptional in [0., f32::NAN, -1., f32::INFINITY, -f32::INFINITY] {
                let logits: Vec<_> = (0..columns * kept)
                    .map(|i| {
                        let (x, y) = (i % columns, i / columns);
                        if y % 13 == 1 {
                            return 0.;
                        }
                        if x == columns / 2 && y % 5 == 0 {
                            return exceptional;
                        }
                        if x < y % 9 || x + y % 7 >= columns {
                            -0.125
                        } else if y % 4 == 0 {
                            f32::from_bits(1)
                        } else {
                            ((i * 113 + 5) % 257) as f32 / 256.
                        }
                    })
                    .collect();
                for crop in [
                    Rect {
                        x: 0,
                        y: 0,
                        w: 183,
                        h: 159,
                    },
                    Rect {
                        x: 16,
                        y: 5,
                        w: 89,
                        h: 121,
                    },
                    Rect {
                        x: 75,
                        y: 23,
                        w: 17,
                        h: 34,
                    },
                ] {
                    let mut expected = vec![0; crop.w * crop.h];
                    let mut actual = vec![97; expected.len()];
                    let positive = rasterize_instance(&logits, grid, crop, crop, &mut expected);
                    assert_eq!(
                        threshold_instance(&logits, grid, crop, &mut actual),
                        positive
                    );
                    assert_eq!(actual, expected);
                }
            }
        }
    }
}

//! Native-resolution closing for Qwen's guide mask. The outer and inner
//! expansions are circular. The erosion between them uses the eight-neighbor
//! *chamfer* distance of the page-layout code, not another Euclidean disk.
//!
//! Only a threshold is needed here. Intersecting rows of runs avoids the
//! full float distance plane and the per-pixel forward/backward recurrence.

use crate::{components::plane, masks::dilate_disk};
const MAX_RAD: usize = 18;

#[derive(Clone, Copy)]
struct Span {
    left: usize,
    right: usize,
}

impl Span {
    fn inner(self, d: usize) -> Option<Self> {
        if self.right - self.left <= 2 * d {
            return None;
        }
        Some(Self {
            left: self.left + d,
            right: self.right - d,
        })
    }
}

struct Rows {
    runs: Vec<Span>,
    first: Vec<usize>,
}

impl Rows {
    fn from_mask(mask: &[u8], width: usize) -> Option<Self> {
        let mut runs = vec![];
        let mut first = Vec::with_capacity(mask.len() / width + 1);
        for row in mask.chunks_exact(width) {
            first.push(runs.len());
            let mut i = 0;
            while i < width {
                while i + 8 <= width && row[i..i + 8] == [0; 8] {
                    i += 8;
                }
                while i < width && row[i] == 0 {
                    i += 1;
                }
                if i == width {
                    break;
                }
                let start = i;
                while i + 8 <= width && row[i..i + 8] == [1; 8] {
                    i += 8;
                }
                while i < width && row[i] != 0 {
                    i += 1;
                }
                // The outermost pixel always has zero clearance. Clip it
                // away before shrinking the intervals on every row.
                let left = start.max(1);
                let right = i.min(width - 1);
                if right > left {
                    if runs.len() >= 262144 {
                        return None;
                    }
                    runs.push(Span { left, right });
                }
            }
        }
        first.push(runs.len());
        Some(Self { runs, first })
    }

    fn at(&self, y: usize) -> &[Span] {
        &self.runs[self.first[y]..self.first[y + 1]]
    }
}

// For integer radii through 18, an axial path lands exactly on each
// boundary. Every mixed path is separated from the nearest integer by
// more than the accumulated rounding of the float32 distance passes.
fn reaches(margin: usize) -> [usize; MAX_RAD + 1] {
    let mut table = [0; MAX_RAD + 1];
    for (dy, d) in table[..=margin].iter_mut().enumerate() {
        for dx in (0..=margin).rev() {
            let cost = dx.abs_diff(dy) as f64 + std::f64::consts::SQRT_2 * dx.min(dy) as f64;
            if cost <= margin as f64 {
                *d = dx;
                break;
            }
        }
    }
    table
}

// Both lists are sorted with disjoint intervals. One source span can
// intersect several neighbor spans, and vice versa.
fn keep(candidates: &mut Vec<Span>, row: &[Span], extent: usize, work: &mut Vec<Span>) {
    work.clear();
    let mut i = 0;
    for &item in row {
        let Some(inner) = item.inner(extent) else {
            continue;
        };
        while let Some(&t) = candidates.get(i) {
            if t.left >= inner.right {
                break;
            }
            let left = t.left.max(inner.left);
            let right = t.right.min(inner.right);
            if right > left {
                work.push(Span { left, right });
            }
            if t.right > inner.right {
                break;
            }
            i += 1;
        }
        if i == candidates.len() {
            break;
        }
    }
    std::mem::swap(candidates, work);
}

fn close_interior(width: usize, expanded: &[u8], margin: usize, closed: &mut [u8]) -> Option<()> {
    let h = expanded.len() / width;
    if width <= 2 * margin + 2 || h <= 2 * margin + 2 {
        return Some(());
    }
    let rows = Rows::from_mask(expanded, width)?;
    let reach = reaches(margin);
    let mut candidates = Vec::new();
    let mut work = Vec::new();
    for y in margin + 1..h - margin - 1 {
        candidates.clear();
        candidates.extend(rows.at(y).iter().filter_map(|s| s.inner(margin)));
        for (dy, &dx) in reach[1..=margin].iter().enumerate() {
            if candidates.is_empty() {
                break;
            }
            keep(&mut candidates, rows.at(y - 1 - dy), dx, &mut work);
            keep(&mut candidates, rows.at(y + 1 + dy), dx, &mut work);
        }
        let start = y * width;
        for span in &candidates {
            closed[start + span.left..start + span.right].fill(1);
        }
    }
    Some(())
}

/// Always keep the original selected strokes, including on the page edge.
/// The host decides which masks are eligible and derives the radii.
pub fn condition(width: usize, stencil: &[u8], plan: &[u32], out: &mut [u8]) -> Option<usize> {
    let &[radius @ 2..=9] = plan else {
        return None;
    };
    let r = radius as usize;
    if width == 0
        || width > 65535
        || !stencil.len().is_multiple_of(width)
        || stencil.len() / width > 65535
        || out.len() != stencil.len()
    {
        return None;
    }
    let mut closed = plane(stencil.len())?;
    if !dilate_disk(stencil, width, 2 * r, out) {
        return None;
    }
    closed.copy_from_slice(stencil);
    close_interior(width, out, 2 * r, &mut closed)?;
    dilate_disk(&closed, width, r, out).then_some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::masks::boundary_distances;

    #[test]
    fn exact_closing_keeps_edges_holes_and_diagonals() {
        let mut seed = 37u32;
        for (w, h) in [(1, 1), (4, 81), (53, 100), (212, 97), (255, 513)] {
            let mask: Vec<_> = (0..w * h)
                .map(|i| {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    if i % w == (i / w) % w
                        || (i % w > 19 && i % w < 28 && i / w % 60 < 34)
                        || seed % 991 < 2
                    {
                        255
                    } else {
                        0
                    }
                })
                .collect();
            for r in 2..=9 {
                let mut scratch = vec![0; mask.len()];
                let mut clearance = vec![0.; mask.len()];
                let mut actual = vec![9; mask.len()];
                assert!(dilate_disk(&mask, w, 2 * r, &mut scratch));
                assert!(boundary_distances(&scratch, w, &mut clearance));
                let closed: Vec<_> = mask
                    .iter()
                    .zip(clearance)
                    .map(|(&bit, d)| u8::from(bit != 0 || d > (2 * r) as f32))
                    .collect();
                assert!(dilate_disk(&closed, w, r, &mut scratch));
                assert_eq!(condition(w, &mask, &[r as u32], &mut actual), Some(1));
                assert!(actual == scratch, "{w}x{h}, radius={r}");
            }
        }
    }
}

//! Keep opacity and the two distance sweeps only where they can affect the
//! printed word. A distance step costs at least twelve units, so every
//! path reaching the rim stays within ceil(rim + 0.5) pixels of its seed.
//! Beyond those rows, inverse distances are zero on every omitted pixel.
use crate::{OUTSIDE, SEEDS, ink_distances, rgba::Pixel};
use std::ops::Range;

#[derive(Clone, Copy)]
struct Span {
    left: usize,
    right: usize,
    offset: usize,
}

impl Span {
    fn range(self) -> Range<usize> {
        self.offset..self.offset + (self.right - self.left)
    }
}

fn regions(width: usize, mask: &[u8], pad: usize) -> Vec<Span> {
    let h = mask.len() / width;
    // Tiny layers and exceptionally wide keylines are cheaper with the
    // regular full sweep. Keep its far-distance sentinel for arbitrary rims.
    if width < 64 || h < 16 || mask.len() < 16384 || pad > 64 {
        return Vec::new();
    }
    let mut rows = vec![
        Span {
            left: width,
            right: 0,
            offset: 0
        };
        h
    ];
    for (y, src) in mask.chunks_exact(width).enumerate() {
        let Some(first) = src.iter().position(|&a| a != 0) else {
            continue;
        };
        let last = src.iter().rposition(|&a| a != 0).unwrap_or(first);
        let left = first.saturating_sub(pad);
        let right = width.min(last + 1 + pad);
        for span in &mut rows[y.saturating_sub(pad)..h.min(y + 1 + pad)] {
            span.left = span.left.min(left);
            span.right = span.right.max(right);
        }
    }
    let mut size = 0;
    for span in &mut rows {
        if span.right == 0 {
            span.left = 0;
        }
        span.offset = size;
        size += span.right - span.left;
    }
    if size * 10 > mask.len() * 9 {
        Vec::new()
    } else {
        rows
    }
}

pub(super) struct Coverage {
    w: usize,
    rows: Vec<Span>,
    mask: Vec<u8>,
}
impl Coverage {
    pub(super) fn new(w: usize, mut mask: Vec<u8>, rim: f64) -> Self {
        let rows = regions(w, &mask, (rim + 0.5).ceil() as usize);
        // Pack into the front of the original plane. Each destination is
        // before its source, including when a word reaches the page edge.
        if let Some(last) = rows.last() {
            for (y, row) in rows.iter().enumerate() {
                mask.copy_within(y * w + row.left..y * w + row.right, row.offset);
            }
            mask.truncate(last.range().end);
        }
        Self { w, rows, mask }
    }
    pub(super) fn mask(&self) -> &[u8] {
        &self.mask
    }

    fn sweep<const INSIDE: bool, const REVERSE: bool>(&self, d: &mut [u16], edge: &mut [u16]) {
        let h = self.rows.len();
        let blank = if INSIDE { 0 } else { OUTSIDE };
        for i in 0..h {
            let y = if REVERSE { h - i - 1 } else { i };
            let span = self.rows[y];
            let row = &mut d[span.range()];
            // Only the actual image border keeps its initial seed. At a
            // packed boundary, use the value from the adjacent blank pixel.
            if y > 0 && y + 1 < h && !row.is_empty() {
                let left = span.left.max(1);
                let right = span.right.min(self.w - 1);
                let mut near = if REVERSE && span.right == self.w {
                    row[row.len() - 1]
                } else if !REVERSE && span.left == 0 {
                    row[0]
                } else {
                    blank
                };
                let current = &mut row[left - span.left..right - span.left];
                let values = current.iter_mut().zip(edge[left - 1..right + 1].windows(3));
                let step = |(dst, tri): (&mut u16, &[u16])| {
                    if INSIDE && *dst <= 12 {
                        near = *dst;
                        return;
                    }
                    near = (*dst)
                        .min(near + 12)
                        .min(tri[1] + 12)
                        .min(tri[0].min(tri[2]) + 17);
                    *dst = near;
                };
                if REVERSE {
                    values.rev().for_each(step);
                } else {
                    values.for_each(step);
                }
            }
            edge.fill(blank);
            edge[span.left..span.right].copy_from_slice(row);
        }
    }

    pub(super) fn depth<const INSIDE: bool>(&self, d: &mut [u16]) {
        if self.rows.is_empty() {
            ink_distances(&self.mask, self.w, INSIDE, d);
            return;
        }
        let bias = if INSIDE { 255 } else { 0 };
        for (dst, &a) in d.iter_mut().zip(&self.mask) {
            *dst = SEEDS[usize::from(a ^ bias)];
        }
        let mut edge = vec![0; self.w];
        self.sweep::<INSIDE, false>(d, &mut edge);
        self.sweep::<INSIDE, true>(d, &mut edge);
    }

    pub(super) fn paint(
        &self,
        pixels: &mut [Pixel],
        depth: &[u16],
        mut visit: impl FnMut(usize, &mut Pixel, u8, u16),
    ) {
        let mut line = |start: usize, range: Range<usize>| {
            let layer = &mut pixels[start..start + range.len()];
            let alpha = &self.mask[range.clone()];
            for (j, ((p, &a), &d)) in layer.iter_mut().zip(alpha).zip(&depth[range]).enumerate() {
                visit(start + j, p, a, d);
            }
        };
        if self.rows.is_empty() {
            line(0, 0..self.mask.len());
            return;
        }
        for (y, row) in self.rows.iter().enumerate() {
            line(y * self.w + row.left, row.range());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn compare<const INSIDE: bool>(cover: &Coverage, mask: &[u8], rim: f64) {
        let mut dense = vec![0; mask.len()];
        assert!(ink_distances(mask, cover.w, INSIDE, &mut dense));
        let mut packed = vec![0; cover.mask().len()];
        cover.depth::<INSIDE>(&mut packed);
        let mut restored = vec![if INSIDE { 0 } else { OUTSIDE }; mask.len()];
        let mut pixels = vec![[0; 4]; mask.len()];
        cover.paint(&mut pixels, &packed, |i, _, a, d| {
            assert_eq!(a, mask[i]);
            restored[i] = d;
        });
        let cutoff = if INSIDE {
            OUTSIDE
        } else {
            ((rim + 0.5) * 12.).ceil() as u16
        };
        for (i, (&full, &sparse)) in dense.iter().zip(&restored).enumerate() {
            assert_eq!(
                full.min(cutoff),
                sparse.min(cutoff),
                "pixel {i} at rim {rim}"
            );
        }
    }

    #[test]
    fn cropped_distances_match_full_sweeps_at_gaps_edges_and_partial_pixels() {
        let (w, h) = (157, 183);
        let mut mask = vec![0; w * h];
        for y in 21..51 {
            let x = 2 * y - 4;
            mask[y * w + x..y * w + x + 11].fill(if y % 2 == 0 { 255 } else { 169 });
            mask[y * w + x - 1] = 47;
            mask[y * w + x + 11] = 48;
        }
        for i in [0, w - 1, w * (h - 1), w * h - 1, w * 71, w * 105 - 1] {
            mask[i] = 239;
        }
        for rim in [0., 0.499, 1.25, 7.9, 9.5, 27.25] {
            let cover = Coverage::new(w, mask.clone(), rim);
            assert!(cover.mask().len() < mask.len());
            compare::<true>(&cover, &mask, rim);
            compare::<false>(&cover, &mask, rim);
        }
    }
}

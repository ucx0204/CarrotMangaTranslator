//! Gradient paper after the colour fit. Preserve independent dotted rules
//! and give the host the exact ink that its per-reading review will inspect.
//! All rectangles are local, except page-anchored clip and paste operations.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, scan},
    dialogue::{alignment, compact},
    dilate_disk,
    pattern::rows,
    stroke::ink_pixels,
};

struct Selection<'a> {
    residual: &'a [u8],
    width: usize,
    word: Rect,
    ink: &'a mut [u8],
    captured: usize,
    rejected: usize,
}
impl Selection<'_> {
    fn accept(&mut self, part: Component, runs: &[Run]) {
        let (mut inside, mut bold, mut selected_bold) = (0, 0, 0);
        for i in ink_pixels(runs) {
            let dark = usize::from(self.residual[i] > 50);
            bold += dark;
            if self.word.contains(i % self.width, i / self.width, 0) {
                inside += 1;
                selected_bold += dark;
            }
        }
        if inside == 0 || bold < 2 {
            return;
        }
        if part.margin(self.width, self.ink.len() / self.width) <= 1
            || (inside as f64) < 0.72 * part.area as f64
        {
            self.rejected += selected_bold;
            return;
        }
        self.captured += bold;
        for run in runs {
            self.ink[run.range()].fill(1);
        }
    }
    fn valid(&self) -> bool {
        self.captured >= 12 && self.rejected as f64 <= 8.0_f64.max(0.045 * self.captured as f64)
    }
}

/// Defer just the small marks until their alignment is known. Large strokes
/// go straight to the output without a bounding-box allocation for each.
pub fn recover(
    width: usize,
    residual: &[u8],
    selection: &[u32],
    ink: &mut [u8],
    data: &mut [u8],
    protected: &mut [u8],
) -> Option<usize> {
    let n = residual.len();
    let word = Rect::read(selection)?;
    if width == 0
        || n > 260_000
        || !n.is_multiple_of(width)
        || !word.inside(width, n / width)
        || selection.len() != 4
        || ink.len() != n
        || data.len() != n
        || protected.len() != n
    {
        return None;
    }
    for (bit, &value) in data.iter_mut().zip(residual) {
        *bit = u8::from(value > 14);
    }
    ink.fill(0);
    protected.fill(0);
    let mut field = Selection {
        residual,
        width,
        word,
        ink,
        captured: 0,
        rejected: 0,
    };
    let mut small = Vec::new();
    let mut spans = Vec::new();
    let mut ends = Vec::new();
    scan(data, width, Neighbors::Eight, 1, |part, runs| {
        if compact(part) {
            small.push(part);
            spans.extend_from_slice(runs);
            ends.push(spans.len());
        } else {
            field.accept(part, runs);
        }
        Some(())
    })?;
    let aligned = alignment(&small);
    let mut marked = false;
    let mut offset = 0;
    for (part, end) in small.into_iter().zip(ends) {
        let runs = &spans[offset..end];
        if aligned(part) {
            marked = true;
            for run in runs {
                protected[run.range()].fill(1);
            }
        } else {
            field.accept(part, runs);
        }
        offset = end;
    }
    if !field.valid() {
        return Some(0);
    }
    dilate_disk(ink, width, 3, data).then_some(1 + usize::from(marked))
}

#[derive(Clone, Copy)]
enum Pattern {
    Solid,
    Gradient,
    Rows,
    Columns,
}

struct Patch<'a> {
    bounds: Rect,
    stride: usize,
    pattern: Pattern,
    pixels: &'a [u8],
}

impl<'a> Patch<'a> {
    fn read(
        stride: usize,
        page: &[u8],
        mask: &[u8],
        pixels: &'a [u8],
        words: &[u32],
    ) -> Option<Self> {
        let bounds = Rect::read(words)?;
        let n = bounds.pixels()?;
        if n != mask.len()
            || bounds.x + bounds.w > stride
            || n > crate::components::MAX_PIXELS
            || pixels.is_empty()
            || !pixels.len().is_multiple_of(3)
        {
            return None;
        }
        rows(page, stride, bounds.w, n)?;
        let pattern = match words.get(4)? {
            0 if pixels.len() == 3 => Pattern::Solid,
            0 if pixels.len() == 3 * n => Pattern::Gradient,
            1 => Pattern::Rows,
            2 => Pattern::Columns,
            _ => return None,
        };
        Some(Self {
            bounds,
            stride,
            pattern,
            pixels,
        })
    }

    #[inline]
    fn pixel(&self, index: usize) -> usize {
        let w = self.bounds.w;
        4 * ((index / w) * self.stride + index % w)
    }

    #[inline]
    fn color(&self, index: usize) -> usize {
        let r = self.bounds;
        match self.pattern {
            Pattern::Solid => 0,
            Pattern::Gradient => 3 * index,
            Pattern::Rows => 3 * index % self.pixels.len(),
            Pattern::Columns => 3 * (index % r.w * r.h + index / r.w) % self.pixels.len(),
        }
    }

    fn bold(&self, bitmap: &[u8], i: usize) -> bool {
        if matches!(self.pattern, Pattern::Rows | Pattern::Columns) {
            return true;
        }
        let q = self.color(i);
        let p = self.pixel(i);
        (0..3).any(|c| self.pixels[q + c].abs_diff(bitmap[p + c]) > 36)
    }
}

/// No page write before all lengths, orientation and strided edges validate.
/// BGR passes through exactly; the existing alpha belongs to the page.
pub fn paste(
    stride: usize,
    mask: &[u8],
    pixels: &[u8],
    words: &[u32],
    page: &mut [u8],
) -> Option<usize> {
    if words.len() != 5 {
        return None;
    }
    let patch = Patch::read(stride, page, mask, pixels, words)?;
    for (i, &bit) in mask.iter().enumerate() {
        if bit == 0 {
            continue;
        }
        let q = patch.color(i);
        let p = patch.pixel(i);
        page[p..p + 3].copy_from_slice(&pixels[q..q + 3]);
    }
    Some(1)
}

/// A removed bold pixel vetoes the patch, whether it was removed by the
/// peer pass or by the owner boundary. The destination is a private
/// candidate mask and is discarded when the patch is vetoed.
pub fn clip(
    stride: usize,
    bitmap: &[u8],
    source: &[u8],
    pixels: &[u8],
    words: &[u32],
    owner: &[u8],
    data: &mut [u8],
) -> Option<usize> {
    let patch = Patch::read(stride, bitmap, source, pixels, words)?;
    let frame = patch.bounds;
    if source.len() != data.len() {
        return None;
    }
    let region = match words.len() {
        5 => None,
        9 => {
            let r = Rect::read(&words[5..])?;
            if r.pixels()? != owner.len() {
                return None;
            }
            Some(r)
        }
        _ => return None,
    };
    if region.is_none() && data == source {
        return Some(1);
    }
    // Keep the owner intersection in page coordinates, but walk both
    // masks by row. Only a removed pixel needs a page offset and colour.
    let overlap = region.and_then(|r| frame.intersection(r));
    for (y, line) in frame.rows().zip(data.chunks_exact_mut(frame.w)) {
        let base = (y - frame.y) * frame.w;
        let (start, accepted) = match (region, overlap) {
            (Some(r), Some(span)) if span.rows().contains(&y) => {
                (span.x - frame.x, &owner[r.row(y, span)])
            }
            _ => (0, &[][..]),
        };
        for (x, (bit, &original)) in line.iter_mut().zip(&source[base..]).enumerate() {
            let candidate = *bit != 0;
            if !candidate && original == 0 {
                continue;
            }
            if candidate
                && region.is_some()
                && accepted.get(x.wrapping_sub(start)).copied().unwrap_or(0) == 0
            {
                *bit = 0;
            }
            if *bit == 0 && patch.bold(bitmap, base + x) {
                return Some(0);
            }
        }
    }
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_tiles_never_touch_padding_or_alpha() {
        let mut dst = [9; 36];
        let words = [1, 0, 3, 2, 0];
        assert_eq!(paste(5, &[1; 6], &[3; 4], &words, &mut dst[..32]), None);
        assert_eq!(paste(5, &[1; 6], &[3; 3], &words, &mut dst[..30]), None);
        assert_eq!(dst, [9; 36]);
        assert_eq!(paste(5, &[1; 6], &[3; 3], &words, &mut dst[..32]), Some(1));
        assert_eq!(&dst[12..20], &[9; 8]);
        assert_eq!(dst[23], 9);
        assert_eq!(dst[24], 3);
    }

    #[test]
    fn distinguish_peer_removal_and_owner_rejection() {
        let mut data = [1; 6];
        let words = [1, 0, 3, 2, 0, 2, 0, 2, 2];
        assert_eq!(
            clip(
                5, &[200; 32], &[1; 6], &[236; 3], &words, &[1; 4], &mut data
            ),
            Some(1)
        );
        assert_eq!(data, [0, 1, 1, 0, 1, 1]);
        assert_eq!(
            clip(
                5,
                &[200; 32],
                &[1; 6],
                &[237; 3],
                &words[..5],
                &[0],
                &mut data
            ),
            Some(0)
        );
    }
}

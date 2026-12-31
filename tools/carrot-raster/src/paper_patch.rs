//! Gradient paper after the colour fit. Preserve independent dotted rules
//! and give the host the exact ink that its per-reading review will inspect.
//! All rectangles are local, except page-anchored clip and paste operations.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, marked_bytes, scan},
    dialogue::{alignment, compact},
    dilate_disk,
    pattern::rows,
    stroke::ink_pixels,
};

struct Selection<'a> {
    residual: Option<&'a [u8]>,
    width: usize,
    word: Rect,
    ink: &'a mut [u8],
    captured: usize,
    rejected: usize,
}
impl Selection<'_> {
    fn overlap(&self, runs: &[Run], residual: &[u8]) -> (usize, usize) {
        let mut inside = 0;
        let mut selected_bold = 0;
        for run in runs {
            let r = run.range();
            let y = r.start / self.width;
            if !self.word.rows().contains(&y) {
                continue;
            }
            let first = y * self.width + self.word.x;
            let start = r.start.max(first);
            let end = r.end.min(first + self.word.w);
            if start < end {
                inside += end - start;
                selected_bold += residual[start..end].iter().filter(|&&v| v > 50).count();
            }
        }
        (inside, selected_bold)
    }

    fn accept(&mut self, part: Component, runs: &[Run]) {
        let Some(span) = self.word.intersection(part.rect()) else {
            return;
        };
        let residual = self.residual.unwrap_or(self.ink);
        let bold = ink_pixels(runs).filter(|&i| residual[i] > 50).count();
        if bold < 2 {
            return;
        }
        // Complete letters require no per-pixel coordinate calculation.
        let (inside, selected_bold) = if span == part.rect() {
            (part.area, bold)
        } else {
            self.overlap(runs, residual)
        };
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
    fn select(&mut self, data: &mut [u8], mut protect: impl FnMut(Component)) -> Option<Vec<Run>> {
        let mut small = Vec::new();
        let mut spans = Vec::new();
        let mut ends = Vec::new();
        scan(data, self.width, Neighbors::Eight, 1, |part, runs| {
            if compact(part) {
                small.push(part);
                spans.extend_from_slice(runs);
                ends.push(spans.len());
            } else {
                self.accept(part, runs);
            }
            Some(())
        })?;
        let aligned = alignment(&small);
        let mut marked = 0;
        let mut offset = 0;
        for (part, end) in small.into_iter().zip(ends) {
            if aligned(part) {
                protect(part);
                // Reuse the consumed prefix for the sparse protected runs.
                spans.copy_within(offset..end, marked);
                marked += end - offset;
            } else {
                self.accept(part, &spans[offset..end]);
            }
            offset = end;
        }

        spans.truncate(marked);
        Some(spans)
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
    recover_ink(width, residual, selection, ink, data, Some(protected))
}

/// If no separate protection plane was requested, label repeated marks
/// with 2 in the ink output only after the selected strokes were dilated.
pub(crate) fn recover_ink(
    width: usize,
    residual: &[u8],
    selection: &[u32],
    ink: &mut [u8],
    data: &mut [u8],
    protected: Option<&mut [u8]>,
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
        || protected.as_ref().is_some_and(|mask| mask.len() != n)
    {
        return None;
    }
    for (bit, &value) in data.iter_mut().zip(residual) {
        *bit = u8::from(value > 14);
    }
    ink.fill(0);
    let mut field = Selection {
        residual: Some(residual),
        width,
        word,
        ink,
        captured: 0,
        rejected: 0,
    };
    let marks = field.select(data, |_| {})?;
    if !field.valid() {
        return Some(0);
    }
    if !dilate_disk(ink, width, 3, data) {
        return None;
    }
    let (mask, level) = if let Some(plane) = protected {
        plane.fill(0);
        (plane, 1)
    } else {
        (ink, 2)
    };
    for run in &marks {
        mask[run.range()].fill(level);
    }
    Some(1 + usize::from(!marks.is_empty()))
}

/// A retry without a review hook needs only its final ink mask. The
/// colour fit wrote its errors directly into data. Keep just the two
/// contrast predicates, then let each accepted component replace its
/// own high bit by 1. Disjoint components never read a prior selection.
pub(super) fn retry_ink(
    width: usize,
    word: Rect,
    data: &mut [u8],
    ink: &mut [u8],
    mut singleton: impl FnMut(usize),
) -> Option<usize> {
    if width == 0
        || data.len() != ink.len()
        || !data.len().is_multiple_of(width)
        || data.len() > 260_000
        || !word.inside(width, data.len() / width)
    {
        return None;
    }
    for (residual, sample) in data.iter_mut().zip(ink.iter_mut()) {
        *sample = u8::from(*residual > 50) << 7;
        *residual = u8::from(*residual > 14);
    }
    let mut field = Selection {
        residual: None,
        width,
        word,
        ink,
        captured: 0,
        rejected: 0,
    };
    let marks = field.select(data, |part| {
        if part.area == 1 {
            singleton(part.top * width + part.left);
        }
    })?;
    if !field.valid() {
        return Some(0);
    }
    for value in ink.iter_mut() {
        *value &= 1;
    }
    if !dilate_disk(ink, width, 3, data) {
        return None;
    }
    for run in &marks {
        data[run.range()].fill(0);
    }
    Some(1 + usize::from(!marks.is_empty()))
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

    // A fresh candidate with no peer exclusions has only one source of
    // removed strokes. Compare eight mask bytes at once, checking colour
    // only at actual removals and preserving the first veto in row order.
    fn constrain(&self, bitmap: &[u8], region: Rect, owner: &[u8], data: &mut [u8]) -> bool {
        let frame = self.bounds;
        let overlap = frame.intersection(region);
        for (y, line) in frame.rows().zip(data.chunks_exact_mut(frame.w)) {
            let base = (y - frame.y) * frame.w;
            let (left, accepted) = match overlap {
                Some(span) if span.rows().contains(&y) => {
                    (span.x - frame.x, &owner[region.row(y, span)])
                }
                _ => (0, &[][..]),
            };
            for (index, chunk) in line.chunks_mut(8).enumerate() {
                let start = index * 8;
                if let Some(&bits) = chunk.first_chunk::<8>() {
                    if bits == [0; 8] {
                        continue;
                    }
                    if let Some(permitted) = accepted
                        .get(start.wrapping_sub(left)..)
                        .and_then(|row| row.first_chunk::<8>())
                        && marked_bytes(bits) & !marked_bytes(*permitted) == 0
                    {
                        continue;
                    }
                }
                for (j, bit) in chunk.iter_mut().enumerate() {
                    let x = start + j;
                    if *bit == 0 || accepted.get(x.wrapping_sub(left)).is_some_and(|v| *v != 0) {
                        continue;
                    }
                    *bit = 0;
                    if self.bold(bitmap, base + x) {
                        return false;
                    }
                }
            }
        }
        true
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
    clip_mask(stride, bitmap, Some(source), pixels, words, owner, data)
}

pub(crate) fn clip_mask(
    stride: usize,
    bitmap: &[u8],
    source: Option<&[u8]>,
    pixels: &[u8],
    words: &[u32],
    owner: &[u8],
    data: &mut [u8],
) -> Option<usize> {
    let patch = Patch::read(stride, bitmap, data, pixels, words)?;
    let frame = patch.bounds;
    if source.is_some_and(|mask| mask.len() != data.len()) {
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
    let Some(source) = source.filter(|mask| *mask != data) else {
        let allowed = region.is_none_or(|r| patch.constrain(bitmap, r, owner, data));
        return Some(usize::from(allowed));
    };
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
    fn recycling_handles_contrast_thresholds_and_deferred_dotted_components() {
        let (width, height) = (91, 119);
        let mut source = vec![14u8; width * height];
        let word = Rect {
            x: 8,
            y: 7,
            w: 72,
            h: 99,
        };
        let mut dots = Vec::new();
        for y in (11..99).step_by(8) {
            for x in (10..76).step_by(9) {
                for v in 0..6 {
                    let i = (y + v) * width + x;
                    source[i..i + 6].copy_from_slice(&[15, 50, 51, 135, 51, 51]);
                }
            }
        }
        for y in [17, 23, 29, 35] {
            for x in [17, 26, 35, 44] {
                let i = y * width + x;
                dots.push(i);
                source[i] = 51;
            }
        }
        let mut ink = vec![0; source.len()];
        let mut mask = ink.clone();
        let mut marks = ink.clone();
        let status = recover(
            width,
            &source,
            &[8, 7, 72, 99],
            &mut ink,
            &mut mask,
            &mut marks,
        );
        assert_eq!(status, Some(2));
        for (v, mark) in mask.iter_mut().zip(marks) {
            if mark != 0 {
                *v = 0;
            }
        }
        let mut reading = source.clone();
        let mut recycled = vec![237; source.len()];
        let mut found = Vec::new();
        assert_eq!(
            retry_ink(width, word, &mut reading, &mut recycled, |i| found.push(i)),
            status
        );
        assert_eq!(found, dots);
        assert_eq!(reading, mask);
        assert_eq!(recycled, ink);
    }

    #[test]
    fn private_mask_matches_bytewise_owner_including_the_first_bold_veto() {
        let (w, h, stride) = (43usize, 13usize, 79usize);
        let mut page = vec![220; 4 * (stride * (h - 1) + w)];
        let mut colors = vec![184; 3 * w * h];
        let mask: Vec<u8> = (0..w * h)
            .map(|i| [0, 0, 1, 128, 0, 255, 7][i % 7])
            .collect();
        for x in 1..=34 {
            let words = [7, 8, w as u32, h as u32, 0, x, 10, 25, 8];
            let owner: Vec<_> = (0..200).map(|i| [0, 1, 255, 128, 9][i % 5]).collect();
            for veto in [None, Some(6 * w + 4), Some(9 * w + 29), Some(w * h - 1)] {
                let mut expected = mask.clone();
                let mut status = 1;
                if let Some(index) = veto {
                    page[4 * (index / w * stride + index % w) + 2] = 221;
                }
                for (i, bit) in expected.iter_mut().enumerate() {
                    let px = i % w + 7;
                    let py = i / w + 8;
                    if *bit == 0
                        || ((10..18).contains(&py)
                            && (x as usize..x as usize + 25).contains(&px)
                            && owner[(py - 10) * 25 + px - x as usize] != 0)
                    {
                        continue;
                    }
                    *bit = 0;
                    if Some(i) == veto {
                        status = 0;
                        break;
                    }
                }
                for source in [None, Some(mask.as_slice())] {
                    let mut data = mask.clone();
                    assert_eq!(
                        clip_mask(stride, &page, source, &colors, &words, &owner, &mut data),
                        Some(status)
                    );
                    assert_eq!(data, expected);
                }
                page.fill(220);
            }
        }
        colors.pop();
        let mut data = mask.clone();
        let words = [7, 8, w as u32, h as u32, 0, 8, 8, 10, 10];
        assert_eq!(
            clip_mask(stride, &page, None, &colors, &words, &[1; 100], &mut data),
            None
        );
        assert_eq!(data, mask);
    }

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

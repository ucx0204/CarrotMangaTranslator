//! Connected ink in scanline order. Both the mask and the queue are local
//! to a scan. In particular a failed attempt never consumes caller pixels.
use std::ops::Range;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Neighbors {
    Four,
    Eight,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Component {
    pub left: usize,
    pub top: usize,
    pub right: usize,
    pub bottom: usize,
    pub area: usize,
}

impl Component {
    pub fn width(self) -> usize {
        self.right - self.left
    }

    pub fn height(self) -> usize {
        self.bottom - self.top
    }

    pub fn interior(self, width: usize, height: usize) -> bool {
        self.left > 0 && self.top > 0 && self.right < width && self.bottom < height
    }

    fn add(&mut self, x: usize, y: usize, length: usize) {
        self.left = self.left.min(x);
        self.right = self.right.max(x + length);
        self.bottom = self.bottom.max(y + 1);
        self.area += length;
    }
}

// Shorter than a pair of usize on desktop. Every address is bounded by
// the checked plane size, including an exclusive end on the bottom row.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Run {
    start: u32,
    end: u32,
}

impl Run {
    pub(crate) fn range(self) -> Range<usize> {
        self.start as usize..self.end as usize
    }
}

// A pathological checkerboard can have one run for every two pixels.
// Keep the scratch space bounded independently of the size of the page.
const MAX_RUNS: usize = 1 << 20;
pub(crate) const MAX_PIXELS: usize = 64 * 1024 * 1024;

pub(crate) fn plane(len: usize) -> Option<Vec<u8>> {
    if len == 0 || len > MAX_PIXELS {
        return None;
    }
    let mut mask = Vec::new();
    mask.try_reserve_exact(len).ok()?;
    mask.resize(len, 0);
    Some(mask)
}

/// Enqueue every interval touching the search window, including the part of
/// the interval outside that window. Clear on discovery, not on retrieval.
fn collect(mask: &mut [u8], width: usize, window: Range<usize>, runs: &mut Vec<Run>) -> Option<()> {
    let row = window.start - window.start % width;
    let mut i = window.start;
    while i < window.end {
        if mask[i] == 0 {
            i += 1;
            continue;
        }
        let mut start = i;
        while start > row && mask[start - 1] != 0 {
            start -= 1;
        }
        while i < row + width && mask[i] != 0 {
            i += 1;
        }
        if runs.len() == MAX_RUNS {
            return None;
        }
        if runs.len() == runs.capacity() {
            runs.try_reserve(1).ok()?;
        }
        mask[start..i].fill(0);
        runs.push(Run {
            start: start as u32,
            end: i as u32,
        });
    }
    Some(())
}

/// Every callback sees a single, complete component. Reuse the same queue
/// for the next seed. A visitor may decline the plane on a resource limit.
pub(crate) fn scan(
    mask: &mut [u8],
    width: usize,
    neighbors: Neighbors,
    minimum: usize,
    mut visit: impl FnMut(Component, &[Run]) -> Option<()>,
) -> Option<()> {
    if width == 0 || mask.is_empty() || mask.len() > MAX_PIXELS || !mask.len().is_multiple_of(width)
    {
        return None;
    }
    let reach = usize::from(neighbors == Neighbors::Eight);
    let mut runs = Vec::new();
    let mut seed = 0;
    while seed < mask.len() {
        // Skip empty paper in word-sized batches.
        while seed + 8 <= mask.len() && mask[seed..seed + 8] == [0; 8] {
            seed += 8;
        }
        while seed < mask.len() && mask[seed] == 0 {
            seed += 1;
        }
        if seed == mask.len() {
            break;
        }
        runs.clear();
        collect(mask, width, seed..seed + 1, &mut runs)?;
        let mut part = Component {
            left: width,
            top: seed / width,
            ..Component::default()
        };
        let mut cursor = 0;
        while cursor < runs.len() {
            let span = runs[cursor].range();
            cursor += 1;
            let x = span.start % width;
            let row = span.start - x;
            part.add(x, span.start / width, span.len());
            let from = row.max(span.start.saturating_sub(reach));
            let until = (row + width).min(span.end + reach);
            if row > 0 {
                collect(mask, width, from - width..until - width, &mut runs)?;
            }
            if row + width < mask.len() {
                collect(mask, width, from + width..until + width, &mut runs)?;
            }
        }
        if part.area >= minimum {
            visit(part, &runs)?;
        }
        seed += 1;
    }
    Some(())
}

/// Variable-length records in a caller-owned word buffer. The first six
/// fields are x, y, width, height, area and run count. Optional per-part
/// measurements precede pairs of exclusive offsets in the source plane.
pub(crate) struct Records<'a> {
    words: &'a mut [u32],
    pub used: usize,
}

impl<'a> Records<'a> {
    pub fn new(words: &'a mut [u32]) -> Self {
        Self { words, used: 0 }
    }

    pub fn push(&mut self, c: Component, runs: &[Run], extra: &[u32]) -> Option<()> {
        let size = 6 + extra.len() + 2 * runs.len();
        let dest = self.words.get_mut(self.used..self.used + size)?;
        dest[..6].copy_from_slice(&[
            c.left as u32,
            c.top as u32,
            c.width() as u32,
            c.height() as u32,
            c.area as u32,
            runs.len() as u32,
        ]);
        dest[6..6 + extra.len()].copy_from_slice(extra);
        let (pairs, _) = dest[6 + extra.len()..].as_chunks_mut::<2>();
        for (pair, run) in pairs.iter_mut().zip(runs) {
            pair[0] = run.start;
            pair[1] = run.end;
        }
        self.used += size;
        Some(())
    }
}

/// None means that the caller should discard all records. A valid empty
/// page returns Some(0). Area ties retain the row-major order of seeds.
pub fn mask_components(
    mask: &[u8],
    width: usize,
    neighbors: Neighbors,
    minimum: usize,
    output: &mut [u32],
) -> Option<usize> {
    if mask.is_empty() || mask.len() > MAX_PIXELS {
        return None;
    }
    let mut copy = Vec::new();
    copy.try_reserve_exact(mask.len()).ok()?;
    copy.extend_from_slice(mask);
    let mut records = Records::new(output);
    scan(&mut copy, width, neighbors, minimum, |part, runs| {
        records.push(part, runs, &[])
    })?;
    Some(records.used)
}

/// Extract independent bounding-box masks in scan order. Return None when
/// sparse nested parts exceed the bounded staging area. Callers can then
/// request row runs with the existing visitor API without losing any parts.
pub fn cropped_masks(
    width: usize,
    source: &[u8],
    options: &[u32],
    metadata: &mut [u32],
    pixels: &mut [u8],
) -> Option<usize> {
    let &[minimum] = options else { return None };
    if source.len() > MAX_PIXELS || minimum == 0 {
        return None;
    }
    let mut work = plane(source.len())?;
    work.copy_from_slice(source);
    let mut offset = 0usize;
    let mut count = 0usize;
    scan(
        &mut work,
        width,
        Neighbors::Eight,
        minimum as usize,
        |p, runs| {
            let row = metadata.get_mut(5 * count..5 * count + 5)?;
            let r = p.rect();
            let end = offset.checked_add(r.pixels()?)?;
            let dst = pixels.get_mut(offset..end)?;
            dst.fill(0);
            r.paint_runs(runs, width, dst)?;
            row.copy_from_slice(&[
                r.x as u32,
                r.y as u32,
                r.w as u32,
                r.h as u32,
                p.area as u32,
            ]);
            offset = end;
            count += 1;
            Some(())
        },
    )?;
    Some(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cropped_masks_respect_capacity_and_clear_reused_bytes() {
        let src = [1, 0, 0, 9, 0, 1, 0, 1, 1, 0, 0, 0];
        let mut headers = [0; 10];
        let mut bytes = [88; 8];
        assert_eq!(
            cropped_masks(4, &src, &[1], &mut headers, &mut bytes),
            Some(2)
        );
        assert_eq!(headers, [0, 0, 2, 3, 3, 3, 0, 1, 2, 2]);
        assert_eq!(bytes, [1, 0, 0, 1, 1, 0, 1, 1]);
        assert_eq!(
            cropped_masks(4, &src, &[1], &mut headers[..9], &mut bytes),
            None
        );
        assert_eq!(
            cropped_masks(4, &src, &[1], &mut headers, &mut bytes[..7]),
            None
        );
        assert_eq!(
            cropped_masks(4, &src, &[1], &mut headers, &mut bytes),
            Some(2)
        );
    }

    #[test]
    fn scan_order_reaches_back_up_and_does_not_wrap_at_row_edges() {
        let mask = [1, 0, 0, 7, 0, 1, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 0, 0];
        let mut buf = [66; 22];
        assert_eq!(
            mask_components(&mask, 6, Neighbors::Four, 1, &mut buf),
            Some(22)
        );
        assert_eq!(
            buf,
            [
                0, 0, 4, 3, 7, 4, 0, 1, 6, 10, 3, 4, 13, 14, 5, 0, 1, 1, 1, 1, 5, 6
            ]
        );
        let original = buf;
        assert_eq!(
            mask_components(&mask, 6, Neighbors::Eight, 2, &mut buf),
            Some(14)
        );
        assert_eq!(&buf[..14], &original[..14]);
        assert_eq!(
            mask_components(&mask, 6, Neighbors::Four, 1, &mut buf[..21]),
            None
        );
        assert_eq!(mask[3], 7);
    }

    #[test]
    fn diagonals_holes_and_bad_shapes() {
        let mut buf = [0; 32];
        let mask = [0, 1, 0, 1, 0, 1, 0, 1, 0];
        assert_eq!(
            mask_components(&mask, 3, Neighbors::Four, 2, &mut buf),
            Some(0)
        );
        assert_eq!(
            mask_components(&mask, 3, Neighbors::Eight, 2, &mut buf),
            Some(14)
        );
        assert_eq!(buf[..14], [0, 0, 3, 3, 4, 4, 1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(
            mask_components(&mask, 4, Neighbors::Four, 0, &mut buf),
            None
        );
        assert_eq!(
            mask_components(&mask, 0, Neighbors::Four, 0, &mut buf),
            None
        );
        assert_eq!(mask_components(&[], 1, Neighbors::Four, 0, &mut buf), None);
        assert_eq!(
            mask_components(&mask, 1, Neighbors::Eight, 2, &mut buf),
            Some(0)
        );
        assert_eq!(
            mask_components(&[1; 9], 1, Neighbors::Four, 9, &mut buf),
            Some(24)
        );
    }
}

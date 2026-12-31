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
    /// Runs produced outside the flood queue carry no traversal flags.
    pub(crate) fn from_range(range: Range<usize>) -> Option<Self> {
        if range.is_empty() || range.end > MAX_PIXELS {
            return None;
        }
        Some(Self {
            start: range.start as u32,
            end: range.end as u32,
        })
    }

    pub(crate) fn range(self) -> Range<usize> {
        self.start as usize..self.end as usize
    }
}

// A pathological checkerboard can have one run for every two pixels.
// Keep the scratch space bounded independently of the size of the page.
pub(crate) const MAX_RUNS: usize = 1 << 20;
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

/// Pack the ink flag of each nonzero byte into its own high bit.
/// The low seven bits plus 127 cannot carry into the next lane.
#[inline]
pub(crate) fn marked_bytes(group: [u8; 8]) -> u64 {
    const LOW: u64 = 0x7f7f_7f7f_7f7f_7f7f;
    let bytes = u64::from_le_bytes(group);
    (((bytes & LOW) + LOW) | bytes) & !LOW
}

#[inline]
fn clear_flags(group: [u8; 8]) -> u64 {
    0x8080_8080_8080_8080 ^ marked_bytes(group)
}

/// Find the maximal nonzero interval containing x. Looking only at complete
/// groups keeps every load on the current row, even at clipped page edges.
#[inline]
fn extent(row: &[u8], x: usize) -> Range<usize> {
    let mut left = x;
    if left > 0 && row[left - 1] != 0 {
        left -= 1;
        while left >= 8 {
            let flags = clear_flags(row[left - 8..left].try_into().unwrap());
            left -= flags.leading_zeros() as usize / 8;
            if flags != 0 {
                break;
            }
        }
        while left > 0 && row[left - 1] != 0 {
            left -= 1;
        }
    }
    let mut right = x + 1;
    while let Some(&group) = row[right..].first_chunk::<8>() {
        let flags = clear_flags(group);
        right += flags.trailing_zeros() as usize / 8;
        if flags != 0 {
            return left..right;
        }
    }
    while right < row.len() && row[right] != 0 {
        right += 1;
    }
    left..right
}

// A work item can remember when it touches only its cleared parent on
// one side. Both flags are removed before the visitor sees the run. The
// plane bound leaves the top two bits unused even in the longest row.
const SKIP_UP: u32 = 1 << 30;
const SKIP_DOWN: u32 = 1 << 31;
const _: () = assert!(MAX_PIXELS < SKIP_UP as usize);

/// Enqueue every interval touching the search window, including the part of
/// the interval outside that window. Clear on discovery, not on retrieval.
fn collect(
    row: &mut [u8],
    base: usize,
    window: Range<usize>,
    reach: usize,
    parent: u32,
    runs: &mut Vec<Run>,
) -> Option<()> {
    let mut i = window.start;
    while i < window.end {
        if row[i] == 0 {
            i += row[i..].first_chunk().map_or(1, |&group| {
                u64::from_le_bytes(group).trailing_zeros() as usize / 8
            });
            continue;
        }
        let range = extent(row, i);
        let start = range.start;
        i = range.end;
        if runs.len() == MAX_RUNS {
            return None;
        }
        if runs.len() == runs.capacity() {
            runs.try_reserve(1).ok()?;
        }
        row[start..i].fill(0);
        // All columns in the search window on the previous row have
        // been cleared, including its adjacent zeros in diagonal mode.
        let contained = start >= window.start + reach && i + reach <= window.end;
        runs.push(Run {
            start: (base + start) as u32 | if contained { parent } else { 0 },
            end: (base + i) as u32,
        });
        // The first pixel after a run is either clear or off this row.
        i += 1;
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
        let top = seed / width;
        let first = top * width;
        let x = seed - first;
        collect(
            &mut mask[first..first + width],
            first,
            x..x + 1,
            reach,
            0,
            &mut runs,
        )?;
        let mut part = Component {
            left: width,
            top,
            ..Component::default()
        };
        let mut cursor = 0;
        while cursor < runs.len() {
            // Only the run being consumed needs a row calculation.
            // The two neighbouring rows share these horizontal bounds.
            let skipped = runs[cursor].start & (SKIP_UP | SKIP_DOWN);
            runs[cursor].start ^= skipped;
            let run = runs[cursor];
            cursor += 1;
            let y = (run.start / width as u32) as usize;
            let row = y * width;
            let x = run.start as usize - row;
            part.add(x, y, run.range().len());
            let from = x.saturating_sub(reach);
            let until = width.min(run.end as usize - row + reach);
            if skipped != SKIP_UP && row > 0 {
                collect(
                    &mut mask[row - width..row],
                    row - width,
                    from..until,
                    reach,
                    SKIP_DOWN,
                    &mut runs,
                )?;
            }
            if skipped != SKIP_DOWN && row + width < mask.len() {
                let next = row + width;
                collect(
                    &mut mask[next..next + width],
                    next,
                    from..until,
                    reach,
                    SKIP_UP,
                    &mut runs,
                )?;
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
    fn external_runs_reject_empty_ranges_and_reserved_bits() {
        let last = MAX_PIXELS - 1..MAX_PIXELS;
        assert_eq!(Run::from_range(last.clone()).unwrap().range(), last);
        assert!(Run::from_range(0..0).is_none());
        assert!(Run::from_range(1..MAX_PIXELS + 1).is_none());
        assert!(Run::from_range(0..usize::MAX).is_none());
    }

    #[test]
    fn high_bits_are_independent_across_every_byte_boundary() {
        for byte in 0..=u8::MAX {
            for position in 0..8 {
                let mut row = [0, 1, 127, 128, 255, 0, 0, 255];
                row[position] = byte;
                let flags = marked_bytes(row).to_le_bytes();
                assert_eq!(flags, row.map(|v| if v == 0 { 0 } else { 128 }));
            }
        }
    }

    // Independent breadth-first traversal of an explicit graph of row
    // intervals. Expanding in row-major order visits the upper row first.
    fn interval_graph(source: &[u8], w: usize, neighbors: Neighbors) -> Vec<Vec<Range<usize>>> {
        let mut unseen = Vec::new();
        for (y, row) in source.chunks_exact(w).enumerate() {
            let mut x = 0;
            while x < w {
                let left = x;
                while x < w && row[x] != 0 {
                    x += 1;
                }
                if left < x {
                    unseen.push(y * w + left..y * w + x);
                }
                x += 1;
            }
        }
        let delta = usize::from(neighbors == Neighbors::Eight);
        let mut parts = Vec::new();
        while !unseen.is_empty() {
            let mut queue = vec![unseen.remove(0)];
            let mut cursor = 0;
            while cursor < queue.len() {
                let r = queue[cursor].clone();
                cursor += 1;
                unseen.retain(|s| {
                    if (r.start / w).abs_diff(s.start / w) == 1
                        && r.start % w <= (s.end - 1) % w + delta
                        && s.start % w <= (r.end - 1) % w + delta
                    {
                        queue.push(s.clone());
                        false
                    } else {
                        true
                    }
                });
            }
            parts.push(queue);
        }
        parts
    }

    #[test]
    fn scan_preserves_run_order_with_branches_nonbinary_and_partial_rows() {
        let mut next = 45237u32;
        for w in [1, 2, 7, 8, 9, 15, 16, 17, 33, 70] {
            for density in [1, 14, 61, 126, 195, 240, 255] {
                let source: Vec<_> = (0..w * 13)
                    .map(|_| {
                        next = next.wrapping_mul(1664525).wrapping_add(1013904223);
                        if next >> 24 < density {
                            (next as u8).max(1)
                        } else {
                            0
                        }
                    })
                    .collect();
                for neighbors in [Neighbors::Four, Neighbors::Eight] {
                    let mut work = source.clone();
                    let mut parts = Vec::new();
                    scan(&mut work, w, neighbors, 1, |part, runs| {
                        let rows: Vec<_> = runs.iter().map(|r| r.range()).collect();
                        assert_eq!(part.area, rows.iter().map(Range::len).sum::<usize>());
                        parts.push(rows);
                        Some(())
                    })
                    .unwrap();
                    assert_eq!(parts, interval_graph(&source, w, neighbors));
                    assert!(work.iter().all(|&v| v == 0));
                }
            }
        }
    }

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

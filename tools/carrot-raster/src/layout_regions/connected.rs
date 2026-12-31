//! Fast proof for a binary Koharu crop. In the foreground, one root means
//! every run belongs to the same balloon. In the background, all four edges
//! share root zero. Unresolved gaps are only filled after their last
//! possible connection to the exterior has been checked. Irregular crops
//! outside the local storage bounds keep the four-neighbour flood.
use crate::components::{Component, Run};

const PER_ROW: usize = 32;
const LABELS: usize = 128;
const MAX_SPANS: usize = 32_768;
const UNSET: u16 = u16::MAX;

#[derive(Clone, Copy, Default)]
struct Span {
    start: u16,
    end: u16,
    label: u16,
}

struct Labels {
    parents: [u16; LABELS],
    used: usize,
}

impl Labels {
    fn allocate(&mut self) -> Option<u16> {
        let i = self.used;
        *self.parents.get_mut(i)? = i as u16;
        self.used += 1;
        Some(i as u16)
    }

    fn root(&self, mut label: u16) -> u16 {
        while self.parents[label as usize] != label {
            label = self.parents[label as usize];
        }
        label
    }

    fn join(&mut self, left: u16, right: u16) -> u16 {
        let b = self.root(right);
        if left == UNSET {
            return b;
        }
        let a = self.root(left);
        self.parents[a.max(b) as usize] = a.min(b);
        a.min(b)
    }

    // The lower label always wins, so every surviving component
    // except the first still has a nonzero self-link.
    fn connected(&self) -> bool {
        (1..self.used).all(|i| self.parents[i] != i as u16)
    }
}

/// The only inputs are threshold_instance and the one-pixel guard. Both
/// produce zero or one at every pixel, so compare whole words literally.
#[inline]
fn skip(row: &[u8], mut i: usize, value: u8) -> usize {
    while i + 32 <= row.len() && row[i..i + 32] == [value; 32] {
        i += 32;
    }
    let word = u64::from_le_bytes([value; 8]);
    while i + 8 <= row.len() {
        let diff = u64::from_le_bytes(row[i..i + 8].try_into().unwrap()) ^ word;
        if diff != 0 {
            return i + diff.trailing_zeros() as usize / 8;
        }
        i += 8;
    }
    while i < row.len() && row[i] == value {
        i += 1;
    }
    i
}

fn append<T>(items: &mut Vec<T>, value: T) -> Option<()> {
    if items.len() == MAX_SPANS {
        return None;
    }
    if items.len() == items.capacity() {
        items.try_reserve(1).ok()?;
    }
    items.push(value);
    Some(())
}

fn collect<const BACKGROUND: bool>(
    mask: &[u8],
    width: usize,
    runs: &mut Vec<Run>,
    pending: &mut Vec<(u16, Span)>,
) -> Option<Component> {
    if !(48..=65_535).contains(&width) || !mask.len().is_multiple_of(width) {
        return None;
    }
    let height = mask.len() / width;
    if !(4..=MAX_SPANS).contains(&height) {
        return None;
    }
    let mut labels = Labels {
        parents: [0; LABELS],
        used: usize::from(BACKGROUND),
    };
    let mut lines = [[Span::default(); PER_ROW]; 2];
    let mut previous = 0;
    let mut part = Component {
        left: width,
        top: height,
        ..Component::default()
    };
    if !BACKGROUND {
        // Most rows contain one run. Keep a little room for the tail of
        // the balloon without doubling an almost full allocation.
        runs.try_reserve(height.next_power_of_two().min(1024))
            .ok()?;
    }
    for (y, row) in mask.chunks_exact(width).enumerate() {
        let old = y % 2;
        let mut cursor = 0;
        let mut next = 0;
        let mut x = 0;
        while x < width {
            x = skip(row, x, u8::from(BACKGROUND));
            if x == width {
                break;
            }
            let end = skip(row, x + 1, u8::from(!BACKGROUND));
            let edge = x == 0 || end == width || y == 0 || y + 1 == height;
            let mut label = if BACKGROUND && edge { 0 } else { UNSET };
            // Runs only meet when they share a column. Diagonal contact
            // cannot connect an internal void to the page boundary.
            let above = &lines[old][..previous];
            while cursor < previous && usize::from(above[cursor].end) <= x {
                cursor += 1;
            }
            for span in &above[cursor..] {
                if usize::from(span.start) >= end {
                    break;
                }
                label = labels.join(label, span.label);
            }
            if label == UNSET {
                label = labels.allocate()?;
            }
            let span = Span {
                start: x as u16,
                end: end as u16,
                label,
            };
            *lines[1 - old].get_mut(next)? = span;
            next += 1;
            part.area += end - x;
            if BACKGROUND {
                if label != 0 {
                    append(pending, (y as u16, span))?;
                }
            } else {
                part.left = part.left.min(x);
                part.right = part.right.max(end);
                part.top = part.top.min(y);
                part.bottom = y + 1;
                append(runs, Run::from_range(y * width + x..y * width + end)?)?;
            }
            x = end + 1;
        }
        previous = next;
    }
    if BACKGROUND {
        pending.retain(|(_, span)| labels.root(span.label) != 0);
        Some(part)
    } else {
        labels.connected().then_some(part)
    }
}

/// Leave the crop untouched on a declined scan. In particular, a gap
/// open only at the very bottom must remain clear along its entire length.
pub(super) fn fill_holes(mask: &mut [u8], width: usize) -> Option<usize> {
    let mut pending = Vec::new();
    let background = collect::<true>(mask, width, &mut Vec::new(), &mut pending)?;
    let mut area = mask.len() - background.area;
    for (row, span) in pending {
        let y = usize::from(row) * width;
        mask[y + usize::from(span.start)..y + usize::from(span.end)].fill(1);
        area += usize::from(span.end - span.start);
    }
    Some(area)
}

pub(super) fn single(mask: &[u8], width: usize) -> Option<(Component, Vec<Run>)> {
    let mut runs = Vec::new();
    let part = collect::<false>(mask, width, &mut runs, &mut Vec::new())?;
    Some((part, runs))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        components::{Neighbors, scan},
        fill_enclosed,
    };

    fn compare(mask: &[u8], width: usize) {
        let mut filled = vec![0; mask.len()];
        assert!(fill_enclosed(mask, width, &mut filled));
        let size = filled.iter().map(|&v| usize::from(v)).sum();
        let mut actual = mask.to_vec();
        assert_eq!(fill_holes(&mut actual, width), Some(size));
        assert_eq!(actual, filled);
        let mut expected = Vec::new();
        scan(
            &mut mask.to_vec(),
            width,
            Neighbors::Four,
            1,
            |part, runs| {
                let mut row_order = runs.iter().map(|run| run.range()).collect::<Vec<_>>();
                row_order.sort_by_key(|r| r.start);
                expected.push((part, row_order));
                Some(())
            },
        )
        .unwrap();
        match expected.as_slice() {
            [] => assert_eq!(single(mask, width).unwrap().0.area, 0),
            [(part, rows)] => {
                let (actual, spans) = single(mask, width).unwrap();
                assert_eq!(&actual, part);
                assert!(spans.iter().map(|run| run.range()).eq(rows.iter().cloned()));
            }
            _ => assert!(single(mask, width).is_none()),
        }
    }

    #[test]
    fn early_branches_merge_but_a_diagonal_does_not_close_a_gap() {
        for width in [48, 63, 64, 65, 89, 145, 576] {
            let mut mask = vec![0; width * 13];
            compare(&mask, width);
            for row in mask.chunks_exact_mut(width) {
                row[0..5].fill(1);
                row[8..16].fill(1);
                row[20..width].fill(1);
            }
            // Three islands, then a single component linked at the bottom.
            compare(&mask, width);
            mask[10 * width..11 * width].fill(1);
            compare(&mask, width);
            mask[2 * width..3 * width].fill(1);
            compare(&mask, width);
            mask[2 * width + 16] = 0;
            mask[2 * width + 4] = 0;
            compare(&mask, width);
            mask[2 * width + 5] = 0;
            compare(&mask, width);
        }
    }

    #[test]
    fn shifted_rows_match_the_flood_at_each_word_boundary() {
        let mut seed = 97_u32;
        let mut value = |n: usize| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 8) as usize % n
        };
        for i in 0..256 {
            let width = 48 + i;
            let mut pixels = vec![0; width * 23];
            for row in pixels.chunks_exact_mut(width) {
                let x = value(width / 4);
                let end = width - value(width / 4);
                row[x..end].fill(1);
                for _ in 0..value(4) {
                    let a = value(width);
                    let b = value(width);
                    row[a.min(b)..a.max(b)].fill(0);
                }
            }
            compare(&pixels, width);
        }
    }

    #[test]
    fn fragmented_and_invalid_crops_leave_the_flood_in_charge() {
        let mask = (0..256 * 9).map(|i| (i % 2) as u8).collect::<Vec<_>>();
        for width in [0, 24, 131, 256] {
            assert!(single(&mask, width).is_none());
            let mut unchanged = mask.clone();
            assert!(fill_holes(&mut unchanged, width).is_none());
            assert_eq!(unchanged, mask);
        }
        let mut many = vec![0; 65 * 300];
        for (y, row) in many.as_chunks_mut::<65>().0.iter_mut().enumerate() {
            row[1 + y % 2] = 1;
        }
        assert!(single(&many, 65).is_none());
        assert_eq!(fill_holes(&mut many, 65), Some(300));
    }
}

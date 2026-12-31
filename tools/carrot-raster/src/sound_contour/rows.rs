//! Count four-connected strokes and holes without keeping the page's
//! component labels. Only components touching the previous scanline can
//! still be joined. Ink and paper share the same run boundaries.
use super::Counts;
use crate::flow::Size;

pub(crate) mod pairing;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Interior {
    pub count: u32,
    pub smallest: u32,
}

const EMPTY: Interior = Interior {
    count: 0,
    smallest: u32::MAX,
};
const OUTSIDE: u32 = u32::MAX;
const UNSET: usize = usize::MAX;

#[derive(Clone, Copy)]
struct Label {
    parent: usize,
    mapped: usize,
    area: u32,
    ink: bool,
}

fn root(labels: &mut [Label], mut i: usize) -> usize {
    while labels[i].parent != i {
        let ancestor = labels[labels[i].parent].parent;
        labels[i].parent = ancestor;
        i = ancestor;
    }
    i
}

struct Span {
    end: usize,
    label: usize,
}

struct Counter {
    minimum: u32,
    stats: [Interior; 2],
    above: Vec<Span>,
    current: Vec<Span>,
    labels: Vec<Label>,
    carried: Vec<Label>,
}

impl Counter {
    fn new(minimum: u32) -> Self {
        Self {
            minimum,
            stats: [EMPTY; 2],
            above: Vec::new(),
            current: Vec::new(),
            labels: Vec::new(),
            carried: Vec::new(),
        }
    }

    /// Counter shapes join on a nonempty horizontal overlap only. The
    /// style detector also joins diagonals when removing isolated specks.
    fn append<const DIAGONAL: bool>(
        &mut self,
        start: usize,
        end: usize,
        ink: bool,
        first: &mut usize,
        width: usize,
    ) {
        let reach = usize::from(DIAGONAL);
        while *first < self.above.len() && self.above[*first].end <= start.saturating_sub(reach) {
            *first += 1;
        }
        let mut label = UNSET;
        for span in &self.above[*first..] {
            if self.labels[span.label].ink == ink {
                let other = root(&mut self.labels, span.label);
                if label == UNSET {
                    label = other;
                } else if label != other {
                    // OUTSIDE propagates through every subsequent join.
                    let merged = self.labels[label]
                        .area
                        .saturating_add(self.labels[other].area);
                    self.labels[other].parent = label;
                    self.labels[label].area = merged;
                }
            }
            if span.end >= end + reach {
                break;
            }
        }
        if label == UNSET {
            label = self.labels.len();
            self.labels.push(Label {
                parent: label,
                mapped: UNSET,
                area: 0,
                ink,
            });
        }
        let c = &mut self.labels[label];
        c.area = if self.above.is_empty() || start == 0 || end == width {
            OUTSIDE
        } else {
            c.area.saturating_add((end - start) as u32)
        };
        self.current.push(Span { end, label });
    }

    fn advance(&mut self) {
        for span in &mut self.current {
            let i = root(&mut self.labels, span.label);
            let c = &mut self.labels[i];
            if c.mapped == UNSET {
                let index = self.carried.len();
                self.carried.push(Label {
                    parent: index,
                    ..*c
                });
                c.mapped = index;
            }
            span.label = c.mapped;
        }
        // A retired root can never receive another pixel. Conversely
        // anything still alive on the last row touches the lower edge.
        for (i, c) in self.labels.iter().enumerate() {
            if c.parent == i && c.mapped == UNSET && (self.minimum..OUTSIDE).contains(&c.area) {
                let group = &mut self.stats[usize::from(c.ink)];
                group.count += 1;
                group.smallest = group.smallest.min(c.area);
            }
        }
        std::mem::swap(&mut self.above, &mut self.current);
        std::mem::swap(&mut self.labels, &mut self.carried);
        self.current.clear();
        self.carried.clear();
    }

    fn read<const DIAGONAL: bool>(&mut self, row: &[u8]) {
        let mut first = 0;
        binary_spans(row, |start, end, ink| {
            self.append::<DIAGONAL>(start, end, ink, &mut first, row.len());
        });
    }

    fn push(&mut self, row: &[u8]) {
        self.read::<false>(row);
        self.advance();
    }
}

/// At threshold 128 each high bit directly indicates foreground. Find
/// changes between adjacent bytes, including across a word boundary.
pub(crate) fn binary_spans(row: &[u8], mut visit: impl FnMut(usize, usize, bool)) {
    const HIGH: u64 = 0x8080_8080_8080_8080;
    let mut start = 0;
    let mut ink = row[0] >= 128;
    // Compare the first byte with itself. Starting at zero avoids a
    // seven-pixel tail on every row of the aligned lettering sheets.
    let (chunks, tail) = row.as_chunks::<8>();
    let mut x = 0;
    let mut previous = u64::from(row[0]);
    for &chunk in chunks {
        let bits = u64::from_le_bytes(chunk);
        if (bits | previous) & HIGH == 0 {
            x += 8;
            previous = 0;
            continue;
        }
        let before = (bits << 8) | previous;
        previous = bits >> 56;
        let mut changes = (bits ^ before) & HIGH;
        while changes != 0 {
            let end = x + changes.trailing_zeros() as usize / 8;
            visit(start, end, ink);
            start = end;
            ink = !ink;
            changes &= changes - 1;
        }
        x += 8;
    }
    for &v in tail {
        if (v >= 128) != ink {
            visit(start, x, ink);
            start = x;
            ink = !ink;
        }
        x += 1;
    }
    visit(start, row.len(), ink);
}

pub(crate) fn interiors(mask: &[u8], w: usize, minimum: u32, threshold: u8) -> [Interior; 2] {
    let mut scan = Counter::new(minimum);
    if threshold == 128 {
        for row in mask.chunks_exact(w) {
            scan.push(row);
        }
    } else {
        let mut binary = vec![0; w];
        for row in mask.chunks_exact(w) {
            for (dst, &src) in binary.iter_mut().zip(row) {
                *dst = if src >= threshold { 255 } else { 0 };
            }
            scan.push(&binary);
        }
    }
    scan.stats
}

fn minimum(pen: f64) -> u32 {
    (pen * pen * 0.089).clamp(5., 54.).ceil() as u32
}

impl From<[Interior; 2]> for Counts {
    fn from([paper, ink]: [Interior; 2]) -> Self {
        Self {
            parts: ink.count,
            gaps: paper.count,
        }
    }
}

pub(super) fn observed(mask: &[u8], w: usize, pen: f64) -> Counts {
    interiors(mask, w, minimum(pen), 128).into()
}

// The page-resolution check rounds each source contribution through a
// float32 accumulator in scan order. A single output row suffices even
// at fractional scales. The last output row can be entirely empty.
pub(super) fn at_scale(mask: &[u8], size: Size, pen: f64, scale: f64) -> Counts {
    let w = (size.w as f64 * scale).ceil() as usize;
    let h = (size.h as f64 * scale).ceil() as usize;
    let mut scan = Counter::new(minimum(pen * scale));
    let mut values = vec![0f32; w];
    let mut binary = vec![0; w];
    let mut flush = |values: &mut [f32]| {
        for (dst, v) in binary.iter_mut().zip(values) {
            *dst = if *v >= 127.5 { 255 } else { 0 };
            *v = 0.;
        }
        scan.push(&binary);
    };
    let xs: Vec<_> = (0..size.w)
        .map(|x| (((x as f64 + 0.5) * scale) as usize).min(w - 1))
        .collect();
    let contributions = std::array::from_fn::<_, 256, _>(|v| v as f64 * scale * scale);
    let add = |dst: &mut f32, v: u8| {
        *dst = (f64::from(*dst) + contributions[usize::from(v)]) as f32;
    };
    let (blocks, tail) = xs.as_chunks::<8>();
    let mut first = 0;
    for (y, row) in mask.chunks_exact(size.w).enumerate() {
        let at = ((y as f64 + 0.5) * scale) as usize;
        while first < at {
            flush(&mut values);
            first += 1;
        }
        // Skip transparent runs without changing the accumulation order.
        let (opacities, remainder) = row.as_chunks::<8>();
        for (coords, pixels) in blocks.iter().zip(opacities) {
            if *pixels == [0; 8] {
                continue;
            }
            for (&x, &v) in coords.iter().zip(pixels) {
                add(&mut values[x], v);
            }
        }
        for (&x, &v) in tail.iter().zip(remainder) {
            add(&mut values[x], v);
        }
    }
    for _ in first..h {
        flush(&mut values);
    }
    scan.stats.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::letter_grid::walk_marks;

    #[test]
    fn high_bit_changes_cross_blank_words_and_short_tails() {
        let mut row = [127; 41];
        row[..8].fill(128);
        row[24..32].fill(255);
        row[40] = 128;
        let mut spans = Vec::new();
        binary_spans(&row, |a, b, ink| spans.push((a, b, ink)));
        assert_eq!(
            spans,
            [
                (0, 8, true),
                (8, 24, false),
                (24, 32, true),
                (32, 40, false),
                (40, 41, true)
            ]
        );
    }

    fn reference(mask: &[u8], w: usize, min: u32) -> [Interior; 2] {
        [false, true].map(|ink| {
            let mut group = EMPTY;
            walk_marks(mask, w, ink, min as usize, |part, _| {
                group.count += 1;
                group.smallest = group.smallest.min(part.area as u32);
            })
            .unwrap();
            group
        })
    }

    #[test]
    fn joining_spans_retain_interior_area_for_both_colours() {
        for w in [1, 2, 3, 7, 8, 9, 13, 17, 24, 29, 32, 41, 64, 127] {
            let mut seed = 71_u32;
            let mask: Vec<u8> = (0..w * 44)
                .map(|_| {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    (seed >> 24) as u8
                })
                .collect();
            for cutoff in [90, 128, 180] {
                let bits: Vec<_> = mask
                    .iter()
                    .map(|&a| if a >= cutoff { 255 } else { 0 })
                    .collect();
                for min in [1, 5, 14] {
                    assert_eq!(
                        interiors(&mask, w, min, cutoff),
                        reference(&bits, w, min),
                        "w={w}"
                    );
                }
            }
        }
    }

    #[test]
    fn page_scan_keeps_empty_trailing_rows_and_float32_accumulation() {
        for (w, h) in [(5, 5), (19, 23), (60, 68), (79, 99)] {
            let size = Size { w, h };
            let mask: Vec<_> = (0..w * h).map(|i| (i * 23 + i / w * 41) as u8).collect();
            for scale in [0.2, 0.22, 0.314, 0.5, 0.66, 0.82] {
                let cols = (w as f64 * scale).ceil() as usize;
                let rows = (h as f64 * scale).ceil() as usize;
                let mut values = vec![0f32; cols * rows];
                for (i, &v) in mask.iter().enumerate() {
                    let x = (((i % w) as f64 + 0.5) * scale) as usize;
                    let y = (((i / w) as f64 + 0.5) * scale) as usize;
                    let cell = &mut values[y * cols + x];
                    *cell = (f64::from(*cell) + f64::from(v) * scale * scale) as f32;
                }
                let small: Vec<_> = values.iter().map(|v| v.round() as u8).collect();
                let counts: Counts = reference(&small, cols, minimum(11. * scale)).into();
                assert_eq!(at_scale(&mask, size, 11., scale), counts);
            }
        }
    }
}

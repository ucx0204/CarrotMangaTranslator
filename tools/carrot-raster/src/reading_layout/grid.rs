//! Compact detector planes. Text keeps the existing quantile and gap
//! policy. A page holds one byte scratch plane, then one bit per sample
//! of each accepted instance. The final partial byte belongs to that row.
use crate::{
    Rect,
    ocr::shape,
    ocr_grid::{all_positive, contains_positive},
    text_tails::text_mask_rows,
};
use std::ops::Range;

#[derive(Clone, Copy, Debug)]
pub(super) struct Grid {
    pub width: usize,
    pub height: usize,
    pub stride: usize,
    pub plane: usize,
}

impl Grid {
    pub fn new(width: usize, height: usize) -> Option<Self> {
        let n = width.checked_mul(height)?;
        if n > 1_048_576 || shape(n, width)? != height {
            return None;
        }
        let stride = width.div_ceil(8);
        Some(Self {
            width,
            height,
            stride,
            plane: stride * height,
        })
    }

    fn pack(self, src: &[u8], rect: Rect, packed: &mut [u8]) {
        // Since the only set pixels are in rect, the complete endpoint
        // bytes can be packed without masking their unused neighbors.
        packed.fill(0);
        let first = rect.x / 8;
        let last = (rect.x + rect.w).div_ceil(8);
        for y in rect.rows() {
            let row = y * self.width;
            let source = &src[row + first * 8..row + (last * 8).min(self.width)];
            let dst = &mut packed[y * self.stride + first..y * self.stride + last];
            let (whole, rest) = source.as_chunks::<8>();
            for (&chunk, byte) in whole.iter().zip(dst.iter_mut()) {
                *byte = pack(chunk);
            }
            if !rest.is_empty() {
                let mut tail = [0; 8];
                tail[..rest.len()].copy_from_slice(rest);
                dst[whole.len()] = pack(tail);
            }
        }
    }
}

fn pack(binary: [u8; 8]) -> u8 {
    // Byte j contributes only bit j of the high byte. The lower
    // partial sums never carry because every input is zero or one.
    (u64::from_le_bytes(binary).wrapping_mul(0x0102_0408_1020_4080) >> 56) as u8
}

// For a complete or partial byte record both moments and the first and
// last occupied column. No per-pixel branch or temporary mask is needed
// for balloons, panels, or sound-effect instances.
struct Byte {
    left: u8,
    right: u8,
    count: u8,
    offsets: u8,
}
const fn byte_moments() -> [Byte; 256] {
    let mut table = [const {
        Byte {
            left: 8,
            right: 0,
            count: 0,
            offsets: 0,
        }
    }; 256];
    let mut i = 1;
    while i < 256 {
        let v = i as u8;
        let mut x = 0;
        let mut offsets = 0;
        while x < 8 {
            if v & (1 << x) != 0 {
                offsets += x;
            }
            x += 1;
        }
        table[i] = Byte {
            left: v.trailing_zeros() as u8,
            right: 8 - v.leading_zeros() as u8,
            count: v.count_ones() as u8,
            offsets,
        };
        i += 1;
    }
    table
}
static BYTES: [Byte; 256] = byte_moments();

#[derive(Default)]
struct Moments {
    area: usize,
    x: usize,
    y: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
}

impl Moments {
    fn empty(grid: Grid) -> Self {
        Self {
            left: grid.width,
            top: grid.height,
            ..Self::default()
        }
    }

    fn add(&mut self, i: usize, y: usize, bits: u8) {
        if bits == 0 {
            return;
        }
        let m = &BYTES[bits as usize];
        self.record(
            i * 8,
            y,
            m.count as usize,
            m.offsets as usize,
            m.left as usize..m.right as usize,
        );
    }

    fn record(&mut self, x: usize, y: usize, n: usize, offsets: usize, span: Range<usize>) {
        self.area += n;
        self.x += x * n + offsets;
        self.y += y * n;
        self.left = self.left.min(x + span.start);
        self.top = self.top.min(y);
        self.right = self.right.max(x + span.end);
        self.bottom = y + 1;
    }

    // Most groups lie wholly outside the instance or inside a panel.
    // For a full group the horizontal moment is the sum of 0..32.
    #[inline]
    fn block(&mut self, index: usize, y: usize, logits: &[f32; 32]) -> [u8; 4] {
        if !contains_positive(logits) {
            return [0; 4];
        }
        if all_positive(logits) {
            self.record(index * 32, y, 32, 32 * 31 / 2, 0..32);
            return [255; 4];
        }
        let mut bytes = [0; 4];
        for (i, (input, byte)) in logits.as_chunks::<8>().0.iter().zip(&mut bytes).enumerate() {
            *byte = positive_byte(input);
            self.add(index * 4 + i, y, *byte);
        }
        bytes
    }

    fn bounds(&self) -> Option<Rect> {
        (self.area > 0).then(|| Rect {
            x: self.left,
            y: self.top,
            w: self.right - self.left,
            h: self.bottom - self.top,
        })
    }
}

fn positive_byte(chunk: &[f32; 8]) -> u8 {
    chunk
        .iter()
        .enumerate()
        .map(|(i, &v)| u8::from(v > 0.) << i)
        .sum()
}

fn untrimmed(
    grid: Grid,
    first: usize,
    logits: &[f32],
    packed: &mut [u8],
    stats: &mut [f64],
) -> usize {
    let (before, packed) = packed.split_at_mut(first * grid.stride);
    let (packed, after) = packed.split_at_mut(logits.len() / grid.width * grid.stride);
    before.fill(0);
    after.fill(0);
    let mut moments = Moments::empty(grid);
    for (y, (line, row)) in logits
        .chunks_exact(grid.width)
        .zip(packed.chunks_exact_mut(grid.stride))
        .enumerate()
    {
        let (groups, tail) = line.as_chunks::<32>();
        let (dst, partial) = row.split_at_mut(groups.len() * 4);
        for (i, (input, bytes)) in groups.iter().zip(dst.as_chunks_mut::<4>().0).enumerate() {
            *bytes = moments.block(i, first + y, input);
        }
        let (whole, end) = tail.as_chunks::<8>();
        for (i, (input, bits)) in whole.iter().zip(partial.iter_mut()).enumerate() {
            *bits = positive_byte(input);
            moments.add(groups.len() * 4 + i, first + y, *bits);
        }
        if !end.is_empty() {
            let mut padded = [0.; 8];
            padded[..end.len()].copy_from_slice(end);
            let bits = positive_byte(&padded);
            partial[whole.len()] = bits;
            moments.add(grid.stride - 1, first + y, bits);
        }
    }
    if moments.area == 0 {
        return 0;
    }
    stats[..7].copy_from_slice(&[
        moments.area as f64,
        moments.left as f64,
        moments.top as f64,
        moments.right as f64,
        moments.bottom as f64,
        moments.x as f64,
        moments.y as f64,
    ]);
    1
}

pub fn reading_mask(
    width: usize,
    logits: &[f32],
    parameters: &[f64],
    scratch: &mut [u8],
    packed: &mut [u8],
    stats: &mut [f64],
) -> Option<usize> {
    let height = shape(logits.len(), width)?;
    let grid = Grid::new(width, height)?;
    reading_rows(grid, 0, logits, parameters, scratch, packed, stats)
}

/// Strip masks carry just their retained rows. Frame = [first, original
/// height] in detector cells. Keep the full grid for ownership and tails.
pub fn reading_strip_mask(
    width: usize,
    logits: &[f32],
    frame: &[u32],
    parameters: &[f64],
    scratch: &mut [u8],
    packed: &mut [u8],
    stats: &mut [f64],
) -> Option<usize> {
    let &[first, height] = frame else {
        return None;
    };
    let first = first as usize;
    let grid = Grid::new(width, height as usize)?;
    if first.checked_add(shape(logits.len(), width)?)? > grid.height {
        return None;
    }
    reading_rows(grid, first, logits, parameters, scratch, packed, stats)
}

fn reading_rows(
    grid: Grid,
    first: usize,
    logits: &[f32],
    parameters: &[f64],
    scratch: &mut [u8],
    packed: &mut [u8],
    stats: &mut [f64],
) -> Option<usize> {
    if packed.len() != grid.plane || stats.len() < 7 {
        return None;
    }
    if parameters == [0.] {
        return Some(untrimmed(grid, first, logits, packed, stats));
    }
    if scratch.len() != grid.width * grid.height {
        return None;
    }
    let count = text_mask_rows(grid.width, first, logits, parameters, scratch, stats)?;
    if count > 0 {
        let rect = read_box(grid, &stats[1..5])?;
        grid.pack(scratch, rect, packed);
    }
    Some(count)
}

fn read_box(grid: Grid, values: &[f64]) -> Option<Rect> {
    let &[x, y, r, b] = values else { return None };
    if values.iter().any(|v| *v < 0. || v.fract() != 0.)
        || r <= x
        || b <= y
        || r > grid.width as f64
        || b > grid.height as f64
    {
        return None;
    }
    Some(Rect {
        x: x as usize,
        y: y as usize,
        w: (r - x) as usize,
        h: (b - y) as usize,
    })
}

#[derive(Clone, Copy)]
pub(super) struct Mask<'a> {
    bytes: &'a [u8],
    pub grid: Grid,
    pub rect: Rect,
    pub area: usize,
    pub sums: [f64; 2],
}

impl<'a> Mask<'a> {
    pub fn read(grid: Grid, bytes: &'a [u8], data: &[f64]) -> Option<Self> {
        let &[n, _, _, _, _, x, y] = data else {
            return None;
        };
        let rect = read_box(grid, &data[1..5])?;
        if bytes.len() != grid.plane
            || n < 0.
            || n.fract() != 0.
            || n > (rect.w * rect.h) as f64
            || x < 0.
            || y < 0.
            || x > n * (grid.width - 1) as f64
            || y > n * (grid.height - 1) as f64
        {
            return None;
        }
        Some(Self {
            bytes,
            grid,
            rect,
            area: n as usize,
            sums: [x, y],
        })
    }

    pub fn at(self, x: usize, y: usize) -> bool {
        x >= self.rect.x
            && x < self.rect.x + self.rect.w
            && y >= self.rect.y
            && y < self.rect.y + self.rect.h
            && self.bytes[y * self.grid.stride + x / 8] & (1 << (x % 8)) != 0
    }

    fn row(self, y: usize, range: Range<usize>) -> &'a [u8] {
        let offset = y * self.grid.stride;
        &self.bytes[offset + range.start..offset + range.end]
    }

    pub fn overlap(self, other: Self) -> usize {
        let Some(rect) = self.rect.intersection(other.rect) else {
            return 0;
        };
        let columns = Columns::new(rect);
        let mut count = 0;
        for y in rect.rows() {
            let a = self.row(y, columns.range());
            let b = other.row(y, columns.range());
            for (i, (&x, &z)) in a.iter().zip(b).enumerate() {
                count += (columns.restrict(i, x & z)).count_ones() as usize;
            }
        }
        count
    }

    fn visit_bytes(self, rect: Rect, mut visit: impl FnMut(usize, usize, u8)) {
        let columns = Columns::new(rect);
        for y in rect.rows() {
            for (i, &byte) in self.row(y, columns.range()).iter().enumerate() {
                visit(columns.first + i, y, columns.restrict(i, byte));
            }
        }
    }

    pub fn points(self, mut visit: impl FnMut(usize, usize)) {
        self.visit_bytes(self.rect, |i, y, mut value| {
            while value != 0 {
                let x = 8 * i + value.trailing_zeros() as usize;
                visit(x, y);
                value &= value - 1;
            }
        });
    }

    pub fn expand(self, mask: &mut [u8]) {
        self.points(|x, y| mask[y * self.grid.width + x] = 1);
    }

    // A quantile rectangle may contain empty edge cells. Child separation
    // uses actual ink extents, while the unmodified proposal keeps its box.
    pub fn clipped(self, rect: Rect) -> Option<Self> {
        let rect = self.rect.intersection(rect)?;
        let mut stats = Moments::empty(self.grid);
        self.visit_bytes(rect, |i, y, v| stats.add(i, y, v));
        Some(Self {
            rect: stats.bounds()?,
            area: stats.area,
            sums: [stats.x as f64, stats.y as f64],
            ..self
        })
    }

    pub fn retain(self, axis: usize, edge: usize, keep_low: bool) -> Option<Self> {
        let grid = self.grid;
        if edge > *[grid.width, grid.height].get(axis)? {
            return None;
        }
        let mut clip = Rect {
            x: 0,
            y: 0,
            w: grid.width,
            h: grid.height,
        };
        if axis == 0 {
            if keep_low {
                clip.w = edge;
            } else {
                clip.x = edge;
                clip.w -= edge;
            }
        } else if keep_low {
            clip.h = edge;
        } else {
            clip.y = edge;
            clip.h -= edge;
        }
        self.clipped(clip)
    }
}

struct Columns {
    first: usize,
    last: usize,
    left: u8,
    right: u8,
}

impl Columns {
    fn new(rect: Rect) -> Self {
        let end = rect.x + rect.w;
        Self {
            first: rect.x / 8,
            last: (end - 1) / 8,
            left: u8::MAX << (rect.x % 8),
            right: u8::MAX >> ((8 - end % 8) % 8),
        }
    }

    fn range(&self) -> Range<usize> {
        self.first..self.last + 1
    }

    fn restrict(&self, i: usize, byte: u8) -> u8 {
        let mut value = byte;
        if i == 0 {
            value &= self.left;
        }
        if self.first + i == self.last {
            value &= self.right;
        }
        value
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_rows_match_zero_padding_for_tails_moments_and_partial_bytes() {
        let (width, height) = (37, 95);
        let bytes = Grid::new(width, height).unwrap().plane;
        let text = [
            370., 950., 47., 90., 320., 854., 0.005, 1.25, 0.02, 0.01, 1.15, 0.85, 0.1, 0.4, 12.,
            0.04, 0.08, 0.02, 0.2,
        ];
        for (first, kept) in [(0, 95), (0, 17), (16, 79), (13, 55), (94, 1)] {
            let start = first * width;
            let end = (first + kept) * width;
            let mut grid = vec![0.; width * height];
            for (y, row) in grid[start..end].chunks_exact_mut(width).enumerate() {
                row.fill(-1.);
                if y == 0 || y + 1 == kept {
                    row[width - 1] = 1.;
                }
                if (kept / 4..3 * kept / 4).contains(&y) {
                    row[7..23].fill(1.);
                }
            }
            for args in [&[0.][..], &text[..]] {
                let run = |compact: bool| {
                    let mut scratch = vec![53; grid.len()];
                    let mut packed = vec![255; bytes];
                    let mut stats = [-1.; 707];
                    let n = if compact {
                        reading_strip_mask(
                            width,
                            &grid[start..end],
                            &[first as u32, height as u32],
                            args,
                            &mut scratch,
                            &mut packed,
                            &mut stats,
                        )
                    } else {
                        reading_mask(width, &grid, args, &mut scratch, &mut packed, &mut stats)
                    }
                    .unwrap();
                    assert!(n > 0);
                    (scratch, packed, stats[..n * 7].to_vec())
                };
                assert_eq!(run(false), run(true));
            }
        }
    }

    #[test]
    fn rejects_missing_partial_and_out_of_grid_rows_before_writing() {
        let mut out = [99; 6];
        for frame in [&[][..], &[0, 0], &[2, 3], &[u32::MAX, 3]] {
            assert_eq!(
                reading_strip_mask(
                    9,
                    &[1.; 18],
                    frame,
                    &[0.],
                    &mut [0; 27],
                    &mut out,
                    &mut [0.; 7]
                ),
                None
            );
        }
        assert_eq!(
            reading_strip_mask(
                9,
                &[1.; 17],
                &[1, 3],
                &[0.],
                &mut [0; 27],
                &mut out,
                &mut [0.; 7]
            ),
            None
        );
        assert_eq!(out, [99; 6]);
    }

    #[test]
    fn all_byte_patterns_preserve_order_and_partial_boundaries() {
        for i in 0..=255 {
            let binary = std::array::from_fn(|x| ((i >> x) & 1) as u8);
            assert_eq!(pack(binary), i as u8);
            assert_eq!(positive_byte(&binary.map(f32::from)), i as u8);
        }
        for w in [
            1, 3, 7, 8, 9, 15, 16, 17, 23, 31, 32, 33, 35, 63, 64, 65, 338,
        ] {
            let n = w * 47;
            let logits: Vec<_> = (0..n)
                .map(|i| match (i / w + i % w / 32) % 7 {
                    0 => -0.,
                    1 => f32::INFINITY,
                    2 => f32::from_bits(1),
                    3 => f32::NEG_INFINITY,
                    _ if i % 5 == 1 => f32::NAN,
                    _ => (i % 13) as f32 - 8.,
                })
                .collect();
            let mut actual = [0.; 7];
            let mut expected = [0.; 7];
            let mut scratch = vec![11; n];
            let grid = Grid::new(w, 47).unwrap();
            let mut bytes = vec![254; grid.plane];
            let mut plain = vec![99; n];
            assert_eq!(
                reading_mask(w, &logits, &[0.], &mut scratch, &mut bytes, &mut actual),
                Some(1)
            );
            assert_eq!(
                crate::ocr_grid::detection_moments(w, &logits, &mut plain, &mut expected),
                Some(1)
            );
            assert_eq!(actual, expected);
            assert!(
                logits
                    .iter()
                    .zip(&plain)
                    .all(|(&v, &bit)| bit == u8::from(v > 0.))
            );
            if !w.is_multiple_of(8) {
                for row in bytes.chunks_exact(grid.stride) {
                    assert_eq!(row[grid.stride - 1] >> (w % 8), 0);
                }
            }
            let mask = Mask::read(grid, &bytes, &actual).unwrap();
            assert_eq!(mask.overlap(mask), actual[0] as usize);
            scratch.fill(0);
            mask.expand(&mut scratch);
            assert_eq!(scratch, plain);
            for edge in 1..w {
                if let Some(cut) = mask.retain(0, edge, true) {
                    let left = plain
                        .iter()
                        .enumerate()
                        .filter(|(i, v)| i % w < edge && **v != 0)
                        .count();
                    assert_eq!(cut.overlap(mask), left);
                    assert_eq!(cut.area, left);
                }
            }
        }
    }
}

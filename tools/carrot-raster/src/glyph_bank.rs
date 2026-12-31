//! Exact descriptors for the cross-script candidate bank. A glyph is padded
//! independently. Outside the one-pixel expansion of its nonzero rows both
//! ink and Sobel magnitude are known, so only the interior needs edge storage.
pub(crate) const SIDE: usize = 96;
pub(crate) const GLYPHS: usize = 24;
pub(crate) const ROWS: usize = GLYPHS * SIDE;
pub(crate) const VOLUME: usize = ROWS * SIDE;
const STRIDE: usize = SIDE + 2;
const AREA: usize = SIDE * SIDE;
const PADDED: usize = STRIDE * STRIDE;
const NORMAL: [f64; 256] = {
    let mut table = [0.; 256];
    let mut i = 0;
    while i < table.len() {
        table[i] = i as f64 / 255.;
        i += 1;
    }
    table
};

#[derive(Copy, Clone)]
pub(crate) struct Row {
    pub first: usize,
    pub end: usize,
}

impl Row {
    const EMPTY: Self = Self {
        first: SIDE,
        end: 0,
    };

    fn ink(row: &[u8]) -> Self {
        let Some(first) = row.iter().position(|&v| v != 0) else {
            return Self::EMPTY;
        };
        let end = row.iter().rposition(|&v| v != 0).unwrap_or(first) + 1;
        Self { first, end }
    }

    fn union(self, other: Self) -> Self {
        Self {
            first: self.first.min(other.first),
            end: self.end.max(other.end),
        }
    }

    fn padded(self) -> Self {
        if self.end == 0 {
            return Self { first: 0, end: 0 };
        }
        Self {
            first: self.first.saturating_sub(1),
            end: SIDE.min(self.end + 1),
        }
    }

    fn word(self) -> u32 {
        (self.first | (self.end << 8)) as u32
    }

    pub(crate) fn read(word: u32) -> Option<Self> {
        let first = (word & 255) as usize;
        let end = (word >> 8) as usize;
        (first <= end && end <= SIDE).then_some(Self { first, end })
    }

    pub(crate) fn len(self) -> usize {
        self.end - self.first
    }
}

pub(crate) fn faces(side: usize, bytes: usize) -> Option<usize> {
    (side == SIDE && bytes > 0 && bytes <= i32::MAX as usize && bytes.is_multiple_of(VOLUME))
        .then_some(bytes / VOLUME)
}

/// [start in the compact edge buffer, first column | exclusive end << 8].
/// Store full offsets so faces can be scored independently, in any order.
pub fn glyph_spans(side: usize, bank: &[u8], spans: &mut [u32]) -> Option<usize> {
    let count = faces(side, bank.len())?;
    if spans.len() != count * ROWS * 2 {
        return None;
    }
    let mut offset = 0;
    for (glyph, out) in bank
        .as_chunks::<AREA>()
        .0
        .iter()
        .zip(spans.as_chunks_mut::<{ SIDE * 2 }>().0.iter_mut())
    {
        let mut ranges = [Row::EMPTY; STRIDE];
        for (range, row) in ranges[1..]
            .iter_mut()
            .zip(glyph.as_chunks::<SIDE>().0.iter())
        {
            *range = Row::ink(row);
        }
        for (values, word) in ranges.windows(3).zip(out.as_chunks_mut::<2>().0.iter_mut()) {
            let area = values[0].union(values[1]).union(values[2]).padded();
            word[0] = offset as u32;
            word[1] = area.word();
            offset += area.len();
        }
    }
    Some(offset)
}

// Preserve the decoder's JS arithmetic exactly: normalization rounds once
// to Float32, convolutions accumulate in f64 in scan order, outputs round
// back to Float32. Never reassociate the kernel as two differences.
struct Cell {
    padded: Vec<f64>,
    columns: [f64; SIDE],
}

impl Cell {
    fn new() -> Self {
        Self {
            padded: vec![0.; PADDED],
            columns: [0.; SIDE],
        }
    }

    fn load<T: Copy>(
        &mut self,
        glyph: &[T],
        value: impl Fn(T) -> f64,
        rows: &mut [f32],
        cols: &mut [f32],
        mass: &mut f64,
    ) {
        self.columns.fill(0.);
        for (y, line) in glyph.as_chunks::<SIDE>().0.iter().enumerate() {
            let start = (y + 1) * STRIDE + 1;
            let dst = &mut self.padded[start..start + SIDE];
            let mut sum = 0.;
            for (x, &byte) in line.iter().enumerate() {
                let v = value(byte);
                dst[x] = v;
                self.columns[x] += v;
                sum += v;
                *mass += v;
            }
            rows[y] = (sum / SIDE as f64) as f32;
        }
        for (dst, &sum) in cols.iter_mut().zip(&self.columns) {
            *dst = (sum / SIDE as f64) as f32;
        }
    }

    fn edges(&self, y: usize, start: usize, out: &mut [f32]) {
        let base = y * STRIDE + start;
        let slice = &self.padded[base..base + 2 * STRIDE + out.len() + 2];
        let (top, rest) = slice.split_at(STRIDE);
        let (middle, bottom) = rest.split_at(STRIDE);
        for (x, pixel) in out.iter_mut().enumerate() {
            let ax = -top[x] + top[x + 2] - 2. * middle[x] + 2. * middle[x + 2] - bottom[x]
                + bottom[x + 2];
            let ay = -top[x] - 2. * top[x + 1] - top[x + 2]
                + bottom[x]
                + 2. * bottom[x + 1]
                + bottom[x + 2];
            *pixel = (ax * ax + ay * ay + 1e-8).sqrt() as f32;
        }
    }
}

pub(crate) struct Features {
    pub edges: Vec<f32>,
    pub rows: Vec<f32>,
    pub columns: Vec<f32>,
}

impl Features {
    pub fn generated(volume: &[f32]) -> Self {
        let mut scratch = Cell::new();
        let mut result = Self {
            edges: vec![0.; VOLUME],
            rows: vec![0.; ROWS],
            columns: vec![0.; ROWS],
        };
        for (g, glyph) in volume.as_chunks::<AREA>().0.iter().enumerate() {
            let first = g * SIDE;
            scratch.load(
                glyph,
                f64::from,
                &mut result.rows[first..],
                &mut result.columns[first..],
                &mut 0.,
            );
            for y in 0..SIDE {
                let i = (first + y) * SIDE;
                scratch.edges(y, 0, &mut result.edges[i..i + SIDE]);
            }
        }
        result
    }
}

pub(crate) fn intensity(v: u8) -> f64 {
    NORMAL[v as usize]
}

pub fn glyph_edges(
    side: usize,
    bank: &[u8],
    spans: &[u32],
    edges: &mut [f32],
    projections: &mut [f32],
    masses: &mut [f32],
) -> Option<usize> {
    let count = faces(side, bank.len())?;
    if spans.len() != count * ROWS * 2 || projections.len() != spans.len() || masses.len() != count
    {
        return None;
    }
    let (rows, cols) = projections.split_at_mut(count * ROWS);
    let mut scratch = Cell::new();
    let mut offset = 0;
    for (face, bytes) in bank.as_chunks::<VOLUME>().0.iter().enumerate() {
        let mut mass = 0.;
        for (g, glyph) in bytes.as_chunks::<AREA>().0.iter().enumerate() {
            let first = face * ROWS + g * SIDE;
            scratch.load(
                glyph,
                |v| (intensity(v) as f32) as f64,
                &mut rows[first..],
                &mut cols[first..],
                &mut mass,
            );
            for y in 0..SIDE {
                let i = 2 * (first + y);
                let range = Row::read(spans[i + 1])?;
                if spans[i] as usize != offset {
                    return None;
                }
                let end = offset + range.len();
                scratch.edges(y, range.first, edges.get_mut(offset..end)?);
                offset = end;
            }
        }
        masses[face] = (mass / VOLUME as f64) as f32;
    }
    (offset == edges.len()).then_some(count)
}

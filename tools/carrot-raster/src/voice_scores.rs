//! Candidate ranking for the deterministic glyph decoder. Float32
//! descriptors, f64 differences and a stable scan are part of the model.
//! Summing across faces is independent. Splitting sums within a face would
//! alter close ties, including among weights of the same family.
use crate::glyph_bank::{Features, ROWS, Row, SIDE, VOLUME, faces, intensity};

#[derive(Default)]
struct Difference {
    ink: f64,
    edge: f64,
}

impl Difference {
    // Ink is identically zero here. Padding for Sobel is 0, and the
    // stabilizer is inside sqrt, rounded to f32 before comparison.
    #[inline]
    fn blank(&mut self, values: &[f32], edges: &[f32]) {
        const ZERO_GRADIENT: f64 = 0.0001_f32 as f64;
        for (&v, &edge) in values.iter().zip(edges) {
            self.ink += (v as f64).abs();
            self.edge += (edge as f64 - ZERO_GRADIENT).abs();
        }
    }

    #[inline]
    fn inked(&mut self, values: &[f32], edges: &[f32], bank: &[u8], reference: &[f32]) {
        for ((&v, &edge), (&b, &e)) in values.iter().zip(edges).zip(bank.iter().zip(reference)) {
            self.ink += (v as f64 - intensity(b)).abs();
            self.edge += (edge as f64 - e as f64).abs();
        }
    }

    fn score(self, rows: f64, columns: f64) -> f64 {
        let projection = 0.5 * (rows / ROWS as f64 + columns / ROWS as f64);
        self.ink / VOLUME as f64 + 0.35 * (self.edge / VOLUME as f64) + 0.5 * projection
    }
}

struct Voice<'a> {
    pixels: &'a [f32],
    desc: Features,
}

struct Catalog<'a> {
    pixels: &'a [u8],
    spans: &'a [u32],
    edges: &'a [f32],
    rows: &'a [f32],
    cols: &'a [f32],
}

impl Catalog<'_> {
    fn score(&self, face: usize, voice: &Voice<'_>) -> Option<f64> {
        let mut diff = Difference::default();
        let mut rows = 0.;
        let mut columns = 0.;

        let ref_bytes = &self.pixels[face * VOLUME..(face + 1) * VOLUME];
        for (row, bank) in ref_bytes.as_chunks::<SIDE>().0.iter().enumerate() {
            let pos = face * ROWS + row;
            let span = Row::read(self.spans[pos * 2 + 1])?;
            let offset = self.spans[pos * 2] as usize;
            let edges = self.edges.get(offset..offset + span.len())?;
            let range = row * SIDE..(row + 1) * SIDE;
            let values = &voice.pixels[range.clone()];
            let generated = &voice.desc.edges[range];
            diff.blank(&values[..span.first], &generated[..span.first]);
            diff.inked(
                &values[span.first..span.end],
                &generated[span.first..span.end],
                &bank[span.first..span.end],
                edges,
            );
            diff.blank(&values[span.end..], &generated[span.end..]);
            rows += (voice.desc.rows[row] as f64 - self.rows[pos] as f64).abs();
            columns += (voice.desc.columns[row] as f64 - self.cols[pos] as f64).abs();
        }
        Some(diff.score(rows, columns))
    }
}

/// All faces in a revised or base catalog have already passed active-ID
/// validation. Keep ordering and family/weight tie breaking in the caller.
pub fn voice_scores(
    side: usize,
    generated: &[f32],
    bank: &[u8],
    spans: &[u32],
    edges: &[f32],
    projections: &[f32],
    scores: &mut [f64],
) -> Option<usize> {
    let count = faces(side, bank.len())?;
    if generated.len() != VOLUME
        || count != scores.len()
        || projections.len() != count * ROWS * 2
        || spans.len() != projections.len()
        || edges.len() > bank.len()
    {
        return None;
    }
    let (rows, cols) = projections.split_at(count * ROWS);
    let catalog = Catalog {
        pixels: bank,
        spans,
        edges,
        rows,
        cols,
    };
    let voice = Voice {
        pixels: generated,
        desc: Features::generated(generated),
    };
    for (index, score) in scores.iter_mut().enumerate() {
        *score = catalog.score(index, &voice)?;
    }
    Some(count)
}

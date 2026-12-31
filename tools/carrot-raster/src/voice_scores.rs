//! Candidate ranking for the deterministic glyph decoder. The scan order
//! of each face matters even for ties between weights of the same family.
//! Process one glyph across all faces before advancing to the next glyph.
use crate::glyph_bank::{AREA, GlyphFeatures, ROWS, Row, SIDE, VOLUME, faces, intensity};
use std::ops::Range;

// An empty reference has no ink. The Sobel stabilizer is inside sqrt
// and the descriptor rounds to f32 before the comparison.
const ZERO_GRADIENT: f64 = 0.0001_f32 as f64;

#[derive(Default, Clone)]
struct Difference {
    ink: f64,
    edge: f64,
    rows: f64,
    columns: f64,
}

impl Difference {
    #[inline]
    fn blank(&mut self, values: &[f32], edges: &[f32]) {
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

    fn score(self) -> f64 {
        let projection = 0.5 * (self.rows / ROWS as f64 + self.columns / ROWS as f64);
        self.ink / VOLUME as f64 + 0.35 * (self.edge / VOLUME as f64) + 0.5 * projection
    }
}

// At 2^15, adjacent f64 numbers differ by 2^-37. This also happens to
// be one f32 step at the smallest possible Sobel magnitude (0.0001).
const ORIGIN: f64 = 32768.;
const LIMIT: f64 = 2. * ORIGIN;

// Keep prefixes for one half-glyph. At the next half the chosen edge
// exponent may change, but each face continues the same scalar scan.
const BATCH: usize = SIDE / 2;

fn edge_origin(totals: &[Difference]) -> f64 {
    // Choose the exponent used by the median edge accumulator. A face
    // outside that interval simply compares its own blank pixels.
    let half = totals.len().div_ceil(2);
    if totals.iter().filter(|s| s.edge >= 2. * LIMIT).count() >= half {
        2. * LIMIT
    } else if totals.iter().filter(|s| s.edge >= LIMIT).count() >= half {
        LIMIT
    } else {
        0.
    }
}

/// Ink and gradient totals on the 2^-37 grid add exactly below LIMIT.
/// For larger gradients, store the rounded prefix at the selected power
/// of two and note the first halfway case reachable from each column.
#[derive(Clone)]
struct BlankRow {
    prefix: [[f64; 2]; SIDE + 1],
    exact: bool,
    step: f64,
    first_tie: usize,
    correction: [i8; SIDE],
}

impl BlankRow {
    fn empty() -> Self {
        Self {
            prefix: [[0.; 2]; SIDE + 1],
            exact: false,
            step: 0.,
            first_tie: SIDE,
            correction: [0; SIDE],
        }
    }

    fn load(&mut self, values: &[f32], edges: &[f32], origin: f64) {
        self.prefix[0] = [0., origin];
        self.step = if origin == 0. {
            0.
        } else {
            origin.next_up() - origin
        };
        let mut ink = 0.;
        let mut edge = origin;
        let mut exact = true;
        for (i, (&v, &e)) in values.iter().zip(edges).enumerate() {
            let x = f64::from(v).abs();
            let y = (f64::from(e) - ZERO_GRADIENT).abs();
            exact &= (ORIGIN + x) - ORIGIN == x;
            ink += x;
            let previous = edge;
            edge += y;
            if origin == 0. {
                exact &= (ORIGIN + y) - ORIGIN == y;
            } else {
                let error = y - (edge - previous);
                self.correction[i] = if error.abs() != 0.5 * self.step {
                    0
                } else if error > 0. {
                    1
                } else {
                    -1
                };
            }
            self.prefix[i + 1] = [ink, edge];
        }
        self.exact = exact && ink < LIMIT;
        if origin == 0. {
            self.exact &= edge < LIMIT;
            return;
        }
        self.exact &= edge < 2. * origin;
        self.first_tie = SIDE;
        let mut next = 0;
        for (i, sign) in self.correction.iter_mut().enumerate().rev() {
            if *sign == 0 {
                *sign = next;
            } else {
                next = *sign;
                self.first_tie = i;
            }
        }
    }

    #[inline]
    fn accumulate(&self, diff: &mut Difference, range: Range<usize>) -> bool {
        let [a, b] = self.prefix[range.start];
        let [c, d] = self.prefix[range.end];
        let ink = diff.ink + (c - a);
        if !same_spacing(diff.ink, ink) {
            return false;
        }
        let mut delta = d - b;
        let edge = if self.step == 0. {
            let edge = diff.edge + delta;
            if !same_spacing(diff.edge, edge) {
                return false;
            }
            edge
        } else {
            if diff.edge.to_bits() >> 52 != b.to_bits() >> 52
                || (range.start != 0 && range.end != SIDE)
            {
                return false;
            }
            // At a fixed spacing, non-ties translate by whole steps.
            // Opposite starting parity reverses only the first tie: both
            // sums then end on even steps and every later rounding agrees.
            if (diff.edge.to_bits() ^ b.to_bits()) & 1 != 0 && range.end > self.first_tie {
                delta += f64::from(self.correction[range.start]) * self.step;
            }
            let edge = diff.edge + delta;
            if edge >= 2. * self.prefix[0][1] {
                return false;
            }
            edge
        };
        diff.ink = ink;
        diff.edge = edge;
        true
    }

    #[inline]
    fn add(&self, diff: &mut Difference, values: &[f32], edges: &[f32], range: Range<usize>) {
        if range.is_empty() || (self.exact && self.accumulate(diff, range.clone())) {
            return;
        }
        diff.blank(&values[range.clone()], &edges[range]);
    }
}

fn same_spacing(start: f64, end: f64) -> bool {
    end < LIMIT && start.to_bits() >> 52 == end.to_bits() >> 52
}

struct VoiceGlyph<'a> {
    pixels: &'a [f32; AREA],
    desc: &'a GlyphFeatures,
    margins: &'a [BlankRow],
    start: usize,
}

struct Catalog<'a> {
    pixels: &'a [u8],
    spans: &'a [u32],
    edges: &'a [f32],
    rows: &'a [f32],
    cols: &'a [f32],
}

impl Catalog<'_> {
    fn add_rows(&self, first: usize, voice: &VoiceGlyph<'_>, diff: &mut Difference) -> Option<()> {
        let start = first + voice.start;
        let bank = &self.pixels[start * SIDE..(start + BATCH) * SIDE];
        let spans = &self.spans[first * 2..(first + SIDE) * 2];
        let rows = &self.rows[first..first + SIDE];
        let cols = &self.cols[first..first + SIDE];
        for (i, bank) in bank.as_chunks::<SIDE>().0.iter().enumerate() {
            let row = voice.start + i;
            let span = Row::read(spans[row * 2 + 1])?;
            let offset = spans[row * 2] as usize;
            let edges = self.edges.get(offset..offset + span.len())?;
            let range = row * SIDE..(row + 1) * SIDE;
            let values = &voice.pixels[range.clone()];
            let generated = &voice.desc.edges[range];
            let blank = &voice.margins[i];
            blank.add(diff, values, generated, 0..span.first);
            diff.inked(
                &values[span.first..span.end],
                &generated[span.first..span.end],
                &bank[span.first..span.end],
                edges,
            );
            blank.add(diff, values, generated, span.end..SIDE);
            diff.rows += (voice.desc.rows[row] as f64 - rows[row] as f64).abs();
            diff.columns += (voice.desc.columns[row] as f64 - cols[row] as f64).abs();
        }
        Some(())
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
    let mut desc = GlyphFeatures::new();
    let mut margins = vec![BlankRow::empty(); BATCH];
    let mut totals = vec![Difference::default(); count];
    for (glyph, pixels) in generated.as_chunks::<AREA>().0.iter().enumerate() {
        desc.load(pixels);
        for start in (0..SIDE).step_by(BATCH) {
            let origin = edge_origin(&totals);
            for (i, margin) in margins.iter_mut().enumerate() {
                let offset = (start + i) * SIDE;
                let range = offset..offset + SIDE;
                margin.load(&pixels[range.clone()], &desc.edges[range], origin);
            }
            let voice = VoiceGlyph {
                pixels,
                desc: &desc,
                margins: &margins,
                start,
            };
            for (face, total) in totals.iter_mut().enumerate() {
                catalog.add_rows(face * ROWS + glyph * SIDE, &voice, total)?;
            }
        }
    }
    for (score, diff) in scores.iter_mut().zip(totals) {
        *score = diff.score();
    }
    Some(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn compare(row: &BlankRow, values: &[f32], edges: &[f32], start: f64, range: Range<usize>) {
        let mut reference = Difference {
            ink: start,
            edge: start,
            ..Difference::default()
        };
        let mut actual = reference.clone();
        reference.blank(&values[range.clone()], &edges[range.clone()]);
        row.add(&mut actual, values, edges, range);
        assert_eq!(actual.ink.to_bits(), reference.ink.to_bits());
        assert_eq!(actual.edge.to_bits(), reference.edge.to_bits());
    }

    #[test]
    fn blank_prefixes_and_suffixes_preserve_every_scalar_addition() {
        let values: [f32; SIDE] = std::array::from_fn(|i| ((83 * i + 1) % 257) as f32 / 256.);
        let edges: [f32; SIDE] = std::array::from_fn(|i| ((17 * i + 3) % 513) as f32 / 128.);
        let mut row = BlankRow::empty();
        row.load(&values, &edges, 0.);
        assert!(row.exact);
        for start in [0., 1. / 3., 1000.1, 32767.75, 65535., 65536., 1e15] {
            for x in 0..=SIDE {
                compare(&row, &values, &edges, start, 0..x);
                compare(&row, &values, &edges, start, x..SIDE);
            }
        }
    }

    #[test]
    fn translated_prefixes_resolve_the_first_halfway_value_in_both_directions() {
        let mut row = BlankRow::empty();
        let values = [0.125; SIDE];
        // At these magnitudes one ULP is two or four of the smallest
        // Sobel increments. Mix exact steps, ties and non-ties.
        for origin in [LIMIT, 2. * LIMIT] {
            let step = origin.next_up() - origin;
            let base = ZERO_GRADIENT as f32;
            for phase in 0..7 {
                let edges: [f32; SIDE] = std::array::from_fn(|i| {
                    let offset = (phase + i as u32 * 11) % 17;
                    if i % 13 == 4 {
                        0.5
                    } else {
                        f32::from_bits(base.to_bits() + offset)
                    }
                });
                row.load(&values, &edges, origin);
                assert!(row.exact && row.first_tie < SIDE);
                for start in [
                    origin,
                    origin + step,
                    origin * 1.5,
                    origin * 1.5 + step,
                    2. * origin - 0.25,
                ] {
                    for x in 0..=SIDE {
                        for range in [0..x, x..SIDE] {
                            let mut expected = Difference {
                                ink: 32.,
                                edge: start,
                                ..Difference::default()
                            };
                            let mut actual = expected.clone();
                            expected.blank(&values[range.clone()], &edges[range.clone()]);
                            if start < 2. * origin - 1. && !range.is_empty() {
                                assert!(row.accumulate(&mut actual, range.clone()));
                            } else {
                                row.add(&mut actual, &values, &edges, range.clone());
                            }
                            assert_eq!(actual.ink.to_bits(), expected.ink.to_bits());
                            assert_eq!(
                                actual.edge.to_bits(),
                                expected.edge.to_bits(),
                                "{origin} {phase} {start} {range:?}"
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn half_step_ties_and_off_grid_samples_replay_the_reference_scan() {
        let mut row = BlankRow::empty();
        let mut values = [2f32.powi(-37); SIDE];
        let edges = [ZERO_GRADIENT as f32; SIDE];
        row.load(&values, &edges, 0.);
        assert!(row.exact);
        // Each addition ties to even at LIMIT. Adding the whole margin
        // in one operation would incorrectly change the accumulator.
        assert!(LIMIT + row.prefix[SIDE][0] > LIMIT);
        compare(&row, &values, &edges, LIMIT, 0..SIDE);
        values[23] = 2f32.powi(-48);
        row.load(&values, &edges, 0.);
        assert!(!row.exact);
        compare(&row, &values, &edges, 0.5, 19..SIDE);
        values[23] = f32::MAX;
        row.load(&values, &edges, 0.);
        assert!(!row.exact);
        compare(&row, &values, &edges, 0.5, 0..SIDE);
    }
}

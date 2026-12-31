//! Independent writing-axis evidence for source-font sizing. Scan the
//! original crop once per band set, storing one count per major position
//! instead of a copy of each pixel coordinate in JavaScript.
use super::source_lines::{Band, Source, interpolate, line_bands, runs};
use crate::font_ink::median;

impl Source<'_> {
    fn major_profile(&self, band: Band, counts: &mut [u32]) {
        if self.vertical {
            for (row, total) in self.mask.chunks_exact(self.width).zip(counts) {
                *total = row[band.clone()].iter().map(|&v| u32::from(v != 0)).sum();
            }
        } else {
            counts.fill(0);
            let rows = &self.mask[band.start * self.width..band.end * self.width];
            for row in rows.chunks_exact(self.width) {
                for (n, &v) in counts.iter_mut().zip(row) {
                    *n += u32::from(v != 0);
                }
            }
        }
    }
}

// Merging two adjacent runs only removes the gap between them. Select
// the surviving gaps in one pass over the order statistic, retaining
// later gaps at the cutoff when several distances are equal.
fn glyph_widths(mut spans: Vec<Band>, expected: usize) -> Vec<f64> {
    if spans.len() > expected {
        let mut gaps: Vec<_> = spans
            .windows(2)
            .enumerate()
            .map(|(i, pair)| (pair[1].start - pair[0].end, i))
            .collect();
        let remove = spans.len() - expected;
        let cutoff = *gaps.select_nth_unstable(remove - 1).1;
        let mut last = 0;
        for i in 1..spans.len() {
            let gap = spans[i].start - spans[last].end;
            if (gap, i - 1) <= cutoff {
                spans[last].end = spans[i].end;
            } else {
                last += 1;
                spans[last] = spans[i].clone();
            }
        }
        spans.truncate(expected);
    }
    spans.iter().map(|r| r.len() as f64).collect()
}

fn glyph_face(counts: &[u32], expected: usize) -> Option<f64> {
    let mut widths = glyph_widths(runs(counts, 2, 2), expected);
    if widths.len() < 2.max((expected as f64 * 0.35).floor() as usize) {
        return None;
    }
    let center = median(&mut widths).max(1.);
    let fits = |&w: &f64| w >= center * 0.38 && w <= center * 2.1;
    if widths.iter().any(fits) {
        widths.retain(fits);
    }
    widths.sort_unstable_by(f64::total_cmp);
    let value = interpolate(widths.len() as u32, 0.7, |i| widths[i]);
    (value >= 4.).then_some(value)
}

/// First row contains masses, second row contains faces (0 if rejected).
/// Keep low-mass bands in the count used to estimate longest line length.
pub fn major_pitch(width: usize, mask: &[u8], plan: &[u32], out: &mut [f64]) -> Option<usize> {
    let (&glyphs, dimensions) = plan.split_last()?;
    let source = Source::read(width, mask, dimensions)?;
    if !(2..=160).contains(&glyphs) || out.len() != 2 * source.lines {
        return None;
    }
    let cross = source.profile();
    let bands = line_bands(&cross, source.lines);
    let mut profile = vec![0; source.major];
    Some(pitch_from_bands(
        &source,
        glyphs,
        &cross,
        &bands,
        &mut profile,
        out,
    ))
}

pub(super) fn pitch_from_bands(
    source: &Source<'_>,
    glyphs: u32,
    cross: &[u32],
    bands: &[Band],
    profile: &mut [u32],
    out: &mut [f64],
) -> usize {
    let expected = (glyphs as usize).div_ceil(bands.len());
    let (mass, face) = out.split_at_mut(source.lines);
    let mut total = 0.;
    for (i, band) in bands.iter().enumerate() {
        mass[i] = cross[band.clone()].iter().sum::<u32>() as f64;
        total += mass[i];
    }
    for (i, band) in bands.iter().enumerate() {
        face[i] = if mass[i] < 3. || mass[i] < total * 0.08 {
            0.
        } else {
            source.major_profile(band.clone(), profile);
            glyph_face(profile, expected).unwrap_or(0.)
        };
    }
    bands.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tied_gaps_merge_on_the_left_first() {
        let spans = vec![0..5, 9..14, 23..28, 32..37, 42..45];
        assert_eq!(glyph_widths(spans.clone(), 5), [5., 5., 5., 5., 3.]);
        assert_eq!(glyph_widths(spans.clone(), 4), [14., 5., 5., 3.]);
        assert_eq!(glyph_widths(spans.clone(), 3), [14., 14., 3.]);
        assert_eq!(glyph_widths(spans.clone(), 2), [14., 22.]);
        assert_eq!(glyph_widths(spans, 1), [45.]);
    }

    #[test]
    fn short_final_column_stays_in_the_geometry() {
        let mut src = [0; 40 * 64];
        for y in 2..62 {
            if y % 15 < 11 {
                src[y * 40 + 4..y * 40 + 14].fill(1);
                if y < 30 {
                    src[y * 40 + 24..y * 40 + 34].fill(254);
                }
            }
        }
        let mut out = [0.; 4];
        assert_eq!(major_pitch(40, &src, &[1, 2, 8], &mut out), Some(2));
        assert_eq!(&out[..2], &[440., 200.]);
        assert_eq!(out[2], 11.);
        assert!(out[3] > 0.);
        assert_eq!(major_pitch(40, &src, &[1, 2, 1], &mut out), None);
        assert_eq!(major_pitch(40, &src, &[1, 2, 8], &mut out[..2]), None);
    }
}

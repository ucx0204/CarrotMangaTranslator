//! Measure the repeated body independently of projection width. The
//! projections only assign components to candidate lines. Cluster scores
//! and secondary (ruby) measurements use their complete original ink.
use super::{
    groups::Groups,
    source_lines::{Band, Source, ink_span, line_bands, line_widths},
    source_pitch::pitch_from_bands,
};
use crate::{
    components::{Component, Neighbors, Run, scan},
    font_ink::median,
};

#[derive(Clone, Copy)]
struct Span {
    start: usize,
    end: usize,
}

impl Span {
    fn size(self) -> usize {
        self.end - self.start
    }

    fn gap(self, other: Self) -> usize {
        self.start
            .max(other.start)
            .saturating_sub(self.end.min(other.end))
    }

    fn overlap(self, other: Self) -> f64 {
        let n = self
            .end
            .min(other.end)
            .saturating_sub(self.start.max(other.start));
        n as f64 / self.size().min(other.size()) as f64
    }

    fn include(&mut self, other: Self) {
        self.start = self.start.min(other.start);
        self.end = self.end.max(other.end);
    }
}

struct Part {
    cross: Span,
    major: Span,
    area: usize,
    runs: std::ops::Range<usize>,
}

impl Part {
    fn read(c: Component, vertical: bool, first: usize, count: usize) -> Self {
        let x = Span {
            start: c.left,
            end: c.right,
        };
        let y = Span {
            start: c.top,
            end: c.bottom,
        };
        let (cross, major) = if vertical { (x, y) } else { (y, x) };
        Self {
            cross,
            major,
            area: c.area,
            runs: first..first + count,
        }
    }

    fn belongs(&self, band: &Band) -> bool {
        let twice = self.cross.start + self.cross.end;
        twice >= 2 * band.start && twice < 2 * band.end
    }

    fn affinity(&self, other: &Self, line_gap: f64) -> bool {
        let small = self.cross.size().min(other.cross.size()) as f64;
        let large = self.cross.size().max(other.cross.size()) as f64;
        if self.major.gap(other.major) as f64 > line_gap.max(large * 1.65)
            || self.cross.gap(other.cross) as f64 > (large * 0.28).max(2.)
        {
            return false;
        }
        // A positive cross overlap already has zero gap. Only a narrow,
        // nested stroke needs to pass the more expensive overlap test.
        small / large >= 0.32
            || (self.cross.overlap(other.cross) >= 0.35 && self.major.overlap(other.major) >= 0.2)
    }
}

/// Store each run once. For a vertical column contribute to its horizontal
/// bearings. For horizontal text a whole run has one cross coordinate.
fn accumulate(source: &Source<'_>, runs: &[Run], counts: &mut [u32]) {
    for run in runs {
        let span = run.range();
        if source.vertical {
            let x = span.start % source.width;
            for value in &mut counts[x..x + span.len()] {
                *value += 1;
            }
        } else {
            counts[span.start / source.width] += span.len() as u32;
        }
    }
}

struct Ink {
    parts: Vec<Part>,
    runs: Vec<Run>,
    profile: Vec<u32>,
    mass: usize,
}

impl Ink {
    fn collect(source: &Source<'_>) -> Option<Self> {
        let mut ink = Self {
            parts: Vec::new(),
            runs: Vec::new(),
            profile: vec![0; source.cross],
            mass: 0,
        };
        let mut scratch = Vec::new();
        scratch.try_reserve_exact(source.mask.len()).ok()?;
        scratch.extend_from_slice(source.mask);
        scan(
            &mut scratch,
            source.width,
            Neighbors::Eight,
            1,
            |part, runs| {
                // Bound the pair search on noisy crops; a declined scan is
                // recomputed from the untouched input by the host.
                if ink.parts.len() >= 4096 {
                    return None;
                }
                ink.parts.push(Part::read(
                    part,
                    source.vertical,
                    ink.runs.len(),
                    runs.len(),
                ));
                ink.mass += part.area;
                accumulate(source, runs, &mut ink.profile);
                ink.runs.try_reserve(runs.len()).ok()?;
                ink.runs.extend_from_slice(runs);
                Some(())
            },
        )?;
        Some(ink)
    }

    fn describe(
        &self,
        source: &Source<'_>,
        pieces: &[&Part],
        members: &[usize],
        counts: &mut [u32],
    ) -> Cluster {
        let mut cross = pieces[members[0]].cross;
        let mut major = pieces[members[0]].major;
        let mut mass = 0;
        for &i in members {
            let p = pieces[i];
            cross.include(p.cross);
            major.include(p.major);
            mass += p.area;
        }
        let range = cross.start..cross.end;
        counts[range.clone()].fill(0);
        for &i in members {
            accumulate(source, &self.runs[pieces[i].runs.clone()], counts);
        }
        let face = ink_span(&counts[range], mass as u32, cross.start);
        let span = major.size() as f64;
        let repetition = (span / face.max(1.)).min(4.);
        let score =
            mass as f64 * (1. + repetition * 0.18) * (1. + members.len().min(10) as f64 * 0.025);
        Cluster {
            face,
            mass,
            span,
            score,
        }
    }

    fn clusters(&self, source: &Source<'_>, band: Band, counts: &mut [u32]) -> Vec<Cluster> {
        let pieces: Vec<_> = self.parts.iter().filter(|p| p.belongs(&band)).collect();
        let line_cross = source.cross as f64 / source.lines as f64;
        let line_gap = (line_cross * 1.4).max(3.);
        let mut groups = Groups::new(pieces.len());
        let mut order: Vec<_> = (0..pieces.len()).collect();
        order.sort_unstable_by_key(|&i| pieces[i].major.start);
        let widest = pieces.iter().map(|p| p.cross.size()).max().unwrap_or(0);
        let reach = line_gap.max(widest as f64 * 1.65);
        for (k, &left) in order.iter().enumerate() {
            let p = pieces[left];
            for &right in &order[k + 1..] {
                let q = pieces[right];
                if q.major.start.saturating_sub(p.major.end) as f64 > reach {
                    break;
                }
                if p.affinity(q, line_gap) {
                    groups.join(left, right);
                }
            }
        }
        let mut clusters: Vec<_> = groups
            .members()
            .into_iter()
            .filter_map(|members| {
                let c = self.describe(source, &pieces, &members, counts);
                (c.face >= 3.
                    && c.face <= line_cross * 1.18
                    && (members.len() >= 2 || c.span >= c.face * 1.2))
                    .then_some(c)
            })
            .collect();
        // Equal scores and masses retain the seed order of the TS scan.
        clusters.sort_by(|a, b| b.score.total_cmp(&a.score).then(b.mass.cmp(&a.mass)));
        clusters
    }
}

struct Cluster {
    face: f64,
    mass: usize,
    span: f64,
    score: f64,
}

/// Publish observations only. The app keeps its Math.log1p confidence
/// calculation, calibration and choice of primary font-size hypothesis.
pub fn component_affinity(
    width: usize,
    mask: &[u8],
    plan: &[u32],
    out: &mut [f64],
) -> Option<usize> {
    let source = Source::read(width, mask, plan)?;
    if out.len() != 6 {
        return None;
    }
    let ink = Ink::collect(&source)?;
    let mut counts = vec![0; source.cross];
    let bands = line_bands(&ink.profile, source.lines);
    Some(measure_affinity(&source, &ink, &bands, &mut counts, out))
}

/// The page estimator asks for three independent observations of the same
/// immutable crop. Collect the ink once, then share its projection and
/// band boundaries. Only the writing-axis calculation depends on glyphs.
/// Status header: number of faces, number of pitch bands, affinity present.
/// The payload uses the same three layouts as the single-observation ABI.
pub fn source_trial(width: usize, mask: &[u8], plan: &[u32], out: &mut [f64]) -> Option<usize> {
    let (&glyphs, dimensions) = plan.split_last()?;
    let source = Source::read(width, mask, dimensions)?;
    if !(2..=160).contains(&glyphs) || out.len() != 9 + 3 * source.lines {
        return None;
    }
    let ink = Ink::collect(&source)?;
    let bands = line_bands(&ink.profile, source.lines);
    let mut counts = vec![0; source.cross.max(source.major)];
    let (header, data) = out.split_at_mut(3);
    let (affinity, data) = data.split_at_mut(6);
    let (faces, pitch) = data.split_at_mut(source.lines);
    header[2] =
        measure_affinity(&source, &ink, &bands, &mut counts[..source.cross], affinity) as f64;
    header[0] = line_widths(&ink.profile, &bands, &mut counts[..source.cross], faces) as f64;
    header[1] = pitch_from_bands(
        &source,
        glyphs,
        &ink.profile,
        &bands,
        &mut counts[..source.major],
        pitch,
    ) as f64;
    Some(1)
}

fn measure_affinity(
    source: &Source<'_>,
    ink: &Ink,
    bands: &[Band],
    counts: &mut [u32],
    out: &mut [f64],
) -> usize {
    if ink.parts.is_empty() {
        return 0;
    }
    let minimum = (source.cross as f64 / source.lines as f64 * 0.22).max(4.);
    let mut primary = Vec::with_capacity(source.lines);
    let mut mass = 0;
    let mut secondary = Vec::new();
    for band in bands {
        let clusters = ink.clusters(source, band.clone(), counts);
        let selected = clusters.iter().position(|c| c.face >= minimum);
        let mut threshold = 4.;
        if let Some(i) = selected {
            let c = &clusters[i];
            mass += c.mass;
            primary.push(c.face);
            threshold = (c.mass as f64 * 0.04).max(4.);
        }
        for (i, c) in clusters.iter().enumerate() {
            if Some(i) != selected && c.mass as f64 >= threshold {
                secondary.push(c.face);
            }
        }
    }
    if primary.is_empty() {
        return 0;
    }
    let face = median(&mut primary);
    for v in &mut primary {
        *v = (*v - face).abs();
    }
    let dispersion = median(&mut primary) / face.max(1.);
    if face < 4. || dispersion > 0.45 {
        return 0;
    }
    secondary.retain(|&v| v <= face * 0.78);
    out.copy_from_slice(&[
        ink.parts.len() as f64,
        primary.len() as f64,
        face,
        mass as f64 / ink.mass as f64,
        dispersion,
        median(&mut secondary),
    ]);
    1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn observes_both_the_repeated_body_and_the_ruby() {
        let mut mask = vec![0; 119 * 193];
        let mut fill = |x: usize, y: usize, width, height| {
            for row in y..y + height {
                mask[row * 119 + x..row * 119 + x + width].fill(255);
            }
        };
        for left in [10, 48, 86] {
            for glyph in 0..5 {
                fill(left, 5 + glyph * 37, 20, 25);
            }
        }
        for x in [3, 108] {
            for glyph in 0..3 {
                fill(x, 12 + glyph * 55, 5, 8);
            }
        }
        let mut out = [0.; 6];
        let before = mask.clone();
        assert_eq!(component_affinity(119, &mask, &[1, 3], &mut out), Some(1));
        assert_eq!(mask, before);
        assert_eq!(&out[..3], &[21., 3., 20.]);
        assert_eq!(out[3], 7500. / 7740.);
        assert_eq!(out[5], 5.);
        assert_eq!(component_affinity(119, &mask, &[1, 3], &mut out[..2]), None);
        assert_eq!(
            component_affinity(119, &[0; 119], &[0, 1], &mut out),
            Some(0)
        );
    }

    #[test]
    fn a_trial_shares_the_same_bands_for_width_affinity_and_major_pitch() {
        use crate::reading_layout::{source_lines::line_faces, source_pitch::major_pitch};

        let mut mask = vec![0; 71 * 127];
        for (i, v) in mask.iter_mut().enumerate() {
            if (i % 71) % 25 < 12 && (i / 71) % 17 < 12 {
                *v = (i % 255 + 1) as u8;
            }
        }
        let before = mask.clone();
        for vertical in [0, 1] {
            for lines in 1..=12 {
                let dimensions = [vertical, lines as u32];
                let plan = [vertical, lines as u32, 19];
                let mut actual = vec![7.; 9 + 3 * lines];
                let mut reference = actual.clone();
                reference[0] = line_faces(71, &mask, &dimensions, &mut reference[9..9 + lines])
                    .unwrap() as f64;
                reference[1] =
                    major_pitch(71, &mask, &plan, &mut reference[9 + lines..]).unwrap() as f64;
                reference[2] = component_affinity(71, &mask, &dimensions, &mut reference[3..9])
                    .unwrap() as f64;
                assert_eq!(source_trial(71, &mask, &plan, &mut actual), Some(1));
                assert_eq!(actual, reference);
            }
        }
        assert_eq!(mask, before);
        let mut out = [7.; 12];
        for plan in [[0, 1, 1], [0, 1, 161], [0, 2, 4], [2, 1, 10]] {
            assert_eq!(source_trial(71, &mask, &plan, &mut out), None);
        }
        assert_eq!(out, [7.; 12]);
    }

    #[test]
    fn excessive_isolated_noise_declines_without_mutation() {
        let mask: Vec<_> = (0..150 * 150)
            .map(|i| u8::from(i % 2 == 0 && (i / 150) % 2 == 0))
            .collect();
        let mut out = [2.; 6];
        assert_eq!(component_affinity(150, &mask, &[0, 1], &mut out), None);
        assert_eq!(out, [2.; 6]);
    }
}

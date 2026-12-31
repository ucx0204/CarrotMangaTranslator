//! Cross-axis band ownership shared by the three independent source-size
//! observations. Keep the whole projection in integer ink counts. Only
//! center updates, valley selection and interpolation need floating point.
use crate::{font_ink::median, ocr::shape};
use std::ops::Range;

pub(super) type Band = Range<usize>;

pub(super) struct Source<'a> {
    pub width: usize,
    pub mask: &'a [u8],
    pub vertical: bool,
    pub lines: usize,
    pub cross: usize,
    pub major: usize,
}

impl<'a> Source<'a> {
    pub fn read(width: usize, mask: &'a [u8], plan: &[u32]) -> Option<Self> {
        let height = shape(mask.len(), width)?;
        let &[vertical, lines] = plan else {
            return None;
        };
        // Same crop budget as sourceFontSizeRaster and line-count lattice.
        if mask.len() > 1_000_000 || vertical > 1 || !(1..=12).contains(&lines) {
            return None;
        }
        let vertical = vertical == 1;
        let (cross, major) = if vertical {
            (width, height)
        } else {
            (height, width)
        };
        Some(Self {
            width,
            mask,
            vertical,
            lines: lines as usize,
            cross,
            major,
        })
    }

    pub fn profile(&self) -> Vec<u32> {
        let mut counts = vec![0; self.cross];
        for (y, row) in self.mask.chunks_exact(self.width).enumerate() {
            if self.vertical {
                for (col, &v) in counts.iter_mut().zip(row) {
                    *col += u32::from(v != 0);
                }
            } else {
                counts[y] = row.iter().map(|&v| u32::from(v != 0)).sum();
            }
        }
        counts
    }
}

/// Close short zero intervals before rejecting narrow runs. All endpoints
/// are exclusive, including at the far edge of a crop.
pub(super) fn runs(profile: &[u32], gap: usize, minimum: usize) -> Vec<Band> {
    let mut active: Vec<Band> = Vec::new();
    for (i, &n) in profile.iter().enumerate() {
        if n == 0 {
            continue;
        }
        if let Some(last) = active.last_mut()
            && i - last.end <= gap
        {
            last.end = i + 1;
        } else {
            active.push(i..i + 1);
        }
    }
    active.retain(|range| range.len() >= minimum);
    active
}

fn balanced(profile: &[u32], bands: &[Band]) -> bool {
    let mut widths: Vec<_> = bands.iter().map(|b| b.len() as f64).collect();
    let mut masses: Vec<_> = bands
        .iter()
        .map(|b| profile[b.clone()].iter().sum::<u32>() as f64)
        .collect();
    let w = median(&mut widths).max(1.);
    let m = median(&mut masses).max(1.);
    widths.iter().all(|&x| x >= w * 0.45 && x <= w * 2.2)
        && masses.iter().all(|&x| x >= m * 0.22 && x <= m * 3.5)
}

fn evenly(start: usize, end: usize, lines: usize) -> Vec<Band> {
    let step = (end - start) as f64 / lines as f64;
    let boundary = |i| (start as f64 + i as f64 * step).round() as usize;
    (0..lines).map(|i| boundary(i)..boundary(i + 1)).collect()
}

// Centers are ordered, and a tie goes to the earlier one. Once the right
// neighbor is strictly nearer the cursor never needs to move left again.
fn cluster_centers(profile: &[u32], support: Band, count: usize) -> Vec<f64> {
    let mut centers: Vec<_> = (0..count)
        .map(|i| support.start as f64 + (i as f64 + 0.5) * support.len() as f64 / count as f64)
        .collect();
    let mut sums = vec![(0u64, 0u64); count];
    for _ in 0..16 {
        sums.fill((0, 0));
        let mut nearest = 0;
        for i in support.clone() {
            let weight = u64::from(profile[i]);
            if weight == 0 {
                continue;
            }
            let x = i as f64;
            while nearest + 1 < count
                && (x - centers[nearest + 1]).abs() < (x - centers[nearest]).abs()
            {
                nearest += 1;
            }
            sums[nearest].0 += i as u64 * weight;
            sums[nearest].1 += weight;
        }
        let mut changed = false;
        for (center, &(total, weight)) in centers.iter_mut().zip(&sums) {
            if weight > 0 {
                let next = total as f64 / weight as f64;
                changed |= next != *center;
                *center = next;
            }
        }
        if !changed {
            break;
        }
    }
    centers
}

fn smooth(profile: &[u32]) -> Vec<f64> {
    let radius = ((profile.len() as f64 * 0.008).round() as usize).max(1);
    let mut head = 0;
    let mut tail = 0;
    let mut mass = 0;
    (0..profile.len())
        .map(|i| {
            while tail < (i + radius + 1).min(profile.len()) {
                mass += profile[tail];
                tail += 1;
            }
            while head < i.saturating_sub(radius) {
                mass -= profile[head];
                head += 1;
            }
            mass as f64 / (tail - head) as f64
        })
        .collect()
}

fn valley(profile: &[f64], a: usize, b: usize, midpoint: f64, gap: f64) -> usize {
    let first = a.min(b).clamp(1, profile.len() - 1);
    let last = a.max(b).clamp(first, profile.len() - 1);
    let scale = profile[first..=last].iter().copied().fold(1., f64::max);
    let mut best = first;
    let mut minimum = f64::INFINITY;
    for (offset, &value) in profile[first..=last].iter().enumerate() {
        let position = first + offset;
        let cost = value / scale + (position as f64 - midpoint).abs() / gap * 0.08;
        if cost < minimum {
            best = position;
            minimum = cost;
        }
    }
    best
}

/// Match selectLineBands for both clear gutters and columns bridged by
/// strokes. Empty ink still produces a single, full-width trial.
pub(super) fn line_bands(profile: &[u32], lines: usize) -> Vec<Band> {
    let n = profile.len();
    let gap = ((n as f64 * 0.012).round() as usize).max(1);
    let minimum = ((n as f64 * 0.025).round() as usize).max(2);
    let active = runs(profile, gap, minimum);
    let mut bands = Vec::with_capacity(lines);
    let (Some(first), Some(last)) = (active.first(), active.last()) else {
        bands.push(0..n);
        return bands;
    };
    if lines == 1 {
        bands.push(first.start..last.end);
        return bands;
    }
    if active.len() == lines && balanced(profile, &active) {
        return active;
    }

    let start = profile.iter().position(|&v| v != 0).unwrap_or(0);
    let end = profile.iter().rposition(|&v| v != 0).map_or(n, |i| i + 1);
    let length = end - start;
    if length < lines * 2 {
        return evenly(start, end, lines);
    }
    let centers = cluster_centers(profile, start..end, lines);
    let densities = smooth(profile);
    let min_band = ((length as f64 / (lines * 5) as f64).round() as usize).max(2);
    let mut previous = start;
    for i in 1..lines {
        let (left, right) = (centers[i - 1], centers[i]);
        let gap = (right - left).max(2.);
        let lower = (previous + min_band).max((left + gap * 0.24).floor() as usize);
        let upper = (end - (lines - i) * min_band).min((right - gap * 0.24).ceil() as usize);
        let split = valley(&densities, lower, upper, (left + right) / 2., gap);
        // A reversed interval is empty. Keep the selected boundary for the
        // next band: the original TS loop allows later bands to overlap.
        bands.push(previous..split.max(previous));
        previous = split;
    }
    bands.push(previous..end.max(previous));
    bands
}

pub(super) fn interpolate(mass: u32, ratio: f64, at: impl Fn(usize) -> f64) -> f64 {
    let position = ratio * (mass - 1) as f64;
    let lo = position.floor() as usize;
    let hi = position.ceil() as usize;
    if lo == hi {
        return at(lo);
    }
    let frac = position - lo as f64;
    at(lo) * (1. - frac) + at(hi) * frac
}

/// Interpolate absolute coordinates, not distances from the band origin.
/// Translating after interpolation can change the last bit of the face.
pub(super) fn ink_span(profile: &[u32], mass: u32, origin: usize) -> f64 {
    let at = |mut rank: usize| {
        for (i, &value) in profile.iter().enumerate() {
            if rank < value as usize {
                return (origin + i) as f64;
            }
            rank -= value as usize;
        }
        (origin + profile.len()) as f64
    };
    interpolate(mass, 0.995, at) - interpolate(mass, 0.005, at) + 1.
}

const DOMINANT_MASS: f64 = 0.85;

fn dense_span(profile: &[u32]) -> usize {
    let target = profile.iter().sum::<u32>() as f64 * DOMINANT_MASS;
    let mut best = profile.len();
    let mut end = 0;
    let mut mass = 0u32;
    for (start, &first) in profile.iter().enumerate() {
        while end < profile.len() && (mass as f64) < target {
            mass += profile[end];
            end += 1;
        }
        if mass as f64 >= target {
            best = best.min(end - start);
        }
        mass -= first;
    }
    best
}

/// Return a compact list of reliable, visible line widths. Keep the
/// original ink for dense spans even when a later line claimed its edge.
pub fn line_faces(width: usize, mask: &[u8], plan: &[u32], out: &mut [f64]) -> Option<usize> {
    let source = Source::read(width, mask, plan)?;
    if out.len() != source.lines {
        return None;
    }
    let profile = source.profile();
    let bands = line_bands(&profile, source.lines);
    let mut remaining = vec![0; source.cross];
    Some(line_widths(&profile, &bands, &mut remaining, out))
}

pub(super) fn line_widths(
    profile: &[u32],
    bands: &[Band],
    remaining: &mut [u32],
    out: &mut [f64],
) -> usize {
    remaining.copy_from_slice(profile);
    let mut measured = Vec::with_capacity(bands.len());
    for band in bands.iter().rev() {
        let counts = &mut remaining[band.clone()];
        let mass = counts.iter().sum::<u32>();
        if mass >= 3 {
            let raw = ink_span(counts, mass, band.start);
            let dense = dense_span(&profile[band.clone()]) as f64 / DOMINANT_MASS;
            measured.push((mass, raw.min(dense)));
        }
        counts.fill(0);
    }
    let mut masses: Vec<_> = measured.iter().map(|&(m, _)| m as f64).collect();
    let minimum = median(&mut masses).max(1.) * 0.12;
    let mut count = 0;
    for (mass, face) in measured.into_iter().rev() {
        if mass as f64 >= minimum && face > 0. {
            out[count] = face;
            count += 1;
        }
    }
    count
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn narrow_satellites_are_closed_before_the_width_cutoff() {
        let v = [1, 0, 2, 0, 0, 1, 0, 0, 1, 3, 0];
        assert_eq!(runs(&v, 1, 2), [0..3, 8..10]);
        assert_eq!(line_bands(&v, 2), [0..3, 8..10]);
        assert_eq!(line_bands(&v, 1).first(), Some(&(0..10)));
        assert_eq!(line_bands(&[1, 0, 1], 3), [0..1, 1..2, 2..3]);
        assert_eq!(line_bands(&[0; 3], 7).first(), Some(&(0..3)));
    }

    #[test]
    fn quantile_interpolation_uses_absolute_coordinates() {
        let mut counts = [12; 12];
        counts[0] = 1;
        counts[11] = 1;
        let expected = (ink_span(&counts, 122, 2) + ink_span(&counts, 122, 25)) * 0.5;
        assert_eq!(expected, 10.789999999999996);
    }

    #[test]
    fn invalid_or_unbounded_grids_are_not_scanned() {
        let mut out = [11.];
        let image = [1; 25];
        for (width, plan) in [
            (0, &[1, 1]),
            (3, &[0, 1]),
            (5, &[2, 1]),
            (5, &[0, 0]),
            (5, &[1, 13]),
        ] {
            assert_eq!(line_faces(width, &image, plan, &mut out), None);
        }
        assert_eq!(line_faces(5, &image, &[1, 2], &mut out), None);
        assert_eq!(out, [11.]);
        assert_eq!(line_faces(5, &image, &[1, 1], &mut out), Some(1));
        assert_eq!(out, [5.]);
    }
}

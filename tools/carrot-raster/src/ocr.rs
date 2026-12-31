//! Hayai page detection masks. Detector grid coordinates are independent
//! from the page coordinate system and from the overlap policy.
use crate::{Rect, components::MAX_PIXELS};

pub(crate) fn shape(n: usize, width: usize) -> Option<usize> {
    if n == 0
        || n > MAX_PIXELS
        || width == 0
        || width > 65535
        || !n.is_multiple_of(width)
        || n / width > 65535
    {
        return None;
    }
    Some(n / width)
}

#[derive(Debug, PartialEq, Eq)]
pub struct RegionMask {
    pub bounds: Rect,
    pub area: usize,
}

pub(crate) struct Projection {
    pub columns: Vec<usize>,
    pub rows: Vec<usize>,
    pub size: usize,
}

impl Projection {
    pub(crate) fn new(width: usize, height: usize) -> Self {
        Self {
            columns: vec![0; width],
            rows: vec![0; height],
            size: 0,
        }
    }

    pub(crate) fn add(&mut self, x: usize, y: usize) {
        self.columns[x] += 1;
        self.rows[y] += 1;
        self.size += 1;
    }

    pub(crate) fn bounds(&self, tail: f64) -> Option<Rect> {
        if self.size == 0 {
            return None;
        }
        let last = (self.size - 1) as f64;
        let low = (tail * last).floor() as usize;
        let high = ((1. - tail) * last).floor() as usize;
        let range = |axis: &[usize]| {
            let mut total = 0;
            let mut first = 0;
            for (i, &area) in axis.iter().enumerate() {
                if total <= low {
                    first = i;
                }
                total += area;
                if total > high {
                    return Some((first, i - first + 1));
                }
            }
            None
        };
        let (x, w) = range(&self.columns)?;
        let (y, h) = range(&self.rows)?;
        Some(Rect { x, y, w, h })
    }
}

/// Binarize positive logits. Select the exact same ranked coordinates as
/// the sorted-pixel reference using two bounded axis histograms. Ratio and
/// gain are supplied by the host's existing OCR policy, never by the model.
pub fn detection_mask(
    logits: &[f32],
    width: usize,
    tail: f64,
    gain: f64,
    mask: &mut [u8],
) -> Option<Option<RegionMask>> {
    let height = shape(mask.len(), width)?;
    if mask.len() != logits.len() || !(0.0..=0.5).contains(&tail) || !gain.is_finite() || gain < 1.
    {
        return None;
    }
    let mut stats = Projection::new(width, height);
    for (y, (src, row)) in logits
        .chunks_exact(width)
        .zip(mask.chunks_exact_mut(width))
        .enumerate()
    {
        for (x, (&logit, v)) in src.iter().zip(row).enumerate() {
            *v = u8::from(logit > 0.);
            if *v != 0 {
                stats.add(x, y);
            }
        }
    }
    let Some(raw) = stats.bounds(0.) else {
        return Some(None);
    };
    let mut bounds = raw;
    let mut area = stats.size;
    if tail > 0. {
        let robust = stats.bounds(tail)?;
        if (raw.w * raw.h) as f64 / (robust.w * robust.h) as f64 >= gain {
            bounds = robust;
            area = 0;
            for (y, row) in mask.chunks_exact_mut(width).enumerate() {
                if !bounds.rows().contains(&y) {
                    row.fill(0);
                    continue;
                }
                row[..bounds.x].fill(0);
                row[bounds.x + bounds.w..].fill(0);
                area += row[bounds.x..bounds.x + bounds.w]
                    .iter()
                    .map(|&x| x as usize)
                    .sum::<usize>();
            }
        }
    }
    Some(Some(RegionMask { bounds, area }))
}

/// Axis totals and first moments in integer grid coordinates. Only reduce
/// to page coordinates after the host chooses the final trimmed mask.
pub fn mask_profile(mask: &[u8], width: usize, profile: &mut [f64]) -> bool {
    let Some(height) = shape(mask.len(), width) else {
        return false;
    };
    if profile.len() != 3 + width + height {
        return false;
    }
    let (summary, axes) = profile.split_at_mut(3);
    let (columns, rows) = axes.split_at_mut(width);
    columns.fill(0.);
    let mut area = 0usize;
    let mut sum_y = 0usize;
    for (y, row) in mask.chunks_exact(width).enumerate() {
        let mut total = 0usize;
        for (col, &bit) in columns.iter_mut().zip(row) {
            if bit != 0 {
                total += 1;
                *col += 1.;
            }
        }
        rows[y] = total as f64;
        area += total;
        sum_y += total * y;
    }
    let sum_x = columns
        .iter()
        .enumerate()
        .map(|(x, &v)| x as f64 * v)
        .sum::<f64>();
    summary.copy_from_slice(&[area as f64, sum_x, sum_y as f64]);
    true
}

pub fn mask_intersection(first: &[u8], second: &[u8]) -> Option<usize> {
    if first.len() != second.len() || first.is_empty() || first.len() > MAX_PIXELS {
        return None;
    }
    Some(
        first
            .iter()
            .zip(second)
            .map(|(&a, &b)| usize::from((a != 0) & (b != 0)))
            .sum(),
    )
}

pub fn union_into(mask: &[u8], dst: &mut [u8]) -> bool {
    if mask.len() != dst.len() || mask.len() > MAX_PIXELS || mask.is_empty() {
        return false;
    }
    for (out, &v) in dst.iter_mut().zip(mask) {
        *out = u8::from(*out != 0 || v != 0);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_rank_at_large_empty_gaps_and_fractional_trim() {
        let mut samples = vec![-1.; 80 * 72];
        samples[0] = 1.;
        samples[2] = f32::NAN;
        samples[80 * 72 - 1] = 1.;
        for y in 20..40 {
            samples[80 * y + 12..80 * y + 40].fill(0.001);
        }
        let mut mask = vec![3; samples.len()];
        let raw = detection_mask(&samples, 80, 0., 1.25, &mut mask)
            .unwrap()
            .unwrap();
        assert_eq!(raw.area, 562);
        assert_eq!(
            raw.bounds,
            Rect {
                x: 0,
                y: 0,
                w: 80,
                h: 72
            }
        );
        let body = detection_mask(&samples, 80, 0.005, 1.25, &mut mask)
            .unwrap()
            .unwrap();
        assert_eq!(body.area, 560);
        assert_eq!(
            body.bounds,
            Rect {
                x: 12,
                y: 20,
                w: 28,
                h: 20
            }
        );
        let mut axes = vec![0.; 155];
        assert!(mask_profile(&mask, 80, &mut axes));
        assert_eq!(&axes[..3], &[560., 560. * 25.5, 560. * 29.5]);
        assert_eq!(axes[3 + 12], 20.);
        assert_eq!(axes[3 + 80 + 25], 28.);
        assert!(!mask_profile(&mask, 80, &mut axes[..3]));
        assert!(detection_mask(&samples, 80, 0.8, 1.25, &mut mask).is_none());
    }
    #[test]
    fn masks_preserve_boolean_semantics_for_opacity_bytes() {
        let a = [2, 0, 255, 3, 0];
        let mut b = [1, 5, 0, 4, 0];
        assert_eq!(mask_intersection(&a, &b), Some(2));
        assert!(union_into(&a, &mut b));
        assert_eq!(b, [1, 1, 1, 1, 0]);
        assert_eq!(mask_intersection(&a, &b[..4]), None);
    }
}

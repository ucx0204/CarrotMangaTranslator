//! Contract each detected region about its own centre. Every contracted
//! band must still fit the original silhouette over its whole block range.
//! Regions share the final crop, including across disconnected lobes.

type Span = [f64; 4];
const EMPTY: Span = [1., 0., 1., 0.];

fn include(bounds: &mut Span, [top, bottom, left, right]: Span) {
    bounds[0] = bounds[0].min(top);
    bounds[1] = bounds[1].max(bottom);
    bounds[2] = bounds[2].min(left);
    bounds[3] = bounds[3].max(right);
}

fn centre(region: &[Span]) -> Option<[f64; 2]> {
    let mut bounds = EMPTY;
    let mut end = 0.;
    for &span in region {
        let [top, bottom, left, right] = span;
        if span.iter().any(|v| !(0.0..=1.0).contains(v))
            || top < end
            || top >= bottom
            || left >= right
        {
            return None;
        }
        include(&mut bounds, span);
        end = bottom;
    }
    Some([(bounds[0] + bounds[1]) / 2., (bounds[2] + bounds[3]) / 2.])
}

// Match intersectBubbleRegionLineBand. The input is ordered and the
// contracted bands advance monotonically, so never revisit a past band.
fn opening(region: &mut &[Span], top: f64, bottom: f64, epsilon: f64) -> Option<[f64; 2]> {
    if top < 0. || bottom > 1. || top >= bottom {
        return None;
    }
    while region.first().is_some_and(|span| span[1] <= top + epsilon) {
        *region = &region[1..];
    }
    let mut cursor = top;
    let mut left = 0_f64;
    let mut right = 1_f64;
    for &[start, end, min, max] in *region {
        if end <= cursor + epsilon {
            continue;
        }
        if start >= bottom - epsilon || start > cursor + epsilon {
            return None;
        }
        let covered = end.min(bottom);
        if covered <= cursor + epsilon {
            continue;
        }
        left = left.max(min);
        right = right.min(max);
        if right <= left + epsilon {
            return None;
        }
        cursor = covered;
        if cursor >= bottom - epsilon {
            return Some([left, right]);
        }
    }
    None
}

fn fit(
    source: &mut &[Span],
    [top, bottom, left, right]: Span,
    [block, inline]: [f64; 2],
    scale: f64,
    epsilon: f64,
) -> Option<Span> {
    let top = block + (top - block) * scale;
    let bottom = block + (bottom - block) * scale;
    let [min, max] = opening(source, top, bottom, epsilon)?;
    let start = inline + (left - inline) * scale;
    let end = inline + (right - inline) * scale;
    let mut left = start.max(min);
    let mut right = end.min(max);
    if right <= left + epsilon {
        // A tapered side has moved clear of the opening. Retain its
        // width where possible, centred in the safe interval.
        let width = (end - start).min(max - min);
        let middle = (min + max) / 2.;
        left = middle - width / 2.;
        right = middle + width / 2.;
    }
    Some([top, bottom, left, right])
}

/// Input: padding ratio, coordinate tolerance, one count per region, spans.
/// Output: shared envelope, surviving counts, compacted and rebased spans.
/// Return zero if no band survives and decline invalid metadata.
pub fn bubble_padding(regions: usize, packed: &[f64], out: &mut [f64]) -> Option<usize> {
    let &[ratio, epsilon, ref data @ ..] = packed else {
        return None;
    };
    if !(1..=4).contains(&regions)
        || !(0.0..1.0).contains(&ratio)
        || ratio == 0.
        || !(0.0..1.0).contains(&epsilon)
        || out.len() != packed.len() + 2
    {
        return None;
    }
    let (counts, raw) = data.split_at_checked(regions)?;
    let (mut source, tail) = raw.as_chunks::<4>();
    if !tail.is_empty() {
        return None;
    }
    let (header, slots) = out.split_at_mut(4 + regions);
    let slots = slots.as_chunks_mut::<4>().0;
    let mut envelope = EMPTY;
    let mut used = 0;
    for (count, kept) in counts.iter().zip(&mut header[4..]) {
        if !(1.0..=256.0).contains(count) || count.fract() != 0. {
            return None;
        }
        let (region, rest) = source.split_at_checked(*count as usize)?;
        source = rest;
        let centre = centre(region)?;
        let mut remaining = region;
        let start = used;
        for &span in region {
            if let Some(fitted) = fit(&mut remaining, span, centre, 1. - ratio, epsilon) {
                include(&mut envelope, fitted);
                slots[used] = fitted;
                used += 1;
            }
        }
        *kept = (used - start) as f64;
    }
    if !source.is_empty() {
        return None;
    }
    if used == 0 {
        return Some(0);
    }
    header[..4].copy_from_slice(&envelope);
    let [top, bottom, left, right] = envelope;
    if top >= bottom || left >= right {
        return None;
    }
    for span in &mut slots[..used] {
        span[0] = (span[0] - top) / (bottom - top);
        span[1] = (span[1] - top) / (bottom - top);
        span[2] = (span[2] - left) / (right - left);
        span[3] = (span[3] - left) / (right - left);
    }
    Some(used)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_disconnected_region_can_vanish_without_changing_the_other_envelope() {
        let plan = [
            0.5, 1e-7, 1., 2., 0., 1., 0., 1., 0., 0.25, 0., 1., 0.75, 1., 0., 1.,
        ];
        let mut out = [6.; 18];
        assert_eq!(bubble_padding(2, &plan, &mut out), Some(1));
        assert_eq!(&out[..6], &[0.25, 0.75, 0.25, 0.75, 1., 0.]);
        assert_eq!(&out[6..10], &[0., 1., 0., 1.]);
        assert_eq!(&out[10..], &[6.; 8]);
        assert_eq!(
            bubble_padding(
                1,
                &[0.5, 1e-7, 2., 0., 0.25, 0., 1., 0.75, 1., 0., 1.],
                &mut out[..13]
            ),
            Some(0)
        );
    }

    #[test]
    fn the_first_and_last_narrow_bands_recentre_inside_their_own_openings() {
        let mut out = [0.; 13];
        let mut plan = [0.5, 1e-7, 2., 0., 0.5, 0., 0.125, 0.5, 1., 0.875, 1.];
        assert_eq!(bubble_padding(1, &plan, &mut out), Some(2));
        assert_eq!(&out[..5], &[0.25, 0.75, 0.03125, 0.96875, 2.]);
        assert_eq!(&out[5..9], &[0., 0.5, 0., 1. / 15.]);
        assert_eq!(&out[9..], &[0.5, 1., 14. / 15., 1.]);
        for (i, value) in [
            (0, 1.),
            (1, f64::NAN),
            (2, 1.5),
            (2, 3.),
            (7, 0.4),
            (8, 1.01),
            (10, 0.75),
        ] {
            let saved = plan[i];
            plan[i] = value;
            assert_eq!(bubble_padding(1, &plan, &mut out), None);
            plan[i] = saved;
        }
        assert_eq!(bubble_padding(1, &plan[..10], &mut out[..12]), None);
        assert_eq!(bubble_padding(1, &plan, &mut out[..7]), None);
    }
}

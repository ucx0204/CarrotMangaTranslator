//! Remove disconnected weak tails only when detector support and area gain
//! agree. Keep data-dependent decisions and thresholds in page coordinates.
use crate::{
    Rect, RegionMask,
    ocr::measured_mask,
    ocr::{Projection, shape},
};

#[derive(Clone, Copy, Debug)]
struct Split {
    before: usize,
    after: usize,
    weak: usize,
    low: bool,
}
impl Split {
    fn gap(&self) -> usize {
        self.after - self.before - 1
    }

    fn weak_side(&self, coordinate: usize) -> bool {
        if self.low {
            coordinate <= self.before
        } else {
            coordinate >= self.after
        }
    }

    fn prune(&self, mask: &mut [u8], w: usize, axis: usize) {
        if axis == 0 {
            for row in mask.chunks_exact_mut(w) {
                if self.low {
                    row[..=self.before].fill(0);
                } else {
                    row[self.after..].fill(0);
                }
            }
        } else if self.low {
            mask[..(self.before + 1) * w].fill(0);
        } else {
            mask[self.after * w..].fill(0);
        }
    }
}

#[derive(Clone, Copy)]
struct Limits {
    gap: f64,
    area: f64,
}

fn candidates(counts: &[usize], limits: Limits) -> Vec<Split> {
    let min = ((counts.len() as f64 * limits.gap).ceil() as usize).max(2);
    let total = counts.iter().sum::<usize>();
    let mut found = Vec::new();
    let mut low = 0;
    let mut previous = None;
    for (after, &area) in counts.iter().enumerate() {
        if area == 0 {
            continue;
        }
        if let Some(before) = previous
            && after - before > min
        {
            let high = total - low;
            let weak = low.min(high);
            if weak as f64 / total as f64 <= limits.area {
                found.push(Split {
                    before,
                    after,
                    weak,
                    low: low <= high,
                });
            }
        }
        previous = Some(after);
        low += area;
    }
    found.sort_by_key(|c| (std::cmp::Reverse(c.gap()), c.weak));
    found
}

struct Probe {
    width: usize,
    height: usize,
    page: [f64; 2],
    detector: [f64; 4],
}

impl Probe {
    fn stats(&self, mask: &[u8], rect: Rect) -> Projection {
        let mut result = Projection::new(self.width, self.height);
        for y in rect.rows() {
            let start = y * self.width + rect.x;
            for (dx, &v) in mask[start..start + rect.w].iter().enumerate() {
                if v != 0 {
                    result.add(rect.x + dx, y);
                }
            }
        }
        result
    }

    fn inside(&self, x: usize, y: usize) -> bool {
        let u = (x as f64 + 0.5) * (self.page[0] / self.width as f64);
        let v = (y as f64 + 0.5) * (self.page[1] / self.height as f64);
        let [l, t, r, b] = self.detector;
        u >= l && u < r && v >= t && v < b
    }

    fn support(&self, mask: &[u8], rect: Rect, axis: usize, c: Split) -> Evidence {
        let mut evidence = Evidence::new();
        for y in rect.rows() {
            let start = y * self.width + rect.x;
            for (dx, &v) in mask[start..start + rect.w].iter().enumerate() {
                if v == 0 {
                    continue;
                }
                let x = rect.x + dx;
                if c.weak_side([x, y][axis]) {
                    evidence.weak_inside += usize::from(self.inside(x, y));
                } else {
                    evidence.body_inside += usize::from(self.inside(x, y));
                    evidence.left = evidence.left.min(x);
                    evidence.top = evidence.top.min(y);
                    evidence.right = evidence.right.max(x + 1);
                    evidence.bottom = evidence.bottom.max(y + 1);
                }
            }
        }
        evidence
    }

    fn tall(&self, rect: Rect, span: f64, ratio: f64) -> bool {
        let x = |v: usize| v as f64 / self.width as f64 * self.page[0];
        let y = |v: usize| v as f64 / self.height as f64 * self.page[1];
        let w = (x(rect.x + rect.w) - x(rect.x)).max(1.);
        let h = (y(rect.y + rect.h) - y(rect.y)).max(1.);
        h / self.page[1].max(1.) >= span && h / w >= ratio
    }
}

struct Evidence {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
    body_inside: usize,
    weak_inside: usize,
}
impl Evidence {
    fn new() -> Self {
        Self {
            left: usize::MAX,
            top: usize::MAX,
            right: 0,
            bottom: 0,
            body_inside: 0,
            weak_inside: 0,
        }
    }
    fn gain(&self, full: Rect) -> f64 {
        let area = self.right.saturating_sub(self.left) * self.bottom.saturating_sub(self.top);
        (full.w * full.h) as f64 / area.max(1) as f64
    }
}

struct Measured<'a> {
    probe: Probe,
    mask: &'a mut [u8],
    projection: Projection,
    bounds: Rect,
}
impl Measured<'_> {
    fn axis(&self, i: usize) -> &[usize] {
        if i == 0 {
            &self.projection.columns
        } else {
            &self.projection.rows
        }
    }

    fn apply(&mut self, c: Split, axis: usize) -> Option<()> {
        c.prune(self.mask, self.probe.width, axis);
        self.projection = self.probe.stats(self.mask, self.bounds);
        self.bounds = self.projection.bounds(0.)?;
        Some(())
    }

    fn unsupported(
        &mut self,
        limits: Limits,
        gain: f64,
        min_body: f64,
        max_tail: f64,
    ) -> Option<()> {
        for axis in 0..2 {
            let splits = candidates(self.axis(axis), limits);
            if splits.is_empty() {
                continue;
            }
            let full = self.projection.bounds(0.)?;
            for c in splits {
                let evidence = self.probe.support(self.mask, full, axis, c);
                let body = self.projection.size - c.weak;
                if evidence.gain(full) >= gain
                    && evidence.body_inside as f64 / body.max(1) as f64 >= min_body
                    && evidence.weak_inside as f64 / c.weak.max(1) as f64 <= max_tail
                {
                    self.apply(c, axis)?;
                    break;
                }
            }
        }
        Some(())
    }

    fn vertical(&mut self, limits: Limits) -> Option<()> {
        // Choose the first widest gap before evaluating weak-side area. A
        // rejected strong split must not expose a narrower alternative.
        let rows = &self.projection.rows;
        let min = ((rows.len() as f64 * limits.gap).ceil() as usize).max(2);
        let mut start = 0;
        let mut end = rows.len();
        let mut area = self.projection.size;
        loop {
            let mut previous = None;
            let mut best = None;
            let mut longest = min - 1;
            let mut low = 0;
            for (y, &n) in rows.iter().enumerate().take(end).skip(start) {
                if n == 0 {
                    continue;
                }
                if let Some(before) = previous
                    && y - before - 1 > longest
                {
                    longest = y - before - 1;
                    let high = area - low;
                    best = Some(Split {
                        before,
                        after: y,
                        weak: low.min(high),
                        low: low <= high,
                    });
                }
                low += n;
                previous = Some(y);
            }
            let Some(c) = best else { break };
            let limit = ((area as f64 * limits.area).floor() as usize).max(1);
            if c.weak > limit || c.weak as f64 / area as f64 > limits.area {
                break;
            }
            if c.low {
                start = c.after;
            } else {
                end = c.before + 1;
            }
            area -= c.weak;
        }
        if area != self.projection.size {
            self.mask[..start * self.probe.width].fill(0);
            self.mask[end * self.probe.width..].fill(0);
            self.projection = self.probe.stats(self.mask, self.bounds);
            self.bounds = self.projection.bounds(0.)?;
        }
        Some(())
    }
}

impl Measured<'_> {
    fn publish(&self, limits: Limits, gain: f64, out: &mut [f64]) -> Option<usize> {
        let box_ = self.bounds;
        let sums = self.projection.moments();
        let mut count = 0;
        for axis in 0..2 {
            let counts = self.axis(axis);
            for c in candidates(counts, limits) {
                let full = self.projection.bounds(0.)?;
                let support = self.probe.support(self.mask, full, axis, c);
                if support.gain(full) < gain {
                    continue;
                }
                let start = 7 + 7 * count;
                out.get_mut(start..start + 7)?.copy_from_slice(&[
                    axis as f64,
                    c.before as f64,
                    c.after as f64,
                    c.weak as f64,
                    f64::from(c.low),
                    support.weak_inside as f64,
                    support.body_inside as f64,
                ]);
                count += 1;
            }
        }
        out.get_mut(..7)?.copy_from_slice(&[
            self.projection.size as f64,
            box_.x as f64,
            box_.y as f64,
            (box_.x + box_.w) as f64,
            (box_.y + box_.h) as f64,
            sums[0],
            sums[1],
        ]);
        Some(count + 1)
    }
}

pub fn text_mask(
    w: usize,
    logits: &[f32],
    args: &[f64],
    mask: &mut [u8],
    out: &mut [f64],
) -> Option<usize> {
    if mask.len() != logits.len() {
        return None;
    }
    text_mask_rows(w, 0, logits, args, mask, out)
}

pub(crate) fn text_mask_rows(
    w: usize,
    first: usize,
    logits: &[f32],
    args: &[f64],
    mask: &mut [u8],
    out: &mut [f64],
) -> Option<usize> {
    let h = shape(mask.len(), w)?;
    let &[
        pw,
        ph,
        l,
        t,
        r,
        b,
        tail,
        gain,
        gap,
        area,
        growth,
        min_body,
        max_tail,
        span,
        ratio,
        vertical_gap,
        vertical_area,
        peer_gap,
        peer_area,
    ] = args
    else {
        return None;
    };
    if args.iter().any(|v| !v.is_finite())
        || pw <= 0.
        || ph <= 0.
        || out.len() < 7
        || [
            gap,
            area,
            min_body,
            max_tail,
            vertical_gap,
            vertical_area,
            peer_gap,
            peer_area,
        ]
        .iter()
        .any(|v| !(0.0..=1.0).contains(v))
    {
        return None;
    }
    let start = first.checked_mul(w)?;
    let end = start.checked_add(logits.len())?;
    let retained = mask.get_mut(start..end)?;
    let Some((RegionMask { mut bounds, .. }, mut measured)) =
        measured_mask(logits, w, tail, gain, retained)?
    else {
        return Some(0);
    };
    // The omitted rows are zeros. They cannot change a rank, but the
    // detector box, gap limits, and first moments all use the full grid.
    if logits.len() != mask.len() {
        bounds.y += first;
        mask[..start].fill(0);
        mask[end..].fill(0);
        if let Some(projection) = &mut measured {
            let kept = projection.rows.len();
            projection.rows.resize(h, 0);
            projection.rows.copy_within(..kept, first);
            projection.rows[..first].fill(0);
        }
    }
    // Independent quantiles of two diagonal samples can intersect at
    // an empty pixel. The detector still owns that box and its identifier.
    let probe = Probe {
        width: w,
        height: h,
        page: [pw, ph],
        detector: [l, t, r, b],
    };
    let projection = measured.unwrap_or_else(|| probe.stats(mask, bounds));
    let mut measured = Measured {
        probe,
        mask,
        projection,
        bounds,
    };
    measured.unsupported(Limits { gap, area }, growth, min_body, max_tail)?;
    if measured.probe.tall(measured.bounds, span, ratio) {
        measured.vertical(Limits {
            gap: vertical_gap,
            area: vertical_area,
        })?;
    }
    measured.publish(
        Limits {
            gap: peer_gap,
            area: peer_area,
        },
        gain,
        out,
    )
}

/// After a peer claims a horizontal tail, recompute vertical candidates
/// on the retained pixels. The quantile and detector trim already ran
/// before ownership was considered and must not run a second time.
pub(crate) fn retained_tails(
    width: usize,
    mask: &mut [u8],
    page: [f64; 2],
    detector: [f64; 4],
    [gap, area, gain]: [f64; 3],
    out: &mut [f64],
) -> Option<usize> {
    let height = shape(mask.len(), width)?;
    let probe = Probe {
        width,
        height,
        page,
        detector,
    };
    let projection = probe.stats(
        mask,
        Rect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        },
    );
    let bounds = projection.bounds(0.)?;
    Measured {
        probe,
        mask,
        projection,
        bounds,
    }
    .publish(Limits { gap, area }, gain, out)
}

pub fn peer_overlap(
    w: usize,
    subject: &[u8],
    other: &[u8],
    args: &[f64],
    out: &mut [u32],
) -> Option<usize> {
    let h = shape(subject.len(), w)?;
    let &[pw, ph, l, t, r, b, axis, before, after, weak_low] = args else {
        return None;
    };
    if args.iter().any(|v| !v.is_finite())
        || axis.fract() != 0.
        || !(0.0..=1.0).contains(&axis)
        || before < 0.
        || before >= after
        || after >= w.max(h) as f64
        || other.len() != subject.len()
        || out.len() != 3
    {
        return None;
    }
    let probe = Probe {
        width: w,
        height: h,
        page: [pw, ph],
        detector: [l, t, r, b],
    };
    let split = Split {
        before: before as usize,
        after: after as usize,
        low: weak_low != 0.,
        weak: 0,
    };
    let (mut tail, mut body, mut inside) = (0, 0, 0);
    for (y, (row, peer)) in subject
        .chunks_exact(w)
        .zip(other.chunks_exact(w))
        .enumerate()
    {
        for (x, (&bit, &v)) in row.iter().zip(peer).enumerate() {
            if bit == 0 {
                continue;
            }
            if split.weak_side([x, y][axis as usize]) {
                tail += u32::from(v != 0);
                inside += u32::from(probe.inside(x, y));
            } else {
                body += u32::from(v != 0);
            }
        }
    }
    out.copy_from_slice(&[tail, body, inside]);
    Some(1)
}

pub fn retain_side(w: usize, src: &[u8], args: &[u32], out: &mut [u8]) -> Option<usize> {
    let h = shape(src.len(), w)?;
    let &[axis, before, after, keep_low] = args else {
        return None;
    };
    let axis = axis as usize;
    let before = before as usize;
    let after = after as usize;
    if axis > 1
        || keep_low > 1
        || out.len() != src.len()
        || before >= after
        || after >= [w, h][axis]
    {
        return None;
    }
    for (v, &bit) in out.iter_mut().zip(src) {
        *v = u8::from(bit != 0);
    }
    let split = Split {
        before,
        after,
        low: keep_low == 0,
        weak: 0,
    };
    // Other callers may choose coordinates inside a nonempty gap. Only
    // retain pixels at or beyond the requested inclusive endpoint.
    let cut = if keep_low == 1 {
        Split {
            after: before + 1,
            ..split
        }
    } else {
        Split {
            before: after - 1,
            ..split
        }
    };
    cut.prune(out, w, axis);
    Some(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independent_quantiles_preserve_the_detector_proposal_when_their_intersection_is_empty() {
        let mut logits = [-1.; 100];
        logits[2 * 10 + 8] = 1.;
        logits[8 * 10 + 2] = 1.;
        let args = [
            10., 10., 0., 0., 9., 9., 0.005, 1.25, 0.02, 0.01, 1.15, 0.85, 0.1, 0.4, 12., 0.04,
            0.08, 0.02, 0.2,
        ];
        let mut mask = [2; 100];
        let mut stats = [0.; 7];
        assert_eq!(
            text_mask(10, &logits, &args, &mut mask, &mut stats),
            Some(1)
        );
        assert_eq!(stats, [0., 2., 2., 3., 3., 0., 0.]);
        assert_eq!(mask, [0; 100]);
        logits.fill(-1.);
        assert_eq!(
            text_mask(10, &logits, &args, &mut mask, &mut stats),
            Some(0)
        );
    }

    #[test]
    fn candidate_priority_is_stable_and_low_wins_ties() {
        let v = candidates(
            &[1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
            Limits { gap: 0., area: 0.5 },
        );
        assert_eq!(
            v.iter().map(|s| s.before).collect::<Vec<_>>(),
            vec![0, 6, 3]
        );
        assert!(v[2].low);
        assert!(!v[1].low);
    }
    #[test]
    fn removes_every_pixel_in_the_open_gap() {
        let mut out = [0; 12];
        assert_eq!(retain_side(6, &[2; 12], &[0, 1, 4, 0], &mut out), Some(1));
        assert_eq!(out, [0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1]);
        assert_eq!(retain_side(6, &[2; 12], &[1, 0, 1, 1], &mut out), Some(1));
        assert_eq!(out, [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
        assert_eq!(retain_side(6, &[2; 12], &[2, 0, 1, 1], &mut out), None);
    }
}

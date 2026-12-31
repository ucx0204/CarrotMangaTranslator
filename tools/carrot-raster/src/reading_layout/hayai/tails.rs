//! Peer support is always measured against the original detections.
//! Horizontal trimming changes the subject used for the vertical trial,
//! never the evidence seen by other proposals.
use super::page::{Page, Proposal};
use crate::{components::plane, text_tails::retained_tails};

struct Tail {
    before: usize,
    after: usize,
    area: usize,
    low: bool,
    own_tail: f64,
    own_body: f64,
}

impl Tail {
    fn read(fields: &[f64; 7], axis: usize, subject: Proposal<'_>) -> Option<Self> {
        let [_, before, after, area, low, own_tail, own_body] = *fields;
        let grid = subject.mask.grid;
        let limit = [grid.width, grid.height][axis];
        if before < 0.
            || after <= before
            || after >= limit as f64
            || area < 1.
            || area >= subject.mask.area as f64
            || !matches!(low, 0. | 1.)
            || [before, after, area].iter().any(|x| x.fract() != 0.)
        {
            return None;
        }
        Some(Self {
            before: before as usize,
            after: after as usize,
            area: area as usize,
            low: low == 1.,
            own_tail,
            own_body,
        })
    }

    fn weak(&self, pos: usize) -> bool {
        if self.low {
            pos <= self.before
        } else {
            pos >= self.after
        }
    }

    fn peer_owner(
        &self,
        axis: usize,
        page: Page<'_>,
        subject: Proposal<'_>,
        peer: Proposal<'_>,
    ) -> bool {
        let [
            _,
            _,
            area_max,
            _,
            subject_min,
            ownership_min,
            overlap_max,
            detector_min,
            _,
            body_min,
            tail_min,
            subject_max,
            gap_min,
        ] = *page.peer;
        let grid = page.grid;
        let [pw, ph] = page.size;
        let mut weak = 0;
        let mut body = 0;
        let mut in_detector = 0;
        subject.mask.points(|x, y| {
            let common = peer.mask.at(x, y);
            if self.weak([x, y][axis]) {
                weak += usize::from(common);
                let u = (x as f64 + 0.5) * (pw / grid.width as f64);
                let v = (y as f64 + 0.5) * (ph / grid.height as f64);
                in_detector += usize::from(peer.detector.contains(u, v));
            } else {
                body += usize::from(common);
            }
        });
        let n = self.area as f64;
        if weak as f64 / n < ownership_min {
            return false;
        }
        let rest = subject.mask.area - self.area;
        let borrowed = subject.score >= subject_min
            && n / subject.mask.area as f64 <= area_max
            && body as f64 / rest.min(peer.mask.area).max(1) as f64 <= overlap_max;
        let gap = subject.detector.gap(peer.detector, axis)
            * ([grid.width, grid.height][axis] as f64 / page.size[axis]);
        let detector_owned = subject.score >= detector_min
            && in_detector as f64 / n >= tail_min
            && self.own_tail / n <= subject_max
            && self.own_body / rest.max(1) as f64 >= body_min
            && gap >= gap_min;
        borrowed || detector_owned
    }
}

fn trim<'a>(
    page: Page<'_>,
    text: &[Proposal<'a>],
    subject: Proposal<'a>,
    candidates: &[[f64; 7]],
    axis: usize,
    original: bool,
) -> Option<Option<Proposal<'a>>> {
    for row in candidates {
        if row[0] != axis as f64 {
            continue;
        }
        let tail = Tail::read(row, axis, subject)?;
        for &peer in text {
            if (original && peer.id == subject.id)
                || peer.score < page.peer[3]
                || peer.mask.area < 2 * tail.area
                || subject.duplicate(peer, false, page)
                || !tail.peer_owner(axis, page, subject, peer)
            {
                continue;
            }
            let edge = if tail.low {
                tail.after
            } else {
                tail.before + 1
            };
            let retained = subject.mask.retain(axis, edge, !tail.low);
            return Some(retained.map(|mask| subject.with_mask(mask, page)));
        }
    }
    Some(None)
}

pub(super) fn owned_text<'a>(page: Page<'_>, text: &[Proposal<'a>]) -> Option<Vec<Proposal<'a>>> {
    let mut result = Vec::with_capacity(text.len());
    let [gain, gap, ratio, _, _, _, _, min_score, detector_ratio, ..] = *page.peer;
    for &subject in text {
        if subject.tails.is_empty() || subject.score < min_score {
            result.push(subject);
            continue;
        }
        let changed = trim(page, text, subject, subject.tails, 0, true)?;
        let kept = if let Some(x) = changed {
            let mut plane = plane(page.grid.width * page.grid.height)?;
            x.mask.expand(&mut plane);
            let mut stats = [0.; 707];
            let n = retained_tails(
                page.grid.width,
                &mut plane,
                page.size,
                x.detector.0,
                [gap, ratio.max(detector_ratio), gain],
                &mut stats,
            )?;
            let rows = stats[7..7 * n].as_chunks::<7>().0;
            trim(page, text, x, rows, 1, false)?.unwrap_or(x)
        } else {
            trim(page, text, subject, subject.tails, 1, true)?.unwrap_or(subject)
        };
        result.push(kept);
    }
    Some(result)
}

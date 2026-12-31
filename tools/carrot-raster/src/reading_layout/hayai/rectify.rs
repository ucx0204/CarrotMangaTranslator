//! Overlap repair reuses the sealed half-pixel partition search. The
//! scratch masks are materialized only for intersecting pairs.
use super::page::{Bounds, Page, Proposal};
use crate::{components::plane, dilate_square, lossless_cut};
use std::collections::BTreeSet;

pub(super) struct Region<'a> {
    pub members: Vec<Proposal<'a>>,
    pub bounds: Bounds,
    pub confidence: f64,
    centroid: [f64; 2],
    area: usize,
}

impl<'a> Region<'a> {
    pub fn build(page: Page<'_>, members: Vec<Proposal<'a>>, padding: f64) -> Self {
        let first = members[0];
        let mut bounds = first.bounds;
        let mut centroid = [0.; 2];
        let mut area = 0;
        let mut confidence = first.score;
        for &member in &members {
            bounds = bounds.join(member.bounds);
            confidence = confidence.max(member.score);
            let at = member.centroid(page);
            for i in 0..2 {
                centroid[i] += at[i] * member.mask.area as f64;
            }
            area += member.mask.area;
        }
        // A verified pair can include a trailing dash down to the panel
        // rule. Only its vertical reading extent is restricted.
        if members.len() == 1 && first.paired {
            let y = bounds.0[1].max(first.detector.0[1].floor());
            let bottom = bounds.0[3].min(first.detector.0[3].ceil());
            if bottom > y {
                bounds.0[1] = y;
                bounds.0[3] = bottom;
            }
        }
        Self {
            members,
            bounds: bounds.pad(page.size, padding),
            confidence,
            centroid: centroid.map(|v| v / area.max(1) as f64),
            area,
        }
    }

    fn merge(&mut self, mut other: Self) {
        self.members.append(&mut other.members);
        self.bounds = self.bounds.join(other.bounds);
        self.confidence = self.confidence.max(other.confidence);
        let total = self.area + other.area;
        self.centroid = std::array::from_fn(|i| {
            (self.centroid[i] * self.area as f64 + other.centroid[i] * other.area as f64)
                / total.max(1) as f64
        });
        self.area = total;
    }

    fn render(&self, mask: &mut [u8]) {
        mask.fill(0);
        for item in &self.members {
            item.mask.expand(mask);
        }
    }
}

fn cut(
    page: Page<'_>,
    left: &mut Region<'_>,
    right: &mut Region<'_>,
    margin: f64,
    scratch: &mut Vec<u8>,
) -> Option<bool> {
    let width = page.grid.width;
    let n = width * page.grid.height;
    if scratch.is_empty() {
        *scratch = plane(4 * n)?;
    }
    let (a, rest) = scratch.split_at_mut(n);
    let (b, rest) = rest.split_at_mut(n);
    let (union, guard) = rest.split_at_mut(n);
    left.render(a);
    right.render(b);
    // Dilation distributes over union, including previously merged effects.
    for ((bit, &x), &y) in union.iter_mut().zip(a.iter()).zip(b.iter()) {
        *bit = x | y;
    }
    if !dilate_square(union, width, 1, guard) {
        return None;
    }
    let mut plan = [0.; 15];
    plan[..4].copy_from_slice(&left.bounds.0);
    plan[4..6].copy_from_slice(&left.centroid);
    plan[6..10].copy_from_slice(&right.bounds.0);
    plan[10..12].copy_from_slice(&right.centroid);
    plan[12..14].copy_from_slice(&page.size);
    plan[14] = margin;
    let mut cropped = [0.; 8];
    if !lossless_cut(a, b, guard, &plan, &mut cropped)? {
        return Some(false);
    }
    left.bounds.0.copy_from_slice(&cropped[..4]);
    right.bounds.0.copy_from_slice(&cropped[4..]);
    Some(true)
}

#[derive(Default)]
pub(super) struct Changes {
    pub cuts: usize,
    pub merges: usize,
    pub skips: usize,
}

pub(super) fn rectify(
    page: Page<'_>,
    regions: &mut Vec<Region<'_>>,
    dialogue: bool,
) -> Option<Changes> {
    let mut scratch = Vec::new();
    let mut changes = Changes::default();
    let margin = if dialogue { 2. } else { 0. };
    let mut skipped = BTreeSet::new();
    'passes: for _ in 0..500 {
        for i in 0..regions.len() {
            for j in i + 1..regions.len() {
                let (before, after) = regions.split_at_mut(j);
                let (left, right) = (&mut before[i], &mut after[0]);
                if left.bounds.intersection(right.bounds) <= 0. || skipped.contains(&(i, j)) {
                    continue;
                }
                if cut(page, left, right, margin, &mut scratch)? {
                    changes.cuts += 1;
                } else if dialogue {
                    // Dialogue rectangles only shrink. No later candidate
                    // can cover a protected pixel missed by every cut now.
                    // The two member lists and their slots never change.
                    skipped.insert((i, j));
                    continue;
                } else {
                    let second = regions.remove(j);
                    regions[i].merge(second);
                    changes.merges += 1;
                }
                continue 'passes;
            }
        }
        break;
    }
    changes.skips = skipped.len();
    Some(changes)
}

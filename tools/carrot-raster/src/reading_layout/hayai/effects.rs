//! Keep score order stable. A rejected earlier proposal must never
//! participate in a later duplicate decision or panel grouping.
use super::{
    super::groups::Groups,
    page::{Bounds, Page, Proposal},
    rectify::Region,
};

fn duplicates_text(page: Page<'_>, effect: Proposal<'_>, text: Proposal<'_>) -> bool {
    let [_, _, _, _, _, min_box, min_mask, min_iou, ..] = *page.effect;
    let contained = effect.bounds.contained(text.bounds);
    let iou = effect.bounds.iou(text.bounds);
    (contained >= min_box && iou >= min_iou)
        || ((iou >= 0.65 || contained >= min_box) && {
            let support = effect.inside(text);
            (iou >= 0.65 && support >= 0.75) || (contained >= min_box && support >= min_mask)
        })
}

fn duplicate(candidate: Proposal<'_>, kept: Proposal<'_>) -> bool {
    let contained = candidate.bounds.contained(kept.bounds);
    let reverse = kept.bounds.contained(candidate.bounds);
    if contained.max(reverse) >= 0.9 && candidate.bounds.iou(kept.bounds) >= 0.45 {
        return true;
    }
    if contained < 0.72 && reverse < 0.9 {
        return false;
    }
    let overlap = candidate.mask.overlap(kept.mask) as f64;
    (contained >= 0.72 && overlap / candidate.mask.area.max(1) as f64 >= 0.42)
        || (reverse >= 0.9
            && overlap / kept.mask.area.max(1) as f64 >= 0.55
            && candidate.score <= kept.score)
}

fn blocked(
    page: Page<'_>,
    item: Proposal<'_>,
    text: &[Proposal<'_>],
    kept: &[Proposal<'_>],
) -> bool {
    let [_, _, _, _, oversized, _, _, _, min_text, broad, ..] = *page.effect;
    if item.score < oversized
        && item.bounds.extent(1) / page.size[1] >= 0.45
        && item.bounds.extent(0) / page.size[0] <= 0.35
    {
        return true;
    }
    let mut enclosed = 0;
    for &lettering in text {
        if item.score < broad && lettering.bounds.contained(item.bounds) >= min_text {
            enclosed += 1;
        }
        if enclosed >= 2 || duplicates_text(page, item, lettering) {
            return true;
        }
    }
    kept.iter().any(|&v| duplicate(item, v))
}

fn panel_owner(page: Page<'_>, item: Proposal<'_>, panels: &[Proposal<'_>]) -> Option<usize> {
    let [.., min_mask, min_box, _, _, _] = *page.effect;
    let mut owner = None;
    let mut support = -1.;
    let mut score = -1.;
    for &panel in panels {
        let inside = item.inside(panel);
        let contained = item.bounds.contained(panel.bounds);
        let centered = item.center_in(panel, page);
        if inside < min_mask && contained < min_box && (!centered || contained < 0.35) {
            continue;
        }
        let value = inside.max(contained * if centered { 0.95 } else { 0.75 });
        if value > support || (value == support && panel.score > score) {
            owner = Some(panel.id);
            score = panel.score;
            support = value;
        }
    }
    owner
}

fn adjacent(page: Page<'_>, a: Bounds, b: Bounds, in_panel: bool) -> bool {
    let [
        max_gap,
        min_gap,
        scale,
        min_overlap,
        ..,
        aligned_gap,
        aligned_scale,
        aligned_overlap,
    ] = *page.effect;
    let aspect = |r: Bounds| r.extent(0) / r.extent(1).max(1.);
    if aspect(a).max(aspect(b)) >= 2. && aspect(a).min(aspect(b)) <= 0.5 {
        return false;
    }
    let ratio = a.area().min(b.area()) / a.area().max(b.area()).max(1.);
    (0..2).any(|axis| {
        let cross = 1 - axis;
        let gap = a.gap(b, axis);
        let extent = a.extent(cross).min(b.extent(cross));
        let overlap = a.overlap(b, cross);
        let limit = max_gap.min(min_gap.max(scale * extent));
        (gap <= limit && overlap >= min_overlap)
            || (in_panel
                && ratio >= 0.35
                && gap <= aligned_gap.min(aligned_scale * extent)
                && overlap >= aligned_overlap)
    })
}

fn groups(page: Page<'_>, pieces: &[Proposal<'_>], panels: &[Proposal<'_>]) -> Vec<Vec<usize>> {
    let owners: Vec<_> = pieces
        .iter()
        .map(|&p| panel_owner(page, p, panels))
        .collect();
    let mut sets = Groups::new(pieces.len());
    for i in 0..pieces.len() {
        for j in i + 1..pieces.len() {
            if owners[i] == owners[j]
                && adjacent(
                    page,
                    pieces[i].bounds,
                    pieces[j].bounds,
                    owners[i].is_some(),
                )
            {
                sets.join(i, j);
            }
        }
    }
    sets.members()
}

pub(super) fn effects<'a>(
    page: Page<'_>,
    mut candidates: Vec<Proposal<'a>>,
    text: &[Proposal<'a>],
    panels: &[Proposal<'a>],
) -> (Vec<Region<'a>>, usize) {
    // Scores are finite. Equal scores retain detector order, as in Array.sort.
    candidates.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut kept = Vec::with_capacity(candidates.len());
    let mut rejected = 0;
    for candidate in candidates {
        if blocked(page, candidate, text, &kept) {
            rejected += 1;
        } else {
            kept.push(candidate);
        }
    }
    let padding = (page.size[0].min(page.size[1]) * 0.006).clamp(3., 12.);
    let mut result = Vec::new();
    for group in groups(page, &kept, panels) {
        let first = kept[group[0]];
        if group.len() == 1
            && first.score < 0.5
            && page.fraction(first.bounds) >= 0.18
            && page.ink_density(first.mask.area, first.bounds) <= 0.18
        {
            rejected += 1;
            continue;
        }
        let members = group.into_iter().map(|i| kept[i]).collect();
        result.push(Region::build(page, members, padding));
    }
    (result, rejected)
}

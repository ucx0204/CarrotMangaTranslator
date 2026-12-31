//! Dialogue ownership and isolation of disjoint children of a detector
//! composite. Projections precede trimming, and the original assignments
//! survive any subsequent change to a text mask.
use super::{
    super::groups::Groups,
    page::{Page, Proposal},
    rectify::Region,
    tails::owned_text,
};
use crate::Rect;

fn reject(
    page: Page<'_>,
    item: Proposal<'_>,
    bubbles: &[Proposal<'_>],
    panels: &[Proposal<'_>],
) -> bool {
    let [min_area, max_density, max_support, min_height, min_aspect] = *page.sparse;
    let width = item.bounds.extent(0).max(1.);
    let height = item.bounds.extent(1).max(1.);
    if height / page.size[1].max(1.) >= min_height && height / width >= min_aspect && !item.verified
    {
        return true;
    }
    page.fraction(item.bounds) >= min_area
        && page.ink_density(item.mask.area, item.bounds) <= max_density
        && max_support > 0.
        && bubbles
            .iter()
            .chain(panels)
            .all(|&container| item.inside(container) < max_support)
}

fn bubble_owner(page: Page<'_>, subject: Proposal<'_>, bubbles: &[Proposal<'_>]) -> Option<usize> {
    let mut best = None;
    let mut support = -1.;
    let mut score = -1.;
    for &bubble in bubbles {
        let inside = subject.inside(bubble);
        let contained = subject.bounds.contained(bubble.bounds);
        let centered = subject.center_in(bubble, page);
        if inside < page.dialogue[0] && (!centered || contained < 0.6) {
            continue;
        }
        let value = inside.max(contained * if centered { 0.92 } else { 0.65 });
        if value > support || (value == support && bubble.score > score) {
            support = value;
            score = bubble.score;
            best = Some(bubble.id);
        }
    }
    best
}

fn duplicates(page: Page<'_>, text: &[Proposal<'_>], owners: &[Option<usize>]) -> Groups {
    let mut groups = Groups::new(text.len());
    for i in 0..text.len() {
        for j in i + 1..text.len() {
            if owners[i] == owners[j] && text[i].duplicate(text[j], owners[i].is_none(), page) {
                groups.join(i, j);
            }
        }
    }
    groups
}

fn rect_edges(rect: Rect) -> [usize; 4] {
    [rect.x, rect.y, rect.x + rect.w, rect.y + rect.h]
}

struct Division {
    axis: usize,
    keep_low: bool,
    edge: usize,
    coverage: f64,
}

struct Child {
    index: usize,
    area: usize,
    rect: [usize; 4],
    intersection: usize,
    same: bool,
}

fn separate(page: Page<'_>, parent: usize, a: &Child, b: &Child) -> Option<Division> {
    let [
        min_coverage,
        min_child,
        min_contribution,
        max_overlap,
        min_gap,
    ] = *page.composite;
    let gap = |i: usize| {
        a.rect[i]
            .max(b.rect[i])
            .saturating_sub(a.rect[i + 2].min(b.rect[i + 2]))
    };
    let x = gap(0);
    let y = gap(1);
    let axis = usize::from(y > x);
    if (x.max(y) as f64) < min_gap {
        return None;
    }
    // min_gap is strictly positive, so the two tight grid boxes and the
    // two intersections with the parent are disjoint. Count each once.
    let coverage = (a.intersection + b.intersection) as f64 / parent.max(1) as f64;
    if max_overlap < 0.
        || coverage < min_coverage
        || [a, b].iter().any(|v| {
            v.intersection as f64 / (v.area.max(1) as f64) < min_child
                || v.intersection as f64 / (parent.max(1) as f64) < min_contribution
        })
    {
        return None;
    }
    let a_is_low = a.rect[axis] < b.rect[axis];
    let keep_low = a_is_low == a.same;
    let own = if a.same { a } else { b };
    Some(Division {
        axis,
        keep_low,
        coverage,
        edge: own.rect[axis + if keep_low { 2 } else { 0 }],
    })
}

fn best_division(
    page: Page<'_>,
    text: &[Proposal<'_>],
    roots: &[usize],
    boxes: &[Option<Rect>],
    index: usize,
) -> Option<Division> {
    let subject = text[index];
    // Only a subject sharing a duplicate root with a smaller child can
    // be separated. The common all-distinct case has no cubic search.
    if boxes[index].is_none()
        || !text
            .iter()
            .enumerate()
            .any(|(j, other)| roots[j] == roots[index] && other.mask.area < subject.mask.area)
    {
        return None;
    }
    let children: Vec<_> = text
        .iter()
        .enumerate()
        .filter(|(_, child)| child.mask.area < subject.mask.area)
        .filter_map(|(j, child)| {
            Some(Child {
                index: j,
                rect: rect_edges(boxes[j]?),
                area: child.mask.area,
                intersection: subject.mask.overlap(child.mask),
                same: roots[j] == roots[index],
            })
        })
        .collect();
    let mut best: Option<Division> = None;
    for (i, a) in children.iter().enumerate() {
        for b in &children[i + 1..] {
            if roots[a.index] == roots[b.index] || a.same == b.same {
                continue;
            }
            if let Some(candidate) = separate(page, subject.mask.area, a, b)
                && best
                    .as_ref()
                    .is_none_or(|v| candidate.coverage > v.coverage)
            {
                best = Some(candidate);
            }
        }
    }
    best
}

fn isolate<'a>(page: Page<'_>, text: &mut [Proposal<'a>], groups: &mut Groups) -> bool {
    let roots: Vec<_> = (0..text.len()).map(|i| groups.find(i)).collect();
    if roots.iter().enumerate().all(|(i, &root)| root == i) {
        return false;
    }
    let boxes: Vec<_> = text
        .iter()
        .map(|p| p.mask.clipped(p.mask.rect).map(|m| m.rect))
        .collect();
    let mut changes = Vec::new();
    for (i, subject) in text.iter().enumerate() {
        if let Some(cut) = best_division(page, text, &roots, &boxes, i)
            && let Some(mask) = subject.mask.retain(cut.axis, cut.edge, cut.keep_low)
        {
            changes.push((i, subject.with_mask(mask, page)));
        }
    }
    // All decisions above saw the same original masks.
    let changed = !changes.is_empty();
    for (i, item) in changes {
        text[i] = item;
    }
    changed
}

pub(super) struct Dialogue<'a> {
    pub text: Vec<Proposal<'a>>,
    pub regions: Vec<Region<'a>>,
    pub rejected: usize,
}

pub(super) fn dialogue<'a>(
    page: Page<'_>,
    proposals: &[Proposal<'a>],
    bubbles: &[Proposal<'a>],
    panels: &[Proposal<'a>],
) -> Option<Dialogue<'a>> {
    if page.composite[4] <= 0. {
        return None;
    }
    let mut text = owned_text(page, proposals)?;
    text.retain(|&v| !reject(page, v, bubbles, panels));
    let rejected = proposals.len() - text.len();
    let owners: Vec<_> = text
        .iter()
        .map(|&p| bubble_owner(page, p, bubbles))
        .collect();
    let mut groups = duplicates(page, &text, &owners);
    if isolate(page, &mut text, &mut groups) {
        groups = duplicates(page, &text, &owners);
    }
    let regions = groups
        .members()
        .into_iter()
        .map(|ids| Region::build(page, ids.into_iter().map(|i| text[i]).collect(), 5.))
        .collect();
    Some(Dialogue {
        text,
        regions,
        rejected,
    })
}

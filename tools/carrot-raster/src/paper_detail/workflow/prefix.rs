//! The interiors of two outlined letters above the OCR box are evidence
//! only when they line up with two recognised outlines in the same column.
use super::Layout;
use crate::components::{Component, Neighbors, scan};
use std::ops::Range;

struct Counter {
    part: Component,
    // Only unselected counters above the word need their original runs.
    runs: Range<usize>,
}

impl Counter {
    fn aligned(&self, other: &Self, em: f64) -> bool {
        let center = |p: Component| p.left + p.right;
        (center(self.part).abs_diff(center(other.part)) as f64) * 0.5 < 0.23 * em
    }
}

fn fits(f: &Layout, p: Component) -> bool {
    let em = f.em;
    let area = p.area as f64;
    area >= em * em * 0.045
        && area <= em * em * 0.45
        && p.width() as f64 >= 0.2 * em
        && p.width() as f64 <= em
        && p.left >= f.word.x
        && p.right <= f.word.x + f.word.w
        && p.top > 0
        && p.bottom < f.bounds.h
        && p.height() as f64 <= em * 1.9
}

// Components already arrive in increasing top-row order. Keep that order
// for the first aligned successor and the pair above the reading.
fn leading(f: &Layout, parts: &[Counter]) -> Option<[Range<usize>; 2]> {
    let y = f.word.y;
    let (above, selected) = parts.split_at(parts.partition_point(|p| p.part.top < y));
    if above.len() < 2 {
        return None;
    }
    for first in selected {
        if (first.part.top - y) as f64 > 0.55 * f.em {
            break;
        }
        let aligned = |p: &&Counter| first.aligned(p, f.em);
        let mut pair = above.iter().filter(aligned);
        let (Some(top), Some(bottom), None) = (pair.next(), pair.next(), pair.next()) else {
            continue;
        };
        if first.part.top <= bottom.part.bottom
            || (first.part.top - bottom.part.bottom) as f64 >= f.em * 0.65
            || bottom.part.top as f64 - top.part.bottom as f64 >= 0.5 * f.em
        {
            continue;
        }
        let next = selected
            .iter()
            .filter(aligned)
            .find(|p| p.part.top > first.part.bottom);
        if next.is_some_and(|p| (p.part.top - first.part.bottom) as f64 <= 0.68 * f.em) {
            return Some([top.runs.clone(), bottom.runs.clone()]);
        }
    }
    None
}

pub fn workflow_prefix(
    stride: usize,
    gray: &[u8],
    mark: &[u8],
    data: &[u8],
    layout: &[u32],
    params: &[f64],
    holes: &mut [u8],
) -> Option<usize> {
    let &[em] = params else { return None };
    let f = Layout::read(stride, layout, em, gray.len())?;
    if layout.len() != 8
        || gray.len() != mark.len()
        || gray.len() != data.len()
        || gray.len() != holes.len()
        || f.word.h <= f.word.w
        || !(14.0..=64.).contains(&em)
    {
        return None;
    }
    let mut parts = Vec::new();
    let mut saved = Vec::new();
    for (v, &tone) in holes.iter_mut().zip(gray) {
        *v = u8::from(tone > 125);
    }
    scan(holes, f.bounds.w, Neighbors::Eight, 2, |part, runs| {
        if !fits(&f, part) {
            return Some(());
        }
        let (mut light, mut selected) = (0, 0);
        for run in runs {
            for i in run.range() {
                light += usize::from(gray[i] > 211);
                selected += usize::from(mark[i] != 0 && data[i] != 0);
            }
        }
        if (light as f64) < 0.25 * part.area as f64 {
            return Some(());
        }
        let start = saved.len();
        if part.top < f.word.y {
            if selected != 0 {
                return Some(());
            }
            saved.try_reserve(runs.len()).ok()?;
            saved.extend_from_slice(runs);
        } else if selected as f64 <= 0.85 * part.area as f64 || (part.height() as f64) < 0.5 * f.em
        {
            return Some(());
        }
        parts.try_reserve(1).ok()?;
        parts.push(Counter {
            part,
            runs: start..saved.len(),
        });
        Some(())
    })?;
    let Some(pair) = leading(&f, &parts) else {
        return Some(0);
    };
    for range in pair {
        for run in &saved[range] {
            holes[run.range()].fill(1);
        }
    }
    Some(1)
}

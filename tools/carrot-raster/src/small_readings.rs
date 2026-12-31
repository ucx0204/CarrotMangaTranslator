//! Complete small readings using confirmed letters as witnesses. All
//! candidate components and their paper samples are decided before writing.
use crate::{
    Component, Neighbors,
    components::{Run, scan},
    masks::boundary_distances,
    rgba::Pixel,
    stroke::ink_pixels,
    stroke_paper::Matte,
};
use std::cmp::Reverse;

struct Mark {
    part: Component,
    runs: Vec<Run>,
    selected: usize,
    removed: bool,
}
impl Mark {
    fn read(p: Component, runs: &[Run], f: &Matte<'_>, out: &[Pixel]) -> Self {
        let mut selected = 0;
        let mut erased = 0;
        for i in ink_pixels(runs) {
            selected += usize::from(f.mask[i] != 0);
            erased += usize::from(
                out[i][1] >= 245 && u16::from(out[i][1]) > u16::from(f.image.pixels[i][1]) + 20,
            );
        }
        Self {
            part: p,
            runs: runs.to_vec(),
            selected,
            removed: erased as f64 > 0.92 * p.area as f64,
        }
    }
    fn body(&self) -> bool {
        let p = self.part;
        self.removed && self.selected != 0 && p.area >= 20 && p.width() >= 7 && p.height() >= 8
    }
    fn dot(&self) -> bool {
        let p = self.part;
        let (w, h) = (p.width(), p.height());
        let span = w.max(h);
        (2..=9).contains(&span)
            && w.min(h) as f64 >= 0.73 * span as f64
            && p.area as f64 >= 0.53 * w as f64 * h as f64
    }
    fn between(&self, letters: &[Component]) -> bool {
        let mark = self.part;
        let (w, h) = (mark.width(), mark.height());
        if self.selected == 0
            || !(4..=11).contains(&w)
            || !(4..=12).contains(&h)
            || mark.area as f64 > 0.85 * w as f64 * h as f64
        {
            return false;
        }
        let (mut left, mut right) = (false, false);
        for p in letters {
            let (pw, ph) = (p.width() as f64, p.height() as f64);
            let gap = p.mid_x() - mark.mid_x();
            if ph >= 1.68 * h as f64
                && pw >= 1.62 * w as f64
                && (p.mid_y() - mark.mid_y()).abs() <= 0.32 * ph
                && gap.abs() >= 0.45 * pw
                && gap.abs() <= 0.95 * pw
            {
                left |= gap < 0.;
                right |= gap > 0.;
            }
        }
        left && right
    }
    fn owned(&self) -> bool {
        self.selected as f64 >= 0.3 * self.part.area as f64
    }
}

fn exclamation(bar: Component, dot: Component) -> bool {
    let (w, h) = (dot.width(), dot.height());
    let top = bar.height() as f64;
    top >= 1.6 * bar.width() as f64
        && h >= 3
        && w.min(h) as f64 >= 0.62 * w.max(h) as f64
        && dot.area as f64 >= 0.5 * w as f64 * h as f64
        && bar.area as f64 >= 1.65 * dot.area as f64
        && bar.area <= 12 * dot.area
        && dot.top >= bar.bottom
        && (dot.top - bar.bottom) as f64 <= 0.65 * top
        && (dot.mid_x() - bar.mid_x()).abs() <= 0.57 * top
}

fn endings(marks: &[Mark], dots: &[usize], letters: &[Component]) -> Vec<bool> {
    let mut paired = vec![false; marks.len()];
    for &i in dots {
        let dot = &marks[i];
        if !dot.owned() {
            continue;
        }
        for (j, s) in marks.iter().enumerate() {
            let bar = s.part;
            if !s.owned() || !exclamation(bar, dot.part) {
                continue;
            }
            let follows = letters.iter().any(|p| {
                bar.top >= p.bottom
                    && (bar.top - p.bottom) as f64 <= 1.2 * bar.height() as f64
                    && (bar.mid_x() - p.mid_x()).abs() <= 0.48 * p.width() as f64
            });
            if follows {
                paired[i] = true;
                paired[j] = true;
            }
        }
    }
    paired
}

fn matches(a: Component, b: Component) -> bool {
    (a.mid_y() - b.mid_y()).abs() <= 7.2 * a.height() as f64
        && (a.mid_x() - b.mid_x()).abs() <= 1.25
        && a.width().abs_diff(b.width()) <= 1
        && a.height().abs_diff(b.height()) <= 1
        && a.area.abs_diff(b.area) as f64 <= 0.32 * a.area as f64
}

fn pause(index: usize, marks: &[Mark], dots: &[usize], letters: &[Component]) -> bool {
    let a = marks[index].part;
    let size = a.height() as f64;
    let peers = dots
        .iter()
        .copied()
        .filter(|&i| matches(a, marks[i].part))
        .collect::<Vec<_>>();
    for triple in peers.windows(3) {
        if !triple.contains(&index)
            || !triple
                .iter()
                .any(|&i| marks[i].removed && marks[i].selected != 0)
        {
            continue;
        }
        let y = |i: usize| marks[triple[i]].part.mid_y();
        let pitch = y(1) - y(0);
        if pitch < 1.35 * size || pitch > 3.6 * size || (y(2) - y(1) - pitch).abs() > 1.25 {
            continue;
        }
        let (mut above, mut below) = (false, false);
        for &p in letters {
            if (p.mid_x() - a.mid_x()).abs() > size.max(0.42 * p.width() as f64) {
                continue;
            }
            let gaps = 0.0..=1.9 * pitch;
            above |= gaps.contains(&(y(0) - p.bottom as f64));
            below |= gaps.contains(&(p.top as f64 - y(2)));
        }
        if above && below {
            return true;
        }
    }
    false
}

fn missing(f: &Matte<'_>, out: &[Pixel]) -> Option<Vec<Mark>> {
    let mut work = f.dark.clone();
    let mut marks = Vec::new();
    let width = f.image.width;
    scan(&mut work, width, Neighbors::Eight, 4, |p, runs| {
        if p.width() <= 52 && p.height() <= 55 && p.interior(width, f.image.height) {
            if marks.len() >= 4096 {
                return None;
            }
            marks.push(Mark::read(p, runs, f, out));
        }
        Some(())
    })?;
    marks.sort_by_key(|m| Reverse(m.part.area));
    let letters = marks
        .iter()
        .filter(|m| m.body())
        .map(|m| m.part)
        .collect::<Vec<_>>();
    if letters.len() < 3 {
        return Some(Vec::new());
    }
    let mut dots = (0..marks.len())
        .filter(|&i| marks[i].dot())
        .collect::<Vec<_>>();
    dots.sort_by_key(|&i| marks[i].part.top + marks[i].part.bottom);
    let paired = endings(&marks, &dots, &letters);
    let accepted = marks
        .iter()
        .enumerate()
        .map(|(i, m)| {
            !m.removed
                && (paired[i]
                    || m.between(&letters)
                    || (m.dot() && pause(i, &marks, &dots, &letters)))
        })
        .collect::<Vec<_>>();
    Some(
        marks
            .into_iter()
            .zip(accepted)
            .filter_map(|(m, yes)| yes.then_some(m))
            .collect(),
    )
}

pub fn complete(width: usize, src: &[u8], mask: &[u8], paper: &mut [u8]) -> Option<usize> {
    let f = Matte::new(width, src, mask)?;
    if src.len() != paper.len() {
        return None;
    }
    let (out, _) = paper.as_chunks_mut::<4>();
    let marks = missing(&f, out)?;
    if marks.is_empty() {
        return Some(0);
    }
    let mut confirmed = f.mask.to_vec();
    for (i, bit) in confirmed.iter_mut().enumerate() {
        if f.dark[i] != 0 && out[i][1] >= 245 {
            *bit = 1
        }
    }
    for mark in &marks {
        for run in &mark.runs {
            confirmed[run.range()].fill(1)
        }
    }
    let mut unclean = f.dark.iter().map(|&v| 1 - v).collect::<Vec<_>>();
    let mut depth = vec![0.; mask.len()];
    if !boundary_distances(&unclean, width, &mut depth) {
        return None;
    }
    for (v, d) in unclean.iter_mut().zip(depth) {
        *v = u8::from(*v == 0 || d <= 2.5);
    }
    let mut updates = Vec::new();
    for mark in marks {
        if let Some(sample) = f.measure(mark.part, &mark.runs, &confirmed, &unclean)?
            && sample.color.iter().all(|&v| v >= 249)
        {
            updates.push(sample);
        }
    }
    let n = updates.len();
    for sample in updates {
        for i in sample.pixels {
            out[i][..3].copy_from_slice(&sample.color);
        }
    }
    Some(n)
}

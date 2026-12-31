//! Suppress an invented balloon outline only if it replaced existing paper.
//! Both source and candidate are borrowed strided views. A separate patch
//! is returned on success so later passes still see the unedited candidate.
use crate::{
    Component, Neighbors,
    components::{Run, plane, scan},
    pattern::Frame,
    rgba::{Channels, Pixel, Rgb},
    stroke::ink_pixels,
    white_halo::range,
};
use std::cmp::Reverse;

struct Window<'a> {
    source: Frame<'a>,
    candidate: Frame<'a>,
    owned: &'a [u8],
}

struct Island {
    part: Component,
    runs: Vec<Run>,
    color: Rgb,
}
#[derive(Default)]
struct Rim {
    visited: Vec<usize>,
    dark: usize,
    novel: usize,
    quadrants: [usize; 4],
}
impl Rim {
    fn strong(&self) -> bool {
        self.dark as f64 >= 0.4 * self.visited.len() as f64
            && self.novel as f64 >= (0.28 * self.dark as f64).max(24.)
            && self.quadrants.iter().filter(|&&n| n >= 4).count() >= 3
    }
}

impl Window<'_> {
    fn was_paper(&self, i: usize) -> bool {
        let w = self.source.w;
        [i, i - 1, i + 1, i - w, i + w]
            .into_iter()
            .all(|p| range(self.source.at(p)).0 >= 216)
    }
    fn observe(&self, seen: &mut [u8], rim: &mut Rim, part: Component, i: usize) {
        if seen[i] != 0 {
            return;
        }
        seen[i] = 1;
        rim.visited.push(i);
        if range(self.candidate.at(i)).1 >= 150 {
            return;
        }
        rim.dark += 1;
        if self.owned[i] == 0 || !self.was_paper(i) {
            return;
        }
        rim.novel += 1;
        let w = self.source.w;
        let east = usize::from(2 * (i % w) >= part.left + part.right);
        let south = usize::from(2 * (i / w) >= part.top + part.bottom);
        rim.quadrants[east + 2 * south] += 1;
    }
    fn outline(&self, p: Component, runs: &[Run], seen: &mut [u8]) -> bool {
        let w = self.source.w;
        let mut rim = Rim::default();
        for i in ink_pixels(runs) {
            for near in [i - w, i - 1, i + 1, i + w] {
                if range(self.candidate.at(near)).0 >= 218 {
                    continue;
                }
                self.observe(seen, &mut rim, p, near);
                self.observe(seen, &mut rim, p, 2 * near - i);
            }
        }
        // The same rim can bound two distinct white components.
        let ok = rim.strong();
        for i in rim.visited {
            seen[i] = 0
        }
        ok
    }
    fn measure(&self, p: Component, runs: &[Run], seen: &mut [u8]) -> Option<Island> {
        if p.width().min(p.height()) < 12
            || p.area * 2 < p.width() * p.height()
            || p.margin(self.source.w, self.source.h) < 3
        {
            return None;
        }
        let mut colors = Channels::default();
        let (mut owned, mut paper, mut ink) = (0, 0, 0);
        for i in ink_pixels(runs) {
            let pixel = self.source.at(i);
            let (lo, hi) = range(pixel);
            if lo >= 224 {
                colors.add(pixel);
                paper += 1;
            }
            owned += usize::from(self.owned[i] != 0);
            ink += usize::from(hi < 150);
        }
        let area = p.area as f64;
        if (owned as f64) < 0.75 * area
            || (paper as f64) < 0.55 * area
            || (ink as f64) < 0.018 * area
            || !self.outline(p, runs, seen)
        {
            return None;
        }
        Some(Island {
            part: p,
            runs: runs.to_vec(),
            color: colors.order(paper / 2),
        })
    }
    fn islands(&self, work: &mut [u8], seen: &mut [u8]) -> Option<Vec<Island>> {
        for (p, bit) in self.candidate.lines().flatten().zip(work.iter_mut()) {
            *bit = u8::from(range(p).0 >= 218);
        }
        let mut found = Vec::new();
        scan(work, self.source.w, Neighbors::Eight, 180, |p, runs| {
            if let Some(island) = self.measure(p, runs, seen) {
                found.push(island)
            }
            Some(())
        })?;
        found.sort_by_key(|i| Reverse(i.part.area));
        Some(found)
    }
    fn linework(&self, work: &mut [u8], keep: &mut [u8]) -> Option<()> {
        for (p, bit) in self.source.lines().flatten().zip(work.iter_mut()) {
            *bit = u8::from(range(p).0 < 190);
        }
        scan(work, self.source.w, Neighbors::Eight, 12, |_, runs| {
            if ink_pixels(runs)
                .filter(|&i| self.owned[i] == 0)
                .nth(9)
                .is_some()
            {
                for run in runs {
                    keep[run.range()].fill(1);
                }
            }
            Some(())
        })
    }

    fn repair(&self, island: Island, keep: &[u8], out: &mut [Pixel]) -> Option<()> {
        let p = island.part;
        let radius = ((p.width().min(p.height()) as f64 * 0.18).round() as usize).clamp(4, 16);
        let w = self.source.w;
        let area = p.padded(w, self.source.h, radius);
        let mut reached = plane(area.pixels()?)?;
        // Four-connected expansion of a run is a diamond with straight sides.
        // Paint each row once per run instead of enqueuing the entire interior.
        for run in &island.runs {
            let r = run.range();
            let y = r.start / w - area.y;
            let x = r.start % w - area.x;
            for v in y.saturating_sub(radius)..area.h.min(y + radius + 1) {
                let side = radius - v.abs_diff(y);
                let start = v * area.w;
                reached[start + x.saturating_sub(side)..start + area.w.min(x + r.len() + side)]
                    .fill(1);
            }
        }
        for (local, &on) in reached.iter().enumerate() {
            if on == 0 {
                continue;
            }
            let i = area.index(local, w);
            if self.owned[i] == 0 {
                continue;
            }
            let color = if keep[i] != 0 {
                &self.source.at(i)[..3]
            } else {
                &island.color
            };
            out[i][..3].copy_from_slice(color);
        }
        Some(())
    }
}

pub fn suppress(
    pitch: usize,
    source: &[u8],
    candidate: &[u8],
    owned: &[u8],
    params: &[u32],
    output: &mut [u8],
) -> Option<usize> {
    let &[w, other] = params else { return None };
    let w = w as usize;
    let n = owned.len();
    if n > 4 << 20 || output.len() != 4 * n || w > 65535 {
        return None;
    }
    let source = Frame::view(source, pitch, w, n)?;
    let candidate = Frame::view(candidate, other as usize, w, n)?;
    if w.min(source.h) < 18 || source.h > 65535 {
        return None;
    }
    let window = Window {
        source,
        candidate,
        owned,
    };
    let mut work = plane(n)?;
    let mut keep = plane(n)?;
    let found = window.islands(&mut work, &mut keep)?;
    if found.is_empty() {
        return Some(0);
    }
    window.linework(&mut work, &mut keep)?;
    let out = output.as_chunks_mut::<4>().0;
    for (row, dest) in candidate.lines().zip(out.chunks_exact_mut(w)) {
        dest.copy_from_slice(row);
    }
    for island in found {
        window.repair(island, &keep, out)?
    }
    Some(1)
}

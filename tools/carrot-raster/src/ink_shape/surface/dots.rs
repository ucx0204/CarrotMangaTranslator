//! A dot can copy the panel texture only when its exact sampled centre
//! disappears in the erasure. Keep centres in the title-island order.
use crate::{
    Component, Neighbors,
    components::{Run, plane, scan},
    counter_walk::walk,
    rgba::Pixel,
    stroke::ink_pixels,
};

pub(super) struct Paper {
    enabled: bool,
    mask: Vec<u8>,
    area: usize,
}

impl Paper {
    pub(super) fn new(enabled: bool) -> Self {
        Self {
            enabled,
            mask: Vec::new(),
            area: 0,
        }
    }

    pub(super) fn add(&mut self, size: usize, area: usize, runs: &[Run]) {
        if !self.enabled {
            return;
        }
        if self.mask.is_empty() {
            self.mask.resize(size, 1);
        }
        for run in runs {
            self.mask[run.range()].fill(0);
        }
        self.area += area;
    }

    pub(super) fn collect(
        mut self,
        w: usize,
        clean: Option<&[Pixel]>,
        output: &mut [f64],
    ) -> Option<usize> {
        let Some(paper) = clean else { return Some(0) };
        if (self.area as f64) < paper.len() as f64 * 0.047 {
            return Some(0);
        }
        let h = paper.len() / w;
        let limit = w.min(h) as f64 * 0.105;
        let mut dots = Vec::new();
        scan(&mut self.mask, w, Neighbors::Four, 12, |part, runs| {
            let (x, y) = (part.width(), part.height());
            if dots.len() > 720
                || !part.interior(w, h)
                || x.max(y) as f64 >= limit
                || (x.min(y) as f64) < x.max(y) as f64 * 0.7
                || part.area as f64 <= (x * y) as f64 * 0.55
            {
                return Some(());
            }
            let (mut sx, mut sy, mut bright) = (0u64, 0u64, 0);
            for i in ink_pixels(runs) {
                sx += (i % w) as u64;
                sy += (i / w) as u64;
                bright += usize::from(paper[i][1] > 150);
            }
            let erased = match bright {
                0 => false,
                count if count == part.area => true,
                _ => paper[midpoint(part, runs, w)?][1] > 150,
            };
            let area = part.area as f64;
            dots.push((
                part.left,
                [sx as f64 / area, sy as f64 / area, area, f64::from(erased)],
            ));
            Some(())
        })?;
        if !(16..=720).contains(&dots.len()) {
            return Some(0);
        }
        let (rows, extra) = output.as_chunks_mut::<4>();
        if !extra.is_empty() || rows.len() < dots.len() {
            return None;
        }
        dots.sort_by_key(|&(x, _)| x);
        for (row, &(_, values)) in rows.iter_mut().zip(&dots) {
            *row = values;
        }
        Some(dots.len())
    }
}

// The original midpoint is a queue index, not the geometric centroid.
// Only mixed erasures need this local BFS, including the one-pixel rim.
fn midpoint(part: Component, runs: &[Run], width: usize) -> Option<usize> {
    let w = part.width() + 2;
    let offset = (part.top - 1) * width + part.left - 1;
    let mut work = plane(w * (part.height() + 2))?;
    work.fill(1);
    for run in runs {
        let span = run.range();
        let origin = span.start - offset;
        let start = origin / width * w + origin % width;
        work[start..start + span.len()].fill(0);
    }
    let mut queue = vec![0; work.len()];
    if walk(w, &mut work, &mut queue)? != part.area + 1 {
        return None;
    }
    let k = queue[1 + part.area / 2] as usize;
    Some(offset + k / w * width + k % w)
}

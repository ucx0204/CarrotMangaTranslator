use super::{Component, Input, Pixel, Rect, Region, Rgb, Run, plane};
use crate::{
    masks::boundary_distances,
    rgba::{Histogram, order_index},
};

struct Samples {
    channels: [Histogram; 3],
    min: Rgb,
    max: Rgb,
    count: usize,
    quadrants: [usize; 4],
}

impl Default for Samples {
    fn default() -> Self {
        Self {
            channels: [[0; 256]; 3],
            min: [255; 3],
            max: [0; 3],
            count: 0,
            quadrants: [0; 4],
        }
    }
}

impl Samples {
    #[inline]
    fn take(&mut self, p: Pixel) -> bool {
        for (c, v) in p.into_iter().take(3).enumerate() {
            self.min[c] = self.min[c].min(v);
            self.max[c] = self.max[c].max(v);
            if self.max[c] - self.min[c] > 48 {
                return false;
            }
            self.channels[c][usize::from(v)] += 1;
        }
        self.count += 1;
        true
    }
    fn color(&self) -> Option<Rgb> {
        if self.count < 64 {
            return None;
        }
        let mut color = [0; 3];
        for (c, level) in color.iter_mut().enumerate() {
            let bins = &self.channels[c];
            let mid = order_index(bins, self.count / 2);
            if mid - self.min[c] > 24 || self.max[c] - mid > 24 {
                return None;
            }
            let mut squares = 0u64;
            for value in self.min[c]..=self.max[c] {
                squares += u64::from(bins[value as usize]) * u64::from(value.abs_diff(mid)).pow(2);
            }
            if squares > 25 * self.count as u64 {
                return None;
            }
            *level = mid;
        }
        Some(color)
    }
    fn distributed(&self, minimum: usize) -> Option<Rgb> {
        if self.quadrants.iter().sum::<usize>() < minimum
            || self.quadrants.iter().filter(|&&n| n >= 16).count() < 3
        {
            return None;
        }
        self.color()
    }
}

impl Input<'_> {
    /// Radius-three disks swept by the runs of this component only.
    /// Other components (including tiny ones) are excluded at read time.
    pub(super) fn exterior(&self, b: Rect, runs: &[Run]) -> Option<Option<Rgb>> {
        let w = self.page.width;
        if b.x < 3 || b.y < 3 || b.x + b.w + 3 > w || b.y + b.h + 3 > self.page.height {
            return Some(None);
        }
        let stride = self.occupied.bounds.w;
        let pitch = b.w + 6;
        let mut ring = plane(pitch * (b.h + 6))?;
        for run in runs {
            let range = run.range();
            let x = self.occupied.bounds.x + range.start % stride - b.x + 3;
            let y = self.occupied.bounds.y + range.start / stride - b.y;
            for (dy, d) in [0, 2, 2, 3, 2, 2, 0].into_iter().enumerate() {
                let start = (y + dy) * pitch + x - d;
                ring[start..start + range.len() + 2 * d].fill(1);
            }
        }
        let mut samples = Samples::default();
        for (y, row) in (b.y - 3..).zip(ring.chunks_exact(pitch)) {
            for (x, &v) in (b.x - 3..).zip(row) {
                if v != 0
                    && !self.occupied.contains(x, y)
                    && !samples.take(self.page.pixels[y * w + x])
                {
                    return Some(None);
                }
            }
        }
        Some(samples.color())
    }

    /// Inspect both candidate rims in a single distance sweep. The narrow
    /// one is only admissible if the text owns almost the whole balloon.
    pub(super) fn interior(
        &self,
        part: Component,
        runs: &[Run],
        core: Region<'_>,
    ) -> Option<Option<Rgb>> {
        let b = self.page_rect(part);
        if b.w < 5 || b.h < 5 {
            return Some(None);
        }
        let mask = part.rect().raster(runs, self.occupied.bounds.w)?;
        let mut depth = Vec::new();
        depth.try_reserve_exact(mask.len()).ok()?;
        depth.resize(mask.len(), 0.);
        if !boundary_distances(&mask, b.w, &mut depth) {
            return None;
        }
        let mut inside = Samples::default();
        let mut rim = Samples::default();
        let (mut deep_ok, mut rim_ok) = (true, true);
        let (mut border, mut free) = (0usize, 0usize);
        for y in 0..b.h {
            for x in 0..b.w {
                let i = y * b.w + x;
                if mask[i] == 0 {
                    continue;
                }
                let owned = core.contains(b.x + x, b.y + y);
                if !owned {
                    free += 1;
                    if (part.area - free) * 10 < 9 * part.area {
                        rim_ok = false;
                    }
                }
                let d = depth[i];
                if d <= 1.0 {
                    continue;
                }
                let pixel = self.page.pixels[(b.y + y) * self.page.width + b.x + x];
                let quadrant = usize::from(2 * x >= b.w) + 2 * usize::from(2 * y >= b.h);
                let scan = d > 2. && !owned;
                if d > 2. && d <= 5. {
                    border += 1;
                    inside.quadrants[quadrant] += usize::from(!owned);
                }
                if deep_ok && scan {
                    deep_ok = inside.take(pixel);
                }
                if d <= 3. {
                    rim.quadrants[quadrant] += 1;
                }
                if rim_ok && (d <= 3. || scan) {
                    rim_ok = rim.take(pixel);
                }
                if !deep_ok && !rim_ok {
                    return Some(None);
                }
            }
        }
        if deep_ok && let Some(c) = inside.distributed(64.max(border.div_ceil(4))) {
            return Some(Some(c));
        }
        let color = rim_ok
            .then(|| rim.distributed(64))
            .flatten()
            .filter(|&c| self.dominant(part, runs, c));
        Some(color)
    }
}

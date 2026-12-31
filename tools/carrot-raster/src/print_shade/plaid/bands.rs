//! Register the two stripe families separately. Distance between main
//! stripes is not fixed, and the narrow, fainter bands are not harmonics.
//! Each diagonal gets a measured depth rather than a resampled tile.
use super::{DEPTH, Paper, UNKNOWN, quantile};
use std::ops::Range;

#[derive(Clone, Copy)]
pub(super) struct Diagonal {
    w: usize,
    h: usize,
    slot: usize,
    rising: bool,
}

impl Diagonal {
    pub(super) fn span(self) -> Range<usize> {
        self.slot.saturating_sub(self.h - 1)..self.w.min(self.slot + 1)
    }

    pub(super) fn index(self, x: usize) -> usize {
        let row = self.slot - x;
        let y = if self.rising { row } else { self.h - 1 - row };
        y * self.w + x
    }

    fn across(self, x: usize) -> usize {
        x + self.h - 1 - (self.slot - x)
    }
}

impl Paper {
    pub(super) fn lines(&self, rising: bool) -> impl Iterator<Item = Diagonal> {
        (0..self.w + self.h - 1).map(move |slot| Diagonal {
            w: self.w,
            h: self.h,
            slot,
            rising,
        })
    }
}

fn held_out(x: usize, y: usize) -> bool {
    // A coprime stride both along and across the two directions.
    (x + 5 * y) % 11 < 2
}

struct Axis {
    depth: Vec<f32>,
    seen: Vec<u16>,
}

impl Axis {
    fn read(paper: &Paper, rising: bool, hold: bool) -> Option<Self> {
        let mut depth = Vec::with_capacity(paper.w + paper.h - 1);
        let mut seen = Vec::with_capacity(depth.capacity());
        for line in paper.lines(rising) {
            let mut bins = [0; DEPTH + 1];
            let mut count = 0;
            for x in line.span() {
                let i = line.index(x);
                let d = paper.level[i];
                if d != UNKNOWN && !(hold && held_out(x, i / paper.w)) {
                    bins[usize::from(d)] += 1;
                    count += 1;
                }
            }
            // A transverse stripe can only lighten this one. Start from
            // the darker samples and factor out the crossings below.
            let v = if count < 3 {
                paper.base
            } else {
                (quantile(&bins, 0.88) as f32).min(paper.base)
            };
            depth.push(v);
            seen.push(count);
        }
        let axis = Self { depth, seen };
        axis.repeats(paper.base).then_some(axis)
    }

    fn repeats(&self, base: f32) -> bool {
        let mut next = None;
        let bright = |i: usize| self.seen[i] >= 3 && self.depth[i] <= 0.43 * base;
        let n = self.depth.len();
        let mut i = 0;
        while i < n {
            if !bright(i) {
                i += 1;
                continue;
            }
            let start = i;
            while i < n && bright(i) {
                i += 1;
            }
            let width = i - start;
            let core = self.depth[start..i]
                .iter()
                .filter(|&&d| d < 0.27 * base)
                .count();
            let gray = |span: Range<usize>| {
                span.filter(|&t| self.seen[t] >= 3 && self.depth[t] > 0.61 * base)
                    .count()
                    >= 3
            };
            if (4..=22).contains(&width)
                && core * 2 >= width
                && gray(start.saturating_sub(14)..start)
                && gray(i..(i + 14).min(n))
            {
                // At least two distinct ribbons, each with two paper
                // shoulders. Do not count a frayed edge as its own band.
                if next.is_some_and(|limit| start >= limit) {
                    return true;
                }
                next.get_or_insert(i + width);
            }
        }
        false
    }

    // One robust least squares step with the other stripe family fixed.
    // Downweight glare and avoid fitting a star highlight as a whole line.
    fn refined(&self, paper: &Paper, cross: &Axis, rising: bool, hold: bool) -> Vec<f32> {
        let mut fit = Vec::with_capacity(self.depth.len());
        for line in paper.lines(rising) {
            let old = self.depth[line.slot];
            let (mut sum, mut mass) = (old, 1.);
            for x in line.span() {
                let i = line.index(x);
                let d = paper.level[i];
                if d == UNKNOWN || (hold && held_out(x, i / paper.w)) {
                    continue;
                }
                let across = cross.depth[line.across(x)] / paper.base;
                let error = f32::from(d) - old * across;
                let weight = (if error < 0. { 1. } else { 2. })
                    / (1. + (error / (0.4 * paper.base)).powi(2));
                sum += f32::from(d) * across * weight;
                mass += across * across * weight;
            }
            fit.push((sum / mass).min(paper.base));
        }
        fit
    }

    fn smooth(&mut self) {
        let source = self.depth.clone();
        for (i, row) in source.windows(3).enumerate() {
            let (a, b) = (row[0], row[2]);
            let v = row[1].clamp(a.min(b) - 2., a.max(b) + 2.);
            self.depth[i + 1] = v + 0.16 * (a + b - 2. * v);
        }
    }
}

#[derive(Default)]
struct Agreement {
    n: f64,
    x: f64,
    y: f64,
    xx: f64,
    yy: f64,
    xy: f64,
    error: f64,
}
impl Agreement {
    fn add(&mut self, predicted: f32, actual: u8) {
        let (x, y) = (f64::from(predicted), f64::from(actual));
        self.n += 1.;
        self.x += x;
        self.y += y;
        self.xx += x * x;
        self.yy += y * y;
        self.xy += x * y;
        self.error += (x - y).abs();
    }

    fn correlation(&self) -> f64 {
        let norm = (self.n * self.xx - self.x * self.x) * (self.n * self.yy - self.y * self.y);
        (self.n * self.xy - self.x * self.y) / norm.max(1.).sqrt()
    }
}

pub(super) struct Plaid {
    up: Axis,
    down: Axis,
    h: usize,
    base: f32,
}

impl Plaid {
    fn estimate(paper: &Paper, hold: bool) -> Option<Self> {
        let mut up = Axis::read(paper, true, hold)?;
        let mut down = Axis::read(paper, false, hold)?;
        (up.depth, down.depth) = (
            up.refined(paper, &down, true, hold),
            down.refined(paper, &up, false, hold),
        );
        up.smooth();
        down.smooth();
        Some(Self {
            up,
            down,
            h: paper.h,
            base: paper.base,
        })
    }

    pub(super) fn depth(&self, x: usize, y: usize) -> f32 {
        self.up.depth[x + y] * self.down.depth[x + self.h - 1 - y] / self.base
    }

    pub(super) fn supported(&self, x: usize, y: usize) -> bool {
        self.up.seen[x + y].min(self.down.seen[x + self.h - 1 - y]) >= 6
    }

    // Test the fit on pixels excluded during registration. Neither
    // direction may explain the full sample by itself.
    fn verified(&self, paper: &Paper) -> bool {
        let mut up = Agreement::default();
        let mut down = Agreement::default();
        let mut both = Agreement::default();
        for (i, &d) in paper.level.iter().enumerate() {
            let (x, y) = (i % paper.w, i / paper.w);
            if d == UNKNOWN || !held_out(x, y) {
                continue;
            }
            up.add(self.up.depth[x + y], d);
            down.add(self.down.depth[x + paper.h - 1 - y], d);
            both.add(self.depth(x, y), d);
        }
        both.n >= 100.
            && up.correlation().min(down.correlation()) > 0.35
            && both.correlation() > 0.68
            && both.error < 0.195 * both.n * f64::from(self.base)
    }

    pub(super) fn fit(paper: &Paper) -> Option<Self> {
        if !Self::estimate(paper, true)?.verified(paper) {
            return None;
        }
        Self::estimate(paper, false)
    }
}

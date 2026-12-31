//! Some secondary stripes end within a cell. Only continue a short stripe
//! through an occlusion when it is visible on both sides of that gap.
use super::{Paper, Plaid, UNKNOWN, bands::Diagonal};
use std::ops::Range;

struct Stripe<'a> {
    line: Diagonal,
    paper: &'a Paper,
    plaid: &'a Plaid,
    edge: &'a [f32],
}

impl Stripe<'_> {
    fn lift(&self, x: usize) -> f32 {
        let i = self.line.index(x);
        let d = self.plaid.depth(x, i / self.paper.w);
        (d - f32::from(self.paper.level[i])) / self.paper.base
    }

    fn end(&self, xs: impl Iterator<Item = usize>) -> Option<(usize, f32)> {
        let (mut sum, mut mass, mut weight) = (0., 0., 1.);
        let (mut visible, mut trustworthy) = (0, 0);
        for x in xs.take(14) {
            let i = self.line.index(x);
            if self.paper.level[i] == UNKNOWN {
                break;
            }
            let lift = self.lift(x);
            if self.edge[i] >= -1.75 && lift > 0.35 {
                trustworthy += 1;
            }
            sum += weight * lift.max(-0.4);
            mass += weight;
            weight *= 0.55;
            visible += 1;
        }
        (visible >= 2 && trustworthy > 0 && sum > 0.2 * mass).then(|| (trustworthy, sum / mass))
    }

    fn bridge(&self, gap: Range<usize>, out: &mut [f32]) {
        let span = self.line.span();
        let Some((left, a)) = self.end((span.start..gap.start).rev()) else {
            return;
        };
        let Some((right, b)) = self.end(gap.end..span.end) else {
            return;
        };
        if left + right < 5 {
            return;
        }
        let x0 = gap.start.saturating_sub(5).max(span.start);
        let x1 = (gap.end + 5).min(span.end);
        for x in x0..x1 {
            let i = self.line.index(x);
            if self.paper.level[i] != UNKNOWN && self.lift(x) < 0.25 {
                continue;
            }
            let t = (x.saturating_sub(gap.start) as f32 / gap.len() as f32).min(1.);
            let lift = a + (b - a) * t;
            out[i] = out[i].max(((lift - 0.2) / 0.58).clamp(0., 0.94));
        }
    }

    fn fill(&self, out: &mut [f32]) {
        let span = self.line.span();
        let mut x = span.start;
        while x < span.end {
            if self.paper.level[self.line.index(x)] != UNKNOWN {
                x += 1;
                continue;
            }
            let start = x;
            while x < span.end && self.paper.level[self.line.index(x)] == UNKNOWN {
                x += 1;
            }
            if start > span.start && x < span.end && x - start <= 64 {
                self.bridge(start..x, out);
            }
        }
    }
}

pub(super) fn read(paper: &Paper, plaid: &Plaid, edge: &[f32]) -> Vec<f32> {
    let mut strength = vec![0.; edge.len()];
    for rising in [true, false] {
        for line in paper.lines(rising) {
            Stripe {
                line,
                paper,
                plaid,
                edge,
            }
            .fill(&mut strength);
        }
    }
    // An isolated diagonal with no supporting neighbours is often a
    // stray JPEG highlight. Retain only coherent short bands.
    let w = paper.w;
    let mut result = strength.clone();
    for y in 1..paper.h - 1 {
        for i in y * w + 1..(y + 1) * w - 1 {
            let near =
                (strength[i - 1] + strength[i + 1] + strength[i - w] + strength[i + w]) * 0.25;
            result[i] = ((strength[i] + near) * 0.5).min(1.8 * near);
        }
    }
    result
}

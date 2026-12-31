//! Only join two horizontal rules when the gap contains high-contrast type
//! and independently detected title rows frame both sides.
use crate::{components::plane, flow::Size};
use std::collections::VecDeque;
use std::ops::Range;

struct Rule {
    y: usize,
    edge: Vec<u8>,
}

impl Rule {
    fn near(&self, x: usize) -> bool {
        self.edge[x.saturating_sub(2)..(x + 3).min(self.edge.len())].contains(&1)
    }
    fn matches(&self, other: &Self, x: usize) -> bool {
        self.edge[x] != 0 && other.near(x) || other.edge[x] != 0 && self.near(x)
    }
    fn covered(&self, span: Range<usize>) -> bool {
        let need = 0.57 * span.len() as f64;
        self.edge[span].iter().filter(|&&v| v != 0).count() as f64 >= need
    }
}

struct Field<'a> {
    size: Size,
    tone: &'a [u8],
    ink: &'a [u8],
}

impl Field<'_> {
    fn contrast(&self, y: usize, x: Range<usize>) -> f64 {
        let n = x.len() - 1;
        let start = y * self.size.w;
        let row = &self.tone[start + x.start..start + x.end];
        let total: u32 = row
            .windows(2)
            .map(|pair| u32::from(pair[0].abs_diff(pair[1])))
            .sum();
        f64::from(total) / n as f64
    }
    fn title(&self, mut rows: Range<usize>, x: Range<usize>) -> bool {
        rows.any(|y| {
            let at = y * self.size.w;
            let sum: u32 = self.ink[at + x.start..at + x.end]
                .iter()
                .map(|&v| u32::from(v))
                .sum();
            f64::from(sum) > 0.33 * x.len() as f64
        })
    }
    fn lettering(&self, a: &Rule, b: &Rule, x: Range<usize>) -> bool {
        if !a.covered(x.clone()) || !b.covered(x.clone()) {
            return false;
        }
        let base = self
            .contrast(a.y, x.clone())
            .max(self.contrast(b.y, x.clone()));
        let threshold = 13f64.max(1.72 * base);
        (a.y + 1..b.y).any(|y| self.contrast(y, x.clone()) >= threshold)
            && self.title(a.y.saturating_sub(23)..a.y - 2, x.clone())
            && self.title(b.y + 3..self.size.h.min(b.y + 25), x)
    }
    fn pair(&self, a: &Rule, b: &Rule, data: &mut [u8]) -> bool {
        let w = self.size.w;
        let mut left = w;
        let mut last = 0;
        let mut found = false;
        for x in 0..=w {
            if x < w && a.matches(b, x) {
                left = left.min(x);
                last = x;
            }
            if left == w || x < w && x - last <= 8 {
                continue;
            }
            let end = last + 1;
            if (end - left) as f64 >= 43f64.max(0.49 * w as f64) && self.lettering(a, b, left..end)
            {
                for y in a.y - 2..=b.y + 2 {
                    data[y * w + left.saturating_sub(3)..y * w + w.min(end + 3)].fill(1);
                }
                found = true;
            }
            left = w;
        }
        found
    }

    fn edge(&self, row: usize, sign: i32, edge: &mut [u8]) -> bool {
        let w = self.size.w;
        let level = |i: usize| sign * i32::from(self.tone[i]);
        let (mut points, mut marked) = (0usize, 0usize);
        for (x, bit) in edge.iter_mut().enumerate() {
            let i = row * w + x;
            let top = level(i - w).min(level(i - 2 * w));
            let bottom = level(i + w).min(level(i + 2 * w));
            *bit = u8::from(level(i) - top.max(bottom) > 15);
            points += usize::from(*bit);
            marked += usize::from(self.ink[i] != 0);
        }
        points as f64 > 0.35 * w as f64 && (marked as f64) < 0.48 * w as f64
    }

    fn rows(&self, sign: i32, data: &mut [u8]) -> Option<bool> {
        // Retain the last 17 rows only. A more distant line cannot pair.
        let mut rules: VecDeque<Rule> = VecDeque::new();
        let mut edge = plane(self.size.w)?;
        let mut found = false;
        let max_gap = 17.min((0.23 * self.size.h as f64) as usize);
        for y in 3..self.size.h - 3 {
            if !self.edge(y, sign, &mut edge) {
                continue;
            }
            while rules.front().is_some_and(|a| y - a.y > max_gap) {
                rules.pop_front();
            }
            let lower = Rule { y, edge };
            for upper in &rules {
                if y - upper.y >= 4 {
                    found |= self.pair(upper, &lower, data);
                }
            }
            rules.push_back(lower);
            edge = plane(self.size.w)?;
        }
        Some(found)
    }
}

pub fn measure(width: usize, tone: &[u8], ink: &[u8], out: &mut [u8]) -> Option<usize> {
    let size = Size::from_plane(ink.len(), width)?;
    if size.w < 46
        || size.h < 30
        || size.len() > 120000
        || tone.len() != size.len()
        || out.len() != size.len()
    {
        return None;
    }
    let field = Field { size, tone, ink };
    out.fill(0);
    let bright = field.rows(1, out)?;
    let dark = field.rows(-1, out)?;
    Some(usize::from(bright || dark))
}

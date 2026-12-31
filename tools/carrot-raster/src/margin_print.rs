//! Recover registered opening quotes and terminal kana at a dialogue edge.
use crate::{
    Component, Neighbors, Rect,
    components::{Run, plane, scan},
    dilate_disk,
    pattern::Frame,
    stroke::{ink_pixels, threshold},
};

const SIDE: usize = 24;
const CELLS: usize = SIDE * SIDE;

fn normalize(w: usize, input: &[u8], grid: &mut [f32]) {
    let h = input.len() / w;
    let sx = SIDE as f64 / w as f64;
    let sy = SIDE as f64 / h as f64;
    grid.fill(0.);
    for (i, &v) in input.iter().enumerate() {
        if v == 0 {
            continue;
        }
        let left = ((i % w) * SIDE) as f64 / w as f64;
        let top = ((i / w) * SIDE) as f64 / h as f64;
        let right = left + sx;
        let bottom = top + sy;
        for y in top as usize..(bottom.ceil() as usize).min(SIDE) {
            let amount = ((y + 1) as f64).min(bottom) - (y as f64).max(top);
            for x in left as usize..(right.ceil() as usize).min(SIDE) {
                let dx = ((x + 1) as f64).min(right) - (x as f64).max(left);
                let slot = &mut grid[y * SIDE + x];
                *slot = (f64::from(*slot) + amount * dx) as f32;
            }
        }
    }
}

pub fn normalized(w: usize, ink: &[u8], grid: &mut [f32]) -> Option<usize> {
    if w == 0 || ink.is_empty() || !ink.len().is_multiple_of(w) || grid.len() != CELLS {
        return None;
    }
    normalize(w, ink, grid);
    Some(1)
}

fn agreement(a: &[f32; CELLS], b: &[f32; CELLS]) -> f64 {
    let (mut intersection, mut union) = (0., 0.);
    for (&x, &y) in a.iter().zip(b) {
        intersection += f64::from(x.min(y));
        union += f64::from(x.max(y));
    }
    intersection / union
}

struct Part {
    c: Component,
    detected: usize,
    covered: usize,
    data: Vec<u8>,
}

impl Part {
    fn paired(&self, b: &Self, em: f64) -> Option<bool> {
        let (r, s) = (self.c, b.c);
        if (b.detected as f64) < 0.55 * s.area as f64
            || s.top as f64 - (r.top as f64) < 1.4 * em
            || r.left.abs_diff(s.left) as f64 > 0.42 * em
            || r.width().abs_diff(s.width()) as f64 > 0.24 * em
            || r.height().abs_diff(s.height()) as f64 > 0.24 * em
            || (r.area.min(s.area) as f64) < 0.62 * r.area.max(s.area) as f64
        {
            return Some(false);
        }
        let radius = (0.05 * em).round().max(1.) as usize;
        let mut left = plane(self.data.len())?;
        let mut right = plane(b.data.len())?;
        if !dilate_disk(&self.data, r.width(), radius, &mut left)
            || !dilate_disk(&b.data, s.width(), radius, &mut right)
        {
            return None;
        }
        let (mut x, mut y) = ([0.; CELLS], [0.; CELLS]);
        normalize(r.width(), &left, &mut x);
        right.reverse();
        normalize(s.width(), &right, &mut y);
        let rotated = agreement(&x, &y);
        if rotated <= 0.6 {
            return Some(false);
        }
        right.reverse();
        normalize(s.width(), &right, &mut y);
        Some(rotated > agreement(&x, &y) + 0.1)
    }

    fn followed_by(&self, next: &Self, em: f64) -> bool {
        if (self.detected as f64) < 0.33 * self.c.area as f64
            || self.covered != self.c.area
            || (self.c.area as f64) < 1.5 * next.c.area as f64
        {
            return false;
        }
        let x = next.c.left as f64 - self.c.right as f64;
        let y = next.c.top as f64 - self.c.bottom as f64;
        y >= -0.2 * em && y <= 0.48 * em && x >= -1.1 * em && x <= 0.48 * em
    }

    fn span(&self, start: usize, end: usize) -> (f64, f64) {
        let w = self.c.width();
        let mut left = w;
        let mut right = 0;
        for (i, &bit) in self.data[start * w..end * w].iter().enumerate() {
            if bit == 0 {
                continue;
            }
            left = left.min(i % w);
            right = right.max(i % w + 1);
        }
        (left as f64 / w as f64, right as f64 / w as f64)
    }

    fn is_hook(&self) -> bool {
        let (w, h) = (self.c.width(), self.c.height());
        if w < 7 || h < 6 || (w as f64) < 0.67 * h as f64 || w as f64 > 1.85 * h as f64 {
            return false;
        }
        let (a, b) = self.span(0, h.div_ceil(3));
        let (c, d) = self.span((2 * h).div_ceil(3), h);
        a < 0.26 && b > 0.82 && c > 0.19 && d - c < 0.62 && d > 0.43
    }
}

struct Field {
    w: usize,
    h: usize,
    parts: Vec<Part>,
    gray: Vec<u8>,
    em: f64,
}

impl Field {
    fn add(&mut self, p: Component, runs: &[Run], mask: &[u8], core: &[u8]) -> Option<()> {
        let (w, h) = (p.width(), p.height());
        let area = p.area as f64;
        if area < 0.012 * self.em * self.em
            || area < 0.1 * w as f64 * h as f64
            || w.max(h) as f64 > 1.2 * self.em
            || p.margin(self.w, self.h) < 4
        {
            return Some(());
        }
        let (mut detected, mut covered, mut tone) = (0usize, 0usize, 0usize);
        for i in ink_pixels(runs) {
            detected += mask[i] as usize;
            covered += core[i] as usize;
            tone += self.gray[i] as usize;
        }
        if tone < 60 * p.area {
            self.parts.push(Part {
                c: p,
                detected,
                covered,
                data: p.rect().raster(runs, self.w)?,
            });
        }
        Some(())
    }

    fn quote(&self, word: Rect) -> Option<Option<&Part>> {
        let mut found = None;
        for part in &self.parts {
            let c = part.c;
            if part.detected != 0
                || c.area as f64 <= 0.07 * self.em * self.em
                || c.top as f64 >= word.y as f64 + 0.2 * self.em
                || (c.bottom as f64) < word.y as f64 - 0.32 * self.em
                || c.right.abs_diff(word.x + word.w) as f64 >= 0.65 * self.em
            {
                continue;
            }
            for other in &self.parts {
                if !part.paired(other, self.em)? {
                    continue;
                }
                if found.is_some() {
                    return Some(None);
                }
                found = Some(part);
                break;
            }
        }
        Some(found)
    }

    fn first_stroke(&self, quote: &Part) -> Option<&Part> {
        let q = quote.c;
        self.parts.iter().find(|p| {
            let r = p.c;
            (r.area as f64) < 0.07 * self.em * self.em
                && p.covered < r.area
                && r.left >= q.left
                && r.right <= q.right
                && r.top >= q.bottom
                && (r.bottom as f64) < q.bottom as f64 + 0.43 * self.em
                && self.parts.iter().any(|a| {
                    a.detected as f64 > 0.4 * a.c.area as f64
                        && a.c.area > 3 * r.area
                        && a.c.top > r.top
                        && ((a.c.top - r.top) as f64) < 0.3 * self.em
                        && r.left <= a.c.right
                })
        })
    }

    fn terminal(&self, word: Rect) -> Option<&Part> {
        let mut found = None;
        for part in &self.parts {
            let c = part.c;
            if part.covered >= c.area
                || part.detected != 0
                || c.width().max(c.height()) as f64 >= 0.65 * self.em
                || c.bottom.abs_diff(word.y + word.h) as f64 >= 0.6 * self.em
                || (c.left as f64) < word.x as f64 - 0.2 * self.em
                || c.right > word.x + word.w
                || !part.is_hook()
                || !self.parts.iter().any(|a| a.followed_by(part, self.em))
            {
                continue;
            }
            if found.is_some() {
                return None;
            }
            found = Some(part);
        }
        found
    }

    fn rule_end(&self, y: usize, x: usize, dir: isize) -> Option<usize> {
        let needed = (0.65 * self.em).ceil() as usize;
        let mut run = 0;
        for d in 1..(2. * self.em).ceil() as usize {
            let col = x.wrapping_add_signed(dir * d as isize);
            if col >= self.w {
                break;
            }
            if self.gray[y * self.w + col] < 138 {
                run += 1;
            } else {
                run = 0;
            }
            if run >= needed {
                return Some(col.wrapping_add_signed(-dir * (run as isize - 1)));
            }
        }
        None
    }

    fn allow_rule(&self, tail: &Part, dst: &mut [u8]) {
        let Some(prev) = self.parts.iter().find(|a| a.followed_by(tail, self.em)) else {
            return;
        };
        let c = prev.c;
        let x = c.left + c.width() / 2;
        let start = c.bottom.saturating_sub((0.23 * self.em).ceil() as usize);
        let mut strokes = Vec::new();
        for y in start..=c.bottom + 2 {
            if let (Some(l), Some(r)) = (self.rule_end(y, x, -1), self.rule_end(y, x, 1))
                && l < c.left
                && r >= c.right
            {
                strokes.push(y * self.w + l..=y * self.w + r);
            }
        }
        if strokes.len() as f64 <= 0.2 * self.em {
            for line in strokes {
                dst[line].fill(1);
            }
        }
    }

    fn over_paper(&self, p: &Part) -> Option<bool> {
        let rect = p.c.padded(self.w, self.h, 3);
        let mut local = plane(rect.pixels()?)?;
        let source = p.c.rect();
        let start = source.x - rect.x;
        for (i, row) in p.data.chunks_exact(source.w).enumerate() {
            let pos = (i + source.y - rect.y) * rect.w + start;
            local[pos..pos + source.w].copy_from_slice(row);
        }
        let mut expanded = plane(local.len())?;
        if !dilate_disk(&local, rect.w, 3, &mut expanded) {
            return None;
        }
        let (mut light, mut n) = (0usize, 0usize);
        for (i, v) in expanded.into_iter().enumerate() {
            if v == 0 || local[i] != 0 {
                continue;
            }
            light += self.gray[rect.index(i, self.w)] as usize;
            n += 1;
        }
        Some(light > 190 * n)
    }

    fn knockout(&self, word: Rect, flags: u8, out: &mut [u8]) -> Option<usize> {
        let quote = if flags & 1 != 0 {
            self.quote(word)?
        } else {
            None
        };
        let hook = if flags & 2 != 0 {
            self.terminal(word)
        } else {
            None
        };
        if quote.is_none() && hook.is_none() {
            return Some(0);
        }
        let clipped = self.parts.iter().filter(|p| {
            let size = p.c.area as f64;
            p.detected as f64 >= size * 0.45
                && p.covered as f64 >= size * 0.68
                && p.covered < p.c.area
                && size > 0.075 * self.em * self.em
        });
        let mut mask = plane(out.len())?;
        for p in clipped
            .chain(quote)
            .chain(quote.and_then(|q| self.first_stroke(q)))
            .chain(hook)
        {
            if !self.over_paper(p)? {
                continue;
            }
            p.c.rect().merge(&p.data, &mut mask, self.w);
            if hook.is_some_and(|a| std::ptr::eq(a, p)) {
                self.allow_rule(p, &mut mask);
            }
        }
        if !mask.contains(&1) {
            return Some(0);
        }
        dilate_disk(&mask, self.w, 2, out).then_some(1)
    }
}

pub fn recover(
    stride: usize,
    bitmap: &[u8],
    mask: &[u8],
    core: &[u8],
    config: &[f64],
    out: &mut [u8],
) -> Option<usize> {
    let &[width, x, y, rw, rh, em, flags] = config else {
        return None;
    };
    if !(14.0..=82.0).contains(&em)
        || !(1.0..=3.0).contains(&flags)
        || config[..5]
            .iter()
            .any(|&a| !(0.0..=65535.).contains(&a) || a.fract() != 0.)
        || mask.len() != core.len()
        || out.len() != mask.len()
        || mask.len() > 4_000_000
    {
        return None;
    }
    let w = width as usize;
    let page = Frame::view(bitmap, stride, w, mask.len())?;
    let word = Rect {
        x: x as usize,
        y: y as usize,
        w: rw as usize,
        h: rh as usize,
    };
    if !word.inside(w, page.h) {
        return None;
    }
    let mut gray = Vec::with_capacity(mask.len());
    for &[b, g, r, a] in page.lines().flatten() {
        if b != g || b != r || a != 255 {
            return Some(0);
        }
        gray.push(b);
    }
    let mut ink = threshold(&gray, 143)?;
    let mut field = Field {
        w,
        h: page.h,
        parts: Vec::new(),
        gray,
        em,
    };
    scan(&mut ink, w, Neighbors::Eight, 6, |p, runs| {
        field.add(p, runs, mask, core)
    })?;
    field.parts.sort_by_key(|p| std::cmp::Reverse(p.c.area));
    field.knockout(word, flags as u8, out)
}

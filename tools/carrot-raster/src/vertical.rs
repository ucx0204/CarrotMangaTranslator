//! Inspect black caption strips and the white rim of captions over a drawing.
use crate::{
    components::{Neighbors, plane, scan},
    flow::Size,
    masks::distances,
    pattern::{Frame, rounded_luma},
    windows::Rect,
};
use std::ops::Range;

pub(crate) fn spans(
    len: usize,
    mut on: impl FnMut(usize) -> bool,
) -> impl Iterator<Item = Range<usize>> {
    let mut cursor = 0;
    std::iter::from_fn(move || {
        while cursor < len && !on(cursor) {
            cursor += 1;
        }
        let start = cursor;
        while cursor < len && on(cursor) {
            cursor += 1;
        }
        (start < cursor).then_some(start..cursor)
    })
}

#[derive(Clone, Copy)]
struct Strip {
    rect: Rect,
    owned: bool,
}

struct Stock<'a> {
    frame: Frame<'a>,
    ink: &'a [u8],
}

impl Stock<'_> {
    #[inline]
    fn gray(&self, x: usize, y: usize) -> u8 {
        rounded_luma(self.frame.pixel(x, y))
    }
    fn sum(&self, x: usize, y: usize, n: usize) -> u16 {
        (x..x + n).map(|u| u16::from(self.gray(u, y))).sum()
    }
    fn bands(&self, focus: Rect) -> impl Iterator<Item = Range<usize>> {
        let middle = focus.y + focus.h / 5..focus.y + focus.h - focus.h / 5;
        let mut count = vec![0usize; self.frame.w];
        let threshold = 0.43 * middle.len() as f64;
        for row in self.frame.lines().skip(middle.start).take(middle.len()) {
            for (n, p) in count.iter_mut().zip(row) {
                *n += usize::from(rounded_luma(p) < 98);
            }
        }
        let dark = move |x: usize| count[x] as f64 > threshold;
        let width = self.frame.w;
        spans(width, move |x| {
            dark(x) || (x > 0 && x + 1 < width && dark(x - 1) && dark(x + 1))
        })
    }

    fn strip(&self, band: Range<usize>) -> Option<Option<Strip>> {
        let x = band.start;
        let w = band.len();
        if !(13..=67).contains(&w) || x < 3 || band.end + 3 >= self.frame.w {
            return Some(None);
        }
        let rails = spans(self.frame.h, |y| {
            self.sum(x + 1, y, 3).max(self.sum(band.end - 4, y, 3)) < 132
        });
        for rail in rails {
            let h = rail.len();
            if (h as f64) < 4.25 * w as f64 || rail.start < 2 || rail.end >= self.frame.h - 1 {
                continue;
            }
            let rect = Rect {
                x,
                y: rail.start,
                w,
                h,
            };
            if let Some(owned) = self.letters(rect)? {
                return Some(Some(Strip { rect, owned }));
            }
        }
        Some(None)
    }

    fn letters(&self, r: Rect) -> Option<Option<bool>> {
        let (w, h) = (r.w - 6, r.h - 4);
        let mut mask = plane(w * h)?;
        let (mut left, mut right, mut bright, mut owned) = (0, 0, 0, 0);
        for (v, row) in mask.chunks_exact_mut(w).enumerate() {
            let y = r.y + 2 + v;
            left += usize::from(self.sum(r.x - 3, y, 2) > 108);
            right += usize::from(self.sum(r.x + r.w + 1, y, 2) > 108);
            for (u, bit) in row.iter_mut().enumerate() {
                let x = r.x + 3 + u;
                if self.gray(x, y) > 70 {
                    *bit = 1;
                    bright += 1;
                    owned += usize::from(self.ink[y * self.frame.w + x] != 0);
                }
            }
        }
        let total = mask.len() as f64;
        if (left.min(right) as f64) < 0.74 * h as f64
            || bright < 100
            || (bright as f64) < 0.055 * total
            || bright as f64 > 0.42 * total
        {
            return Some(None);
        }
        let mut count = 0;
        scan(&mut mask, w, Neighbors::Eight, 7, |p, _| {
            if p.height() >= 2 && p.height() as f64 <= 1.4 * r.w as f64 {
                count += 1;
            }
            Some(())
        })?;
        Some((count >= 8).then_some(owned as f64 >= 0.82 * bright as f64))
    }

    fn restore(
        &self,
        r: Rect,
        data: &mut [u8],
        levels: &mut [u8],
        hist: &mut [usize; 256],
    ) -> Option<bool> {
        let inner = Rect {
            x: r.x + 2,
            y: r.y + 2,
            w: r.w - 4,
            h: r.h - 4,
        };
        let mut mask = plane(inner.pixels()?)?;
        for (i, dst) in mask.iter_mut().enumerate() {
            let p = self.frame.at(inner.index(i, self.frame.w));
            let [b, g, r, a] = *p;
            if a != 255 || b.max(g).max(r) - b.min(g).min(r) > 6 {
                return Some(false);
            }
            *dst = u8::from(rounded_luma(p) > 40);
        }
        let dist = distances(&mask, inner.w)?;
        let phase = |i: usize| 4 * (i / inner.w % 4) + i % inner.w % 4;
        let mut phases: [Vec<u8>; 16] = std::array::from_fn(|_| Vec::new());
        let mut bank = Vec::new();
        for (i, &d) in dist.iter().enumerate() {
            if d > 4.5 {
                let v = rounded_luma(self.frame.at(inner.index(i, self.frame.w)));
                bank.push(v);
                phases[phase(i)].push(v);
            }
        }
        bank.sort_unstable();
        if bank.len() < 100 || bank[(0.97 * bank.len() as f64) as usize] > 22 {
            return Some(false);
        }
        for row in &mut phases {
            row.sort_unstable();
        }
        for (i, &d) in dist.iter().enumerate() {
            if d > 4.5 {
                continue;
            }
            let (x, y) = (i % inner.w, i / inner.w);
            let row = &phases[phase(i)];
            let samples = if row.len() >= 32 { row } else { &bank };
            let rank = (((37 * x + 73 * y + x * y % 127) % 257) as f64 + 0.5) / 257.;
            let v = samples[(samples.len() as f64 * (0.06 + 0.87 * rank)) as usize];
            let j = inner.index(i, self.frame.w);
            data[j] = 1;
            levels[j] = v;
            hist[v as usize] += 1;
        }
        Some(true)
    }
}

fn compatible(strips: &[Strip]) -> bool {
    if !(2..=5).contains(&strips.len()) || !strips.iter().any(|s| s.owned) {
        return false;
    }
    let mut widths: Vec<_> = strips.iter().map(|s| s.rect.w).collect();
    widths.sort_unstable();
    let w = widths[widths.len() / 2];
    let starts = || strips.iter().map(|s| s.rect.y);
    (widths[widths.len() - 1] - widths[0]) as f64 <= 0.2 * w as f64
        && starts().max().unwrap() - starts().min().unwrap() <= 2
        && strips
            .windows(2)
            .all(|p| p[1].rect.x - p[0].rect.x <= 2 * w)
}

/// Return the median stock tone plus one. Zero rejects the entire set.
pub fn strips(
    width: usize,
    page: &[u8],
    ink: &[u8],
    plan: &[u32],
    data: &mut [u8],
    levels: &mut [u8],
) -> Option<usize> {
    let size = Size::from_plane(ink.len(), width)?;
    let (&stride, focus) = plan.split_first()?;
    let focus = Rect::read(focus)?;
    if !focus.inside(width, size.h) || data.len() != ink.len() || levels.len() != ink.len() {
        return None;
    }
    let frame = Frame::view(page, stride as usize, width, ink.len())?;
    let stock = Stock { frame, ink };
    let mut strips = Vec::new();
    for band in stock.bands(focus) {
        if let Some(strip) = stock.strip(band)? {
            strips.push(strip);
            if strips.len() > 5 {
                return Some(0);
            }
        }
    }
    if !compatible(&strips) {
        return Some(0);
    }
    data.fill(0);
    levels.fill(0);
    let mut hist = [0; 256];
    for s in strips {
        if s.owned && !stock.restore(s.rect, data, levels, &mut hist)? {
            return Some(0);
        }
    }
    let mut rank = hist.iter().sum::<usize>() / 2;
    for (tone, n) in hist.into_iter().enumerate() {
        if rank < n {
            return Some(tone + 1);
        }
        rank -= n;
    }
    Some(0)
}

#[derive(Default)]
struct Rings {
    band: [u32; 13],
    paper: [u32; 13],
    banks: [u32; 3],
    mid: [u32; 3],
    faces: [u32; 3],
}

impl Rings {
    fn sample(&mut self, d: f32, v: u8, third: usize) {
        let r = d as usize;
        if r >= self.band.len() {
            return;
        }
        self.band[r] += 1;
        self.paper[r] += u32::from(v >= 225);
        if r == 0 {
            self.faces[third] += 1;
        }
        if r >= 8 {
            self.banks[third] += 1;
            self.mid[third] += u32::from((55..=220).contains(&v));
        }
    }
    fn edge(&self) -> Option<usize> {
        for i in 0..3 {
            if self.faces[i] < 45
                || self.banks[i] < 70
                || f64::from(self.mid[i]) < 0.54 * f64::from(self.banks[i])
            {
                return None;
            }
        }
        let fraction =
            |i: usize, limit: f64| f64::from(self.paper[i]) >= limit * f64::from(self.band[i]);
        if !fraction(2, 0.92) || !fraction(3, 0.82) {
            return None;
        }
        (4..8).find(|&r| f64::from(self.paper[r]) <= 0.17 * f64::from(self.band[r]))
    }
}

pub fn rings(
    width: usize,
    gray: &[u8],
    mask: &[u8],
    focus: &[u32],
    data: &mut [u8],
) -> Option<usize> {
    let size = Size::from_plane(mask.len(), width)?;
    let rect = Rect::read(focus)?;
    if !rect.inside(width, size.h) || gray.len() != mask.len() || data.len() != mask.len() {
        return None;
    }
    for ((m, &v), &owned) in data.iter_mut().zip(gray).zip(mask) {
        *m = u8::from(owned != 0 && v < 90);
    }
    let dist = distances(data, width)?;
    let mut rings = Rings::default();
    for (y, row) in dist.chunks_exact(width).enumerate() {
        let third = (3 * y.saturating_sub(rect.y) / rect.h).min(2);
        for (&d, &v) in row.iter().zip(&gray[y * width..]) {
            rings.sample(d, v, third);
        }
    }
    let Some(edge) = rings.edge() else {
        return Some(0);
    };
    for (m, &d) in data.iter_mut().zip(&dist) {
        *m = u8::from(f64::from(d) <= edge as f64 + 0.8);
    }
    Some(1)
}

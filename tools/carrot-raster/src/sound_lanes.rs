//! Prevent a cleared effect from crossing a repaired panel divider or
//! covering an enclosed patch of artwork that survived the erasure.
use crate::{
    Component, Rect, components::Run, letter_grid::interiors, rgba::Pair, sound_field::Field,
    stroke::ink_pixels,
};

struct Border {
    vertical: bool,
    reverse: bool,
    base: usize,
    across: usize,
    along: usize,
    step: usize,
    row: usize,
}

impl Border {
    fn new(frame: Rect, w: usize, vertical: bool, reverse: bool) -> Self {
        let (across, along, step, row) = if vertical {
            (frame.w, frame.h, 1, w)
        } else {
            (frame.h, frame.w, w, 1)
        };
        Self {
            vertical,
            reverse,
            base: frame.y * w + frame.x,
            across,
            along,
            step,
            row,
        }
    }
    fn at(&self, x: usize, y: usize) -> usize {
        let j = if self.reverse { self.across - 1 - x } else { x };
        self.base + y * self.row + j * self.step
    }
    fn band(&self, pair: &Pair<'_>) -> Option<(usize, usize)> {
        let count = self.along.min(64);
        let dark = |x| {
            let mut missed = 0;
            for t in 0..count {
                let y = ((2 * t + 1) * self.along) / (2 * count);
                if pair.paper[self.at(x, y)][1] >= 75 {
                    missed += 1;
                    if f64::from(missed) > count as f64 * 0.08 {
                        return false;
                    }
                }
            }
            true
        };
        let n = self.across as f64;
        let limit = n * 0.38;
        let mut x = (n * 0.045).round() as usize;
        while (x as f64) < limit {
            if !dark(x) {
                x += 1;
                continue;
            }
            let first = x;
            x += 1;
            while (x as f64) < limit && dark(x) {
                x += 1;
            }
            let thickness = (x - first) as f64;
            if thickness >= (n * 0.012).max(2.) {
                return ((x as f64) < n * 0.36 && thickness <= n * 0.085).then_some((first, x));
            }
            x += 1;
        }
        None
    }
    fn detect(&self, pair: &Pair<'_>) -> Option<(f64, usize)> {
        let (first, end) = self.band(pair)?;
        let gap = ((self.across as f64 * 0.019).round() as usize).max(2);
        if first < gap || end + gap >= self.across {
            return None;
        }
        let (mut inner, mut outer, mut restored) = (0., 0., 0);
        for y in 0..self.along {
            inner += f64::from(pair.paper[self.at(end + gap, y)][1] > 184);
            outer += f64::from(pair.paper[self.at(first - gap, y)][1] > 158);
            for x in first..end {
                let i = self.at(x, y);
                if pair.art.pixels[i][1] > 193 && pair.paper[i][1] < 95 {
                    restored += 1;
                }
            }
        }
        let n = self.along as f64;
        if inner < n * 0.68
            || outer < n * 0.36
            || (restored as f64) < 0.24 * (end - first) as f64 * n
        {
            return None;
        }
        Some((end as f64 / self.across as f64, restored))
    }
    fn confirmed(&self, field: &Field, edge: f64, span: usize) -> bool {
        let (mut outside, mut near) = (0., 0.);
        let n = field.points.len() as f64;
        for &[x, y] in &field.points {
            let pos = if self.vertical { x } else { y } / span as f64;
            let delta = if self.reverse { 1. - pos } else { pos } - edge;
            if delta < 0. {
                outside += 1.
            } else if delta < 0.18 {
                near += 1.;
            }
        }
        outside <= n * 0.14 && near >= n * 0.08
    }
}

pub fn divider(w: usize, src: &[u8], clean: &[u8], crop: &[u32], out: &mut [f64]) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let h = pair.art.height;
    let frame = Rect::read(crop)?;
    if out.len() != 4 || !frame.inside(w, h) || frame.w.min(frame.h) < 64 {
        return None;
    }
    let mut rule = None;
    for vertical in [true, false] {
        for reverse in [false, true] {
            let side = Border::new(frame, w, vertical, reverse);
            if let Some((edge, count)) = side.detect(&pair) {
                if rule.is_some() {
                    return Some(0);
                }
                rule = Some((side, edge, count));
            }
        }
    }
    let Some((side, edge, count)) = rule else {
        return Some(0);
    };
    let Some(field) = Field::sample(&pair, frame) else {
        return Some(0);
    };
    if !side.confirmed(&field, edge, if side.vertical { w } else { h }) {
        return Some(0);
    }
    out.copy_from_slice(&[
        f64::from(side.vertical),
        if side.reverse { 1. } else { -1. },
        edge,
        count as f64,
    ]);
    Some(1)
}

fn retained(pair: &Pair<'_>, part: Component, runs: &[Run]) -> bool {
    let (mut same, mut border, mut dark) = (0., 0., 0.);
    let w = pair.art.width as isize;
    for i in ink_pixels(runs) {
        if pair.art.pixels[i][1] > 182 {
            same += 1.
        }
        for d in [-1, 1, w, -w] {
            if pair.paper[i.wrapping_add_signed(d)][1] > 200 {
                continue;
            }
            border += 1.;
            if (1..=4).any(|n| {
                pair.art
                    .pixels
                    .get(i.wrapping_add_signed(d * n))
                    .is_some_and(|p| p[1] < 130)
            }) {
                dark += 1.;
            }
        }
    }
    same > part.area as f64 * 0.68 && dark > border * 0.52
}

struct Obstacle {
    left: f64,
    right: f64,
    begin: f64,
    end: f64,
}
impl Obstacle {
    fn project(frame: Rect, part: Component, w: usize, h: usize, vertical: bool) -> Self {
        let (w, h) = (w as f64, h as f64);
        let x = (part.left as f64 - frame.x as f64) * w / frame.w as f64;
        let y = (part.top as f64 - frame.y as f64) * h / frame.h as f64;
        let right = x + part.width() as f64 * w / frame.w as f64;
        let bottom = y + part.height() as f64 * h / frame.h as f64;
        if vertical {
            Self {
                left: x,
                right,
                begin: y,
                end: bottom,
            }
        } else {
            Self {
                left: y,
                right: bottom,
                begin: x,
                end: right,
            }
        }
    }
    fn side(&self, field: &Field, vertical: bool) -> Option<bool> {
        let (mut left, mut right, mut total) = (0., 0., 0.);
        for &[x, y] in &field.points {
            let (along, across) = if vertical { (y, x) } else { (x, y) };
            if along < self.begin || along > self.end {
                continue;
            }
            total += 1.;
            left += f64::from(across < self.left);
            right += f64::from(across > self.right);
        }
        if total < (field.points.len() as f64 * 0.04).max(24.) {
            return None;
        }
        if left > total * 0.64 {
            Some(true)
        } else if right > total * 0.64 {
            Some(false)
        } else {
            None
        }
    }
    fn bend(&self, left: bool, span: f64, lanes: &mut [[f64; 2]]) {
        let pad = span * 0.033;
        let reach = span * 0.76;
        let bound = if left {
            self.left - pad
        } else {
            self.right + pad
        };
        if bound < span * 0.29 || bound > span * 0.71 {
            return;
        }
        for (i, lane) in lanes.iter_mut().enumerate() {
            let d = (self.begin - i as f64 - pad)
                .max(i as f64 - self.end - pad)
                .max(0.);
            let f = (d / reach).clamp(0., 1.);
            let k = f * f * (3. - 2. * f);
            if left {
                lane[1] = lane[1].min(bound + (span - bound) * k);
            } else {
                lane[0] = lane[0].max(bound * (1. - k));
            }
        }
    }
}

pub fn lanes(w: usize, src: &[u8], clean: &[u8], crop: &[u32], out: &mut [f64]) -> Option<usize> {
    let pair = Pair::read(w, src, clean)?;
    let h = pair.art.height;
    let frame = Rect::read(crop)?;
    let vertical = *crop.get(4)? == 1;
    let (span, count) = if vertical { (w, h) } else { (h, w) };
    if !frame.inside(w, h) || out.len() != 2 * count {
        return None;
    }
    let area = frame.pixels()? as f64;
    let minor = frame.w.min(frame.h) as f64;
    let mut bright: Vec<_> = pair.paper.iter().map(|p| u8::from(p[1] > 200)).collect();
    let mut parts = Vec::new();
    interiors(
        &mut bright,
        w,
        (area * 0.004).ceil() as usize,
        |part, runs| {
            let size = part.area as f64;
            let a = part.width().min(part.height()) as f64;
            let b = part.width().max(part.height()) as f64;
            if size < area * 0.14
                && size > a * b * 0.32
                && a > minor * 0.1
                && b < a * 3.3
                && retained(&pair, part, runs)
            {
                parts.push(part);
            }
        },
    )?;
    if parts.is_empty() {
        return Some(0);
    }
    let Some(field) = Field::sample(&pair, frame) else {
        return Some(0);
    };
    let lanes = out.as_chunks_mut::<2>().0;
    let span = span as f64;
    lanes.fill([0., span]);
    for part in parts {
        let feature = Obstacle::project(frame, part, w, h, vertical);
        if let Some(left) = feature.side(&field, vertical) {
            feature.bend(left, span, lanes);
        }
    }
    Some(usize::from(lanes.iter().any(|&[l, r]| r - l < span)))
}

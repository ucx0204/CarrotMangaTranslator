//! A second reading on the original knockout may be much smaller than the
//! main glyphs. Check actual ink against both frames before considering any
//! spacing. The verdict never changes ownership, pixels or the stencil.
use crate::{
    Component, Neighbors, Rect,
    brush_layers::points,
    components::{Run, plane, scan},
    pattern::rows,
};
use std::cmp::Reverse;

#[derive(Clone, Copy)]
struct Glyph {
    cx: f64,
    cy: f64,
    w: f64,
    h: f64,
    mass: usize,
    old: usize,
}
impl Glyph {
    fn on_axis(self, center: f64, pitch: f64) -> bool {
        (self.cx - center).abs() < 0.3 * pitch + 0.44 * self.w
            && self.w >= 0.28 * pitch
            && self.w <= 1.45 * pitch
            && self.h >= 0.27 * pitch
            && self.h <= 1.24 * pitch
    }
}

// Original lettering is unevenly spaced. Only count non-overlapping glyphs,
// and require different weights to avoid mistaking a repeated ornament.
fn aligned(parts: &[Glyph]) -> bool {
    for anchor in parts {
        let (mut last, mut count, mut near) = (None::<Glyph>, 0, 0);
        let (mut min, mut max) = (usize::MAX, 0usize);
        for &p in parts {
            if (p.cx - anchor.cx).abs() > 0.6 * p.w.max(anchor.w) {
                continue;
            }
            if let Some(prev) = last {
                let dy = p.cy - prev.cy;
                if dy < 0.58 * (prev.h + p.h) {
                    continue;
                }
                if dy < 3.2 * prev.h.max(p.h) {
                    near += 1
                }
            }
            count += 1;
            last = Some(p);
            min = min.min(p.mass);
            max = max.max(p.mass);
        }
        if count >= 4 && near >= 2 && max as f64 >= 1.4 * min as f64 {
            return true;
        }
    }
    false
}

fn new_line(parts: &[Glyph]) -> bool {
    for (i, &a) in parts.iter().enumerate().take(parts.len() - 3) {
        for &b in &parts[i + 3..] {
            let step = (b.cy - a.cy) / 3.;
            if step > 25. {
                break;
            }
            if step < 7.5 || (a.cx - b.cx).abs() > 1.08 * step {
                continue;
            }
            let center = (a.cx + b.cx) * 0.5;
            if !a.on_axis(center, step) || !b.on_axis(center, step) {
                continue;
            }
            // Keep the same first hit, including when two strokes share a row.
            let hit = |n: f64| {
                let start = parts.partition_point(|p| p.cy - a.cy - n * step <= -0.23 * step);
                parts[start..]
                    .iter()
                    .take_while(|p| p.cy - a.cy - n * step < 0.23 * step)
                    .find(|p| p.on_axis(center, step))
            };
            let (Some(c), Some(d)) = (hit(1.), hit(2.)) else {
                continue;
            };
            let mass = (a.mass + b.mass + c.mass + d.mass) as f64;
            let low = a.mass.min(b.mass).min(c.mass.min(d.mass));
            let high = a.mass.max(b.mass).max(c.mass.max(d.mass));
            if ((a.old + b.old + c.old + d.old) as f64) < 0.72 * mass
                && high as f64 > 1.38 * low as f64
                && mass > 0.34 * step * step
                && mass < 1.72 * step * step
            {
                return true;
            }
        }
    }
    false
}
fn both_axes(mut parts: Vec<Glyph>, source: bool) -> bool {
    if !(4..=96).contains(&parts.len()) {
        return false;
    }
    // JS maskComponents returns stable descending area. Transposition
    // preserves the initial row order when the new rows have equal centers.
    parts.sort_by_key(|p| ((p.cy * 2.) as usize, Reverse(p.mass)));
    let check = if source { aligned } else { new_line };
    if check(&parts) {
        return true;
    }
    for p in &mut parts {
        std::mem::swap(&mut p.cx, &mut p.cy);
        std::mem::swap(&mut p.w, &mut p.h);
    }
    parts.sort_by_key(|p| (p.cy * 2.) as usize);
    check(&parts)
}

fn varied(g: &[Glyph], r: Rect) -> bool {
    if !(6..=48).contains(&g.len()) {
        return false;
    }
    let span = |f: fn(&Glyph) -> f64| {
        g.iter().map(f).fold(f64::NEG_INFINITY, f64::max)
            - g.iter().map(f).fold(f64::INFINITY, f64::min)
    };
    let (low, high) = g
        .iter()
        .map(|p| p.mass)
        .fold((usize::MAX, 0usize), |(a, b), v| (a.min(v), b.max(v)));
    high as f64 > 1.9 * low as f64
        && span(|p| p.cx) > 0.32 * r.w as f64
        && span(|p| p.cy) > 0.32 * r.h as f64
}

struct Frame<'a> {
    w: usize,
    r: Rect,
    src: &'a [[u8; 4]],
    dst: &'a [[u8; 4]],
    stencil: &'a [u8],
    owner: &'a [u8],
}
fn neutral([b, g, r, a]: [u8; 4]) -> bool {
    a == 255 && b == g && r == g
}
impl Frame<'_> {
    fn caption(&self) -> bool {
        let (mut total, mut paper, mut ink) = (0, 0, 0);
        for (i, &selected) in self.stencil.iter().enumerate() {
            if selected == 0 {
                continue;
            }
            if self.owner[i] == 0 || !neutral(self.src[i]) {
                return false;
            }
            total += 1;
            let old = self.src[i][1];
            paper += usize::from(old > 218);
            ink += usize::from(old < 125);
        }
        total >= 10600
            && ink as f64 >= 0.11 * total as f64
            && (ink as f64) < 0.36 * total as f64
            && paper as f64 >= 0.55 * total as f64
    }
    fn aside(&self) -> bool {
        let r = self.r;
        if r.w * r.h > 24000 || r.w.max(r.h) > 2 * r.w.min(r.h) {
            return false;
        }
        let (mut total, mut paper, mut ink, mut same, mut error) =
            (0usize, 0usize, 0usize, 0usize, 0usize);
        for y in r.rows() {
            let offset = y * self.w + r.x;
            for i in offset..offset + r.w {
                let before = self.src[i];
                let g = before[1];
                paper += usize::from(g > 217);
                if self.stencil[i] == 0 {
                    continue;
                }
                if self.owner[i] == 0 || !neutral(before) {
                    return false;
                }
                total += 1;
                if g >= 125 {
                    continue;
                }
                ink += 1;
                same += usize::from(self.dst[i][1] < 158);
                error += usize::from(g.abs_diff(self.dst[i][1]));
            }
        }
        let area = (r.w * r.h) as f64;
        total >= 1050
            && (total as f64) < area * 0.38
            && paper as f64 >= area * 0.68
            && ink as f64 > area * 0.062
            && ink as f64 >= 0.27 * total as f64
            && (ink as f64) < total as f64 * 0.64
            && same as f64 >= ink as f64 * 0.94
            && error <= ink * 26
    }
    fn glyph(&self, p: Component, runs: &[Run], source: bool) -> Option<Glyph> {
        let (w, h) = (p.width(), p.height());
        let a = p.area as f64;
        if w.min(h) < 3
            || w.max(h) > 19
            || p.margin(self.r.w, self.r.h) < 2
            || a >= 0.76 * w as f64 * h as f64
            || a <= 0.09 * w as f64 * h as f64
        {
            return None;
        }
        let (mut known, mut core, mut dark, mut same, mut old, mut error) =
            (0usize, 0usize, 0usize, 0usize, 0usize, 0usize);
        let mut clear = 0usize;
        for j in points(runs) {
            let i = self.r.index(j, self.w);
            if self.owner[i] == 0 {
                return None;
            }
            let before = self.src[i][1];
            let after = self.dst[i][1];
            known += usize::from(self.stencil[i] != 0);
            core += usize::from(after < 110);
            old += usize::from(before < 125);
            if before < 96 {
                dark += 1;
                same += usize::from(after < 144)
            }
            error += usize::from(before.abs_diff(after));
            clear += usize::from(after > 217);
        }
        if source {
            if (known as f64) < 0.8 * a
                || (dark as f64) < 0.17 * a
                || (same as f64) < 0.62 * dark as f64
                || (core as f64) <= 0.21 * a
                || error > 58 * p.area
            {
                return None;
            }
        } else if (known as f64) < 0.45 * a || (core as f64) < 0.14 * a {
            return None;
        }
        // The source-component pixels can be bright in the edit; subtract
        // those contributions rather than allocating per-component masks.
        let (mut before, mut after) = (0usize, 0usize);
        for y in p.top - 2..p.bottom + 2 {
            let base = (self.r.y + y) * self.w + self.r.x;
            for i in base + p.left - 2..base + p.right + 2 {
                before += usize::from(self.src[i][1] > 217);
                after += usize::from(self.dst[i][1] > 217);
            }
        }
        let n = ((w + 4) * (h + 4) - p.area) as f64;
        if source && (before as f64) < 0.70 * n
            || ((after - clear) as f64) < (if source { 0.63 } else { 0.72 }) * n
        {
            return None;
        }
        Some(Glyph {
            cx: p.mid_x(),
            cy: p.mid_y(),
            w: w as f64,
            h: h as f64,
            mass: p.area,
            old,
        })
    }
    fn components(&self, source: bool, scratch: &mut [u8]) -> Option<Vec<Glyph>> {
        let threshold = if source { 168 } else { 175 };
        let src = if source { self.src } else { self.dst };
        for (row, y) in scratch.chunks_exact_mut(self.r.w).zip(self.r.rows()) {
            let base = y * self.w + self.r.x;
            for (bit, pixel) in row.iter_mut().zip(&src[base..]) {
                *bit = u8::from(pixel[1] < threshold)
            }
        }
        let mut parts = Vec::with_capacity(24);
        scan(scratch, self.r.w, Neighbors::Eight, 10, |part, runs| {
            if parts.len() <= 96
                && let Some(p) = self.glyph(part, runs, source)
            {
                parts.push(p)
            }
            Some(())
        })?;
        Some(parts)
    }
}
pub fn check(
    width: usize,
    original: &[u8],
    pixels: &[u8],
    stencil: &[u8],
    owner: &[u8],
    plan: &[u32],
) -> Option<usize> {
    if plan.len() != 5
        || plan[4] > 1
        || original.len() != pixels.len()
        || owner.len() != stencil.len()
        || owner.len() > 4_000_000
    {
        return None;
    }
    let (h, _) = rows(original, width, width, stencil.len())?;
    let r = Rect::read(plan)?;
    let aside = plan[4] == 1;
    if !r.inside(width, h)
        || r.w * r.h > 210000
        || r.w.min(r.h) < 64
        || (!aside && r.w.max(r.h) < 112)
    {
        return None;
    }
    let f = Frame {
        w: width,
        r,
        src: original.as_chunks().0,
        dst: pixels.as_chunks().0,
        stencil,
        owner,
    };
    if !(if aside { f.aside() } else { f.caption() }) {
        return Some(0);
    }
    let mut mask = plane(r.w * r.h)?;
    let parts = f.components(true, &mut mask)?;
    if aside {
        return Some(usize::from(varied(&parts, r)));
    }
    if both_axes(parts, true) {
        return Some(1);
    }
    Some(usize::from(both_axes(
        f.components(false, &mut mask)?,
        false,
    )))
}

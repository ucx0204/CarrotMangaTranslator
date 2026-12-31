//! Separate lettering from a busy panel only when a complete set of
//! independent strokes spans both axes. A neighbouring dialogue block
//! excludes a whole component, even if only its bounds overlap.
use super::*;
use crate::{
    balloon::fill_enclosed,
    brush_layers::{paint, points},
    components::{Component, Neighbors, Run, scan},
};

struct Selection<'a> {
    image: Image<'a>,
    target: Rect,
    speech: Rect,
}

#[derive(Default)]
struct Letters {
    count: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
    area: usize,
}
impl Letters {
    fn add(&mut self, c: Component, n: usize) {
        if self.count == 0 {
            self.left = c.left;
            self.top = c.top;
        }
        self.left = self.left.min(c.left);
        self.top = self.top.min(c.top);
        self.right = self.right.max(c.right);
        self.bottom = self.bottom.max(c.bottom);
        self.area += n;
        self.count += 1;
    }
    fn spans(&self, target: Rect) -> bool {
        let w = target.w as f64;
        let h = target.h as f64;
        (5..=24).contains(&self.count)
            && (self.right - self.left) as f64 >= 0.8 * w
            && (self.bottom - self.top) as f64 >= 0.8 * h
            && self.area as f64 >= 0.04 * w * h
            && self.area as f64 <= 0.36 * w * h
    }
}

fn ink(p: &Pixel, outline: bool) -> bool {
    if outline {
        u16::from(p[0]) + 2 * u16::from(p[1]) + u16::from(p[2]) < 4 * 152
    } else {
        range(p).1 < 100
    }
}

impl Selection<'_> {
    fn solid(&self, c: Component, runs: &[Run]) -> bool {
        let small = c.width().min(c.height());
        if small < 10 || c.width().max(c.height()) > 14 * small {
            return false;
        }
        let w = self.image.width;
        let mut black = 0usize;
        let mut core = 0usize;
        let mut total = 0usize;
        for i in points(runs) {
            let v = range(&self.image.pixels[i]).1;
            total += usize::from(v);
            if total > 18 * c.area {
                return false;
            }
            black += usize::from(v < 20);
            // Every orthogonal ink neighbour belongs to this eight-connected
            // component. Testing the original pixels avoids a crop per part.
            let x = i % w;
            let y = i / w;
            if x > c.left
                && x + 1 < c.right
                && y > c.top
                && y + 1 < c.bottom
                && [i - 1, i + 1, i - w, i + w]
                    .iter()
                    .all(|&p| ink(&self.image.pixels[p], false))
            {
                core += 1;
            }
        }
        black as f64 >= 0.72 * c.area as f64 && core * 2 >= c.area
    }

    fn hollow(&self, c: Component, runs: &[Run], out: &mut [u8]) -> Option<usize> {
        let w = self.image.width;
        if c.width().min(c.height()) < 9 || !c.interior(w, self.image.height) {
            return Some(0);
        }
        let tone: usize = points(runs)
            .map(|i| usize::from(range(&self.image.pixels[i]).1))
            .sum();
        if tone > 50 * c.area {
            return Some(0);
        }
        let r = c.rect();
        let mut outline = vec![0; r.pixels()?];
        r.paint_runs(runs, w, &mut outline)?;
        let mut filled = vec![0; outline.len()];
        if !fill_enclosed(&outline, r.w, &mut filled) {
            return None;
        }
        let mut white = 0;
        let mut total = 0;
        for (k, &v) in filled.iter().enumerate() {
            if v == 0 {
                continue;
            }
            total += 1;
            if outline[k] == 0 {
                let at = (r.y + k / r.w) * w + r.x + k % r.w;
                white += usize::from(range(&self.image.pixels[at]).0 >= 220);
            }
        }
        if c.area as f64 > 0.76 * total as f64
            || (white as f64) < 0.82 * (total - c.area) as f64
            || total as f64 > 0.86 * r.w as f64 * r.h as f64
        {
            return Some(0);
        }
        for (y, row) in r.rows().zip(filled.chunks_exact(r.w)) {
            let start = y * w + r.x;
            for (dst, &v) in out[start..start + r.w].iter_mut().zip(row) {
                *dst |= v;
            }
        }
        Some(total)
    }

    fn measure(&self, outline: bool, work: &mut [u8], out: &mut [u8]) -> Option<bool> {
        let w = self.image.width;
        let b = self.target;
        let min_area = (60f64).max((b.w * b.h) as f64 * if outline { 0.0005 } else { 0.001 });
        for (v, p) in work.iter_mut().zip(self.image.pixels) {
            *v = u8::from(ink(p, outline));
        }
        let mut letters = Letters::default();
        out.fill(0);
        scan(
            work,
            w,
            Neighbors::Eight,
            min_area.ceil() as usize,
            |c, runs| {
                let r = c.rect();
                if letters.count > 24
                    || b.intersection(r) != Some(r)
                    || self.speech.intersection(r).is_some()
                {
                    return Some(());
                }
                if outline {
                    let size = self.hollow(c, runs, out)?;
                    if size > 0 {
                        letters.add(c, size);
                    }
                } else if self.solid(c, runs) {
                    paint(out, runs);
                    letters.add(c, c.area);
                }
                Some(())
            },
        )?;
        if !letters.spans(b) {
            return Some(false);
        }
        let mut scene = 0usize;
        for y in b.rows() {
            let start = y * w + b.x;
            for (&v, p) in out[start..start + b.w]
                .iter()
                .zip(&self.image.pixels[start..start + b.w])
            {
                scene += usize::from(v == 0 && ink(p, outline));
            }
        }
        Some(scene as f64 >= 0.15 * b.w as f64 * b.h as f64)
    }
}

pub fn reading_strokes(width: usize, src: &[u8], plan: &[u32], out: &mut [u8]) -> Option<usize> {
    let image = Image::new(width, src)?;
    let target = Rect::read(plan)?;
    let speech = Rect::read(plan.get(4..)?)?;
    if plan.len() != 8
        || out.len() != image.pixels.len()
        || out.len() > 1_000_000
        || !target.inside(width, image.height)
        || !speech.inside(width, image.height)
    {
        return None;
    }
    if !opaque_pixels(image.pixels) {
        return Some(0);
    }
    let selection = Selection {
        image,
        target,
        speech,
    };
    let mut work = vec![0; out.len()];
    Some(usize::from(
        selection.measure(false, &mut work, out)? || selection.measure(true, &mut work, out)?,
    ))
}

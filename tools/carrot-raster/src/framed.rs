//! Estimate the clear collar around narration in a ruled, screened box.
use crate::{
    components::{Neighbors, plane, scan},
    flow::Size,
    masks::distances,
    pattern::{Frame, rounded_luma},
    stroke::{ink_pixels, threshold},
    windows::{Rect, project_mask},
};

fn has_rule(frame: Frame<'_>, r: Rect, vertical: bool, edge: usize) -> bool {
    let (start, len, limit) = if vertical {
        (r.y, r.h, frame.w)
    } else {
        (r.x, r.w, frame.h)
    };
    let mut range = edge.saturating_sub(7)..=(edge + 7).min(limit - 1);
    range.any(|v| {
        let mut dark = 0;
        for k in start + 3..start + len - 3 {
            let &[b, g, r, _] = if vertical {
                frame.pixel(v, k)
            } else {
                frame.pixel(k, v)
            };
            dark += u32::from(b.max(g).max(r) < 101);
        }
        f64::from(dark) >= 0.86 * (len - 6) as f64
    })
}

fn ruled(frame: Frame<'_>, r: Rect, owner: &[u8]) -> bool {
    let count = owner.iter().filter(|&&v| v != 0).count();
    count as f64 >= 0.93 * owner.len() as f64
        && has_rule(frame, r, true, r.x)
        && has_rule(frame, r, true, r.x + r.w)
        && has_rule(frame, r, false, r.y)
        && has_rule(frame, r, false, r.y + r.h)
}

fn selected_ink(size: Size, gray: &[u8], marked: &[u8], out: &mut [u8]) -> Option<bool> {
    let mut dark = threshold(gray, 153)?;
    let mut count = 0;
    out.fill(0);
    scan(&mut dark, size.w, Neighbors::Eight, 2, |p, runs| {
        if p.width() as f64 >= 0.45 * size.w as f64 || p.height() as f64 >= 0.4 * size.h as f64 {
            return Some(());
        }
        let overlap = ink_pixels(runs).filter(|&i| marked[i] != 0).count();
        if overlap as f64 > 0.61 * p.area as f64 {
            for run in runs {
                out[run.range()].fill(1);
            }
            count += 1;
        }
        Some(())
    })?;
    Some(count >= 4)
}

#[derive(Default)]
struct Screen {
    sample: [u32; 27],
    dots: [u32; 27],
    stock: u32,
    pale: u32,
    dark: u32,
}
impl Screen {
    fn add(&mut self, dist: f32, v: u8) {
        let r = dist.round() as usize;
        if (18..90).contains(&r) {
            self.stock += 1;
            self.pale += u32::from(v >= 232);
            self.dark += u32::from(v < 184);
        }
        if (3..self.sample.len()).contains(&r) {
            self.sample[r] += 1;
            self.dots[r] += u32::from(v < 235);
        }
    }

    fn density(&self, a: usize, b: usize) -> f64 {
        (a..b)
            .map(|i| f64::from(self.dots[i]) / f64::from(self.sample[i].max(1)))
            .sum::<f64>()
            / (b - a) as f64
    }

    fn radius(&self) -> Option<f32> {
        let total = f64::from(self.stock);
        if self.stock < 250
            || f64::from(self.pale) < total * 0.52
            || f64::from(self.dark) > 0.12 * total
        {
            return None;
        }
        let far = self.density(19, 27);
        if !(0.018..=0.4).contains(&far) || self.density(3, 6) > 0.56 * far {
            return None;
        }
        let mut cut = 4;
        for i in 3..27 {
            if self.sample[i] >= 100
                && f64::from(self.dots[i]) > 0.66 * far * f64::from(self.sample[i])
            {
                break;
            }
            cut = i;
        }
        Some((cut + 3).clamp(6, 18) as f32)
    }
}

fn include_collar(width: usize, gray: &[u8], owner: &[u8], out: &mut [u8]) -> Option<usize> {
    let dist = distances(out, width)?;
    for (bit, &v) in out.iter_mut().zip(gray) {
        *bit = u8::from(v < 135 && *bit == 0);
    }
    let margin = distances(out, width)?;
    let mut screen = Screen::default();
    for i in 0..out.len() {
        if owner[i] != 0 && f64::from(margin[i]) >= 2.9 {
            screen.add(dist[i], gray[i]);
        }
    }
    let Some(radius) = screen.radius() else {
        return Some(0);
    };
    for (i, bit) in out.iter_mut().enumerate() {
        *bit = u8::from(owner[i] != 0 && dist[i] <= radius && f64::from(margin[i]) >= 2.9);
    }
    Some(1)
}

pub fn narration(
    width: usize,
    bitmap: &[u8],
    selection: &[u8],
    owner: &[u8],
    plan: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let page = Frame::page(bitmap, width)?;
    let rect = Rect::read(plan)?;
    let word = Rect::read(plan.get(4..)?)?;
    let bounds = Rect::read(plan.get(8..)?)?;
    let size = Size::from_plane(out.len(), bounds.w)?;
    if rect.w.min(rect.h) < 60
        || rect.pixels()? != owner.len()
        || word.pixels()? != selection.len()
        || bounds.h != size.h
        || ![rect, word, bounds].iter().all(|r| r.inside(width, page.h))
    {
        return None;
    }
    if !ruled(page, rect, owner) {
        return Some(0);
    }
    let mut gray = plane(size.len())?;
    for (i, g) in gray.iter_mut().enumerate() {
        *g = rounded_luma(page.at(bounds.index(i, width)));
    }
    let mut local = plane(size.len())?;
    project_mask(selection, word, bounds, &mut local).then_some(())?;
    if !selected_ink(size, &gray, &local, out)? {
        return Some(0);
    }
    local.fill(0);
    project_mask(owner, rect, bounds, &mut local).then_some(())?;
    include_collar(size.w, &gray, &local, out)
}

//! Fade a clipped colour fringe at the top or bottom of dark artwork.
//! Only continuous, opaque transitions with evidence of removed light
//! inside the mask may influence the first three rows.
use crate::{
    Rect,
    pattern::rounded_luma,
    rgba::{Image, Pixel},
    white_halo::{dark, range},
};

fn chroma(p: &Pixel) -> u8 {
    let (lo, hi) = range(p);
    hi - lo
}

struct Rows<'a> {
    src: &'a [Pixel],
    mask: &'a [u8],
    edge: usize,
    step: isize,
    count: usize,
}
impl Rows<'_> {
    fn row(&self, x: usize, k: isize) -> usize {
        (self.edge + x).wrapping_add_signed(self.step * k)
    }

    fn removed(&self, layer: &[Pixel], x: usize) -> bool {
        let mut run = 0;
        for k in 3..=32 {
            let j = self.row(x, k);
            if self.mask[j] == 0 || self.src[j][3] != 255 || layer[j][3] != 255 {
                return false;
            }
            let s = &self.src[j];
            if range(s).0 >= 110 && rounded_luma(s) >= 140 && range(&layer[j]).1 < 110 {
                run += 1;
                if run == 3 {
                    return true;
                }
            } else {
                run = 0;
            }
        }
        false
    }

    fn rising(&self, layer: &[Pixel], x: usize) -> bool {
        let i = self.row(x, 0);
        let edge = &self.src[self.row(x, -1)];
        if !dark(&layer[i])
            || chroma(&layer[i]) > 22
            || chroma(edge) < 15
            || range(edge).1 > 128
            || chroma(&self.src[i]) < 15
        {
            return false;
        }
        for k in -6..=2 {
            let j = self.row(x, k);
            if (self.mask[j] != 0) != (k >= 0) || self.src[j][3] != 255 {
                return false;
            }
            if k == -6 {
                continue;
            }
            let prev = &self.src[self.row(x, k - 1)];
            if (0..3).any(|c| self.src[j][c].abs_diff(prev[c]) > 24) {
                return false;
            }
        }
        u16::from(chroma(&self.src[self.row(x, 2)]))
            >= u16::from(chroma(&self.src[self.row(x, -6)])) + 14
            && self.removed(layer, x)
    }

    fn shift(&self, layer: &[Pixel], hits: &[bool], x: usize, c: usize) -> i32 {
        let delta =
            |u| f64::from(self.src[self.row(u, -1)][c]) - f64::from(layer[self.row(u, 0)][c]);
        let shift = delta(x);
        let mut total = 0.;
        for (j, &hit) in hits
            .iter()
            .enumerate()
            .take(self.count.min(x + 5))
            .skip(x.saturating_sub(4))
        {
            if hit {
                total += (5 - x.abs_diff(j)) as f64 * delta(j);
            }
        }
        let amount = 0.76 * shift.signum() * total / 25. - 5.;
        (shift.signum() * 54_f64.min(shift.abs()).min(amount.max(0.)) + 0.5).floor() as i32
    }

    fn fade(&self, layer: &mut [Pixel]) {
        let hits: Vec<_> = (0..self.count).map(|x| self.rising(layer, x)).collect();
        let mut shifts = vec![[0; 3]; self.count];
        for (x, values) in shifts.iter_mut().enumerate() {
            if !hits[x] {
                continue;
            }
            let near = &hits[x.saturating_sub(7)..self.count.min(x + 8)];
            if near.iter().filter(|&&v| v).count() < 7 {
                continue;
            }
            *values = std::array::from_fn(|c| self.shift(layer, &hits, x, c));
        }
        for (x, delta) in shifts.into_iter().enumerate() {
            if delta == [0; 3] {
                continue;
            }
            for k in 0..3 {
                let pixel = &mut layer[self.row(x, k)];
                if !dark(pixel) {
                    break;
                }
                for (dst, value) in pixel.iter_mut().zip(delta) {
                    let amount = (f64::from(value) * (1. - k as f64 / 3.) + 0.5).floor();
                    *dst = (f64::from(*dst) + amount) as u8;
                }
            }
        }
    }
}

pub fn soften(
    w: usize,
    src: &[u8],
    mask: &[u8],
    bounds: &[u32],
    output: &mut [u8],
) -> Option<usize> {
    let image = Image::new(w, src)?;
    let frame = Rect::read(bounds)?;
    if mask.len() != image.pixels.len()
        || output.len() != src.len()
        || !frame.inside(w, image.height)
    {
        return None;
    }
    if frame.h < 64
        || frame.y < 6
        || frame.y + frame.h + 6 > image.height
        || frame.x == 0
        || frame.x + frame.w >= w
    {
        return Some(0);
    }
    let pixels = output.as_chunks_mut::<4>().0;
    for (y, step) in [
        (frame.y, w as isize),
        (frame.y + frame.h - 1, -(w as isize)),
    ] {
        let plan = Rows {
            src: image.pixels,
            mask,
            edge: frame.x + w * y,
            step,
            count: frame.w,
        };
        plan.fade(pixels);
    }
    Some(1)
}

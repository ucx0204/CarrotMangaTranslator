//! Continue measured exterior light along a title's inner boundary. A
//! neighbour shared by several interior pixels belongs to the first one
//! encountered in scan order, including the shadow case.
use crate::{
    edge_boundary::{interior, prepare},
    rgba::{Image, Pixel, spread},
};
use std::collections::HashMap;
type Sample = [f64; 4];

pub(crate) fn range(&[a, b, c, _]: &Pixel) -> (u8, u8) {
    (a.min(b).min(c), a.max(b).max(c))
}

pub(crate) fn dark(p: &Pixel) -> bool {
    let (lo, hi) = range(p);
    hi <= 138 && hi - lo <= 65
}

struct Stock<'a> {
    original: Image<'a>,
    base: &'a [Pixel],
    mask: &'a [u8],
}

fn neighbors(i: usize, w: usize) -> [usize; 4] {
    [i - 1, i + 1, i - w, i + w]
}

impl Stock<'_> {
    fn clipped_tip(&self, i: usize) -> bool {
        let w = self.original.width;
        let p = self.original.pixels;
        let x = i % w;
        if i < 5 * w || i + 5 * w >= p.len() || x < 5 || x + 5 >= w {
            return false;
        }
        let (lo, hi) = range(&p[i]);
        if hi < 176 || lo < 104 || hi - lo < 26 {
            return false;
        }
        let main = if p[i][0] == hi {
            0
        } else if p[i][1] == hi {
            1
        } else {
            2
        };
        neighbors(i, w)
            .into_iter()
            .any(|j| self.mask[j] != 0 && p[j][main] - range(&p[j]).0 >= 56)
    }

    fn white(&self, i: usize) -> Option<u8> {
        if !self.clipped_tip(i) {
            return None;
        }
        let mut total = 0u32;
        let mut n = 0;
        let w = self.original.width;
        for y in 0..=8 {
            let left = i - 4 * w - 4 + y * w;
            for j in left..=left + 8 {
                let p = &self.original.pixels[j];
                if self.mask[j] != 0 || p[3] != 255 || range(p).0 < 228 {
                    continue;
                }
                n += 1;
                total += u32::from(p[0]) + u32::from(p[1]) + u32::from(p[2]);
            }
        }
        (n >= 16).then(|| (f64::from(total) / f64::from(n * 3)).round() as u8)
    }

    fn exterior(&self, i: usize) -> Option<Sample> {
        let (src, bg) = (&self.original.pixels[i], &self.base[i]);
        if src[3] != 255 || bg[3] != 255 {
            return None;
        }
        let white = self.white(i);
        let mut sample = [0.; 4];
        let (mut sum, mut weight, mut bright) = (0., 0., true);
        for c in 0..3 {
            let (v, u) = (f64::from(white.unwrap_or(src[c])), f64::from(bg[c]));
            if v < 130. || v + 16. < u {
                bright = false;
            }
            sum += (255. - u) * (v - u);
            weight += (255. - u).powi(2);
            sample[c + 1] = v - u;
        }
        if bright && weight >= 600. {
            sample[0] = (sum / weight).clamp(0., 0.95);
        }
        for c in 0..3 {
            let delta = sample[c + 1] - (255. - f64::from(bg[c])) * sample[0];
            sample[c + 1] = delta.clamp(-32., 32.) / 255.;
        }
        Some(sample)
    }

    fn shadow(&self, inside: usize, outside: usize) -> Option<Sample> {
        let src = self.original.pixels[outside];
        let bg = self.base[inside];
        if src[3] != 255 || bg[3] != 255 {
            return None;
        }
        if !dark(&src) || !dark(&bg) {
            return Some([0.; 4]);
        }
        let mut shifts = [0.; 3];
        let (mut sum, mut weight) = (0., 0.);
        for c in 0..3 {
            let distance = f64::from(255 - bg[c]);
            let delta = f64::from(src[c]) - f64::from(bg[c]);
            shifts[c] = delta;
            sum += distance * delta;
            weight += distance * distance;
        }
        let (lo, hi) = range(&src);
        let min = shifts.into_iter().fold(f64::INFINITY, f64::min);
        let max = shifts.into_iter().fold(f64::NEG_INFINITY, f64::max);
        let glow = lo >= 32 && hi <= 130 && hi - lo <= 48 && min >= 5.;
        if !glow && max - min > 16. {
            return Some([0.; 4]);
        }
        let mean = (shifts[0] + 2. * shifts[1] + shifts[2]) / 4.;
        let opacity = if glow { (sum / weight).min(0.4) } else { 0. };
        let limit = if glow { 3. } else { 32. };
        let mut sample = [opacity, 0., 0., 0.];
        for c in 0..3 {
            let error = if glow {
                shifts[c] - f64::from(255 - bg[c]) * opacity
            } else {
                shifts[c].clamp(mean - 2., mean + 2.)
            };
            sample[c + 1] = error.clamp(-limit, limit) / 255.;
        }
        Some(sample)
    }

    fn measure(&self, active: &[i32], shadow: bool) -> Option<HashMap<usize, Sample>> {
        let mut edge = HashMap::new();
        let mut bright = 0.;
        let minimum = if shadow { 0.06 } else { 0.25 };
        for &p in active {
            let i = p as usize;
            for j in neighbors(i, self.original.width) {
                if self.mask[j] != 0 || edge.contains_key(&j) {
                    continue;
                }
                let sample = if shadow {
                    self.shadow(i, j)?
                } else {
                    self.exterior(j)?
                };
                if sample[0] >= minimum {
                    bright += 1.
                }
                edge.insert(j, sample);
            }
        }
        let n = edge.len() as f64;
        if (shadow && bright > 0.4 * n) || bright < 64. || bright < 0.08 * n {
            return None;
        }
        Some(edge)
    }
}

pub fn channels(
    w: usize,
    src: &[u8],
    base: &[u8],
    mask: &[u8],
    active: &[i32],
    stock: &[u32],
    out: &mut [f32],
) -> Option<usize> {
    let original = Image::new(w, src)?;
    let &[shadow] = stock else { return None };
    if mask.len() != original.pixels.len()
        || base.len() != src.len()
        || !interior(w, mask.len(), active)
        || out.len() != 8 * active.len()
    {
        return None;
    }
    let data = Stock {
        original,
        base: base.as_chunks::<4>().0,
        mask,
    };
    let Some(edge) = data.measure(active, shadow != 0) else {
        return Some(0);
    };
    let mut selected = vec![false; mask.len()];
    for &p in active {
        selected[p as usize] = true;
    }
    prepare(w, mask.len(), active, out, |_, p| {
        (!selected[p]).then(|| edge.get(&p).copied().unwrap_or_default())
    })?;
    Some(1)
}

pub fn seam(
    w: usize,
    src: &[u8],
    mask: &[u8],
    pixels: &[u8],
    active: &[i32],
    score: &mut [u32],
) -> Option<usize> {
    let original = Image::new(w, src)?;
    if mask.len() != original.pixels.len()
        || pixels.len() != src.len()
        || !interior(w, mask.len(), active)
        || score.len() != 2
    {
        return None;
    }
    let mut total = 0;
    let mut strong = 0;
    let pixels = pixels.as_chunks::<4>().0;
    for &p in active {
        let i = p as usize;
        let [a, b, c, _] = pixels[i];
        for j in neighbors(i, w) {
            if mask[j] != 0 {
                continue;
            }
            let gap = spread(&original.pixels[j], [a, b, c]);
            total += u32::from(gap);
            strong += u32::from(gap >= 45);
        }
    }
    score.copy_from_slice(&[total, strong]);
    Some(1)
}

pub fn blend(
    w: usize,
    src: &[u8],
    active: &[i32],
    opacity: &[f32],
    shifts: &[f32],
    params: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let base = Image::new(w, src)?;
    let &[channel, shadow] = params else {
        return None;
    };
    if channel > 2
        || out.len() != src.len()
        || opacity.len() != active.len()
        || shifts.len() != active.len()
        || !interior(w, base.pixels.len(), active)
    {
        return None;
    }
    let c = channel as usize;
    for (j, &p) in active.iter().enumerate() {
        let i = p as usize;
        let pixel = &base.pixels[i];
        if shadow != 0 && !dark(pixel) {
            continue;
        }
        let value = f64::from(pixel[c]);
        let delta = (255. - value) * f64::from(opacity[j]) + 255. * f64::from(shifts[j]);
        out[4 * i + c] = (value + delta).round() as u8;
    }
    Some(1)
}

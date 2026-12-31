//! Estimate the boundary of a knockout on illustrated paper. A white
//! fringe is meaningful only relative to the more distant page.
use crate::{
    Neighbors,
    components::{plane, scan},
    masks::{distances, mask_distances},
    pattern::{Frame, rounded_luma},
    stroke::ink_pixels,
};

#[derive(Default)]
struct Rim {
    inside: usize,
    ink: usize,
    white: usize,
    near: usize,
    near_white: usize,
    far: usize,
    far_white: usize,
}
impl Rim {
    fn sample(&mut self, gray: u8, d: f64) {
        let white = usize::from(gray >= 245);
        if d == 0. {
            self.inside += 1;
            self.ink += usize::from(gray < 130);
            self.white += white;
        } else if d < 3.1 {
            self.near += 1;
            self.near_white += white;
        } else if d > 10. && d < 17. {
            self.far += 1;
            self.far_white += white;
        }
    }
    fn qualifies(self) -> bool {
        self.near >= 50
            && self.far >= 50
            && self.inside >= 400
            && self.ink as f64 > self.inside as f64 * 0.06
            && self.white as f64 > self.inside as f64 * 0.23
            && self.near_white as f64 / self.near as f64
                > self.far_white as f64 / self.far as f64 + 0.055
    }
}

pub fn plate(
    width: usize,
    page: &[u8],
    mask: &[u8],
    config: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let &[stride, radius] = config else {
        return None;
    };
    let n = mask.len();
    if n > 1_300_000 || n != out.len() || !(5..=11).contains(&radius) {
        return None;
    }
    let r = radius as f32;
    let view = Frame::view(page, stride as usize, width, n)?;
    let distance = distances(mask, width)?;
    let mut rim = Rim::default();
    for (i, &[b, g, red, _]) in view.lines().flatten().enumerate() {
        let gray = b.min(g).min(red);
        rim.sample(gray, f64::from(distance[i]));
        out[i] = u8::from(gray > 241 && distance[i] < r + 2.);
    }
    if !rim.qualifies() {
        return Some(0);
    }
    let extra = distances(out, width)?;
    for (i, p) in out.iter_mut().enumerate() {
        *p = u8::from(distance[i] > r);
    }
    let enclosed = distances(out, width)?;
    let mut changed = false;
    for (i, cell) in extra.iter().enumerate() {
        let active = distance[i] <= r + 1. && (enclosed[i] > r || *cell < 2.5);
        changed |= active && mask[i] == 0;
        out[i] = if active { 1 } else { mask[i] };
    }
    Some(usize::from(changed))
}

pub fn contours(width: usize, page: &[u8], mask: &[u8], config: &[u32]) -> Option<usize> {
    let &[stride] = config else {
        return None;
    };
    if mask.len() > 8 << 20 {
        return None;
    }
    let frame = Frame::view(page, stride as usize, width, mask.len())?;
    let mut ink = plane(mask.len())?;
    let distance = distances(mask, width)?;
    for (i, p) in frame.lines().flatten().enumerate() {
        ink[i] = u8::from(rounded_luma(p) < 150 && distance[i] > 2.);
    }
    let mut count = 0;
    scan(&mut ink, width, Neighbors::Eight, 24, |part, runs| {
        if count >= 2 || part.width().max(part.height()) < 22 {
            return Some(());
        }
        let (mut touching, mut exposed) = (0, 0);
        for i in ink_pixels(runs) {
            touching += usize::from(distance[i] < 8.);
            exposed += usize::from(distance[i] > 19.);
        }
        count += usize::from(touching >= 3 && exposed >= 8);
        Some(())
    })?;
    Some(usize::from(count >= 2))
}

pub fn magazine(
    width: usize,
    page: &[u8],
    mask: &[u8],
    config: &[u32],
    out: &mut [u8],
) -> Option<usize> {
    let &[stride] = config else {
        return None;
    };
    if mask.len() > 1_300_000 || out.len() != mask.len() {
        return None;
    }
    let frame = Frame::view(page, stride as usize, width, mask.len())?;
    let mut visible = false;
    for (i, &[b, g, r, _]) in frame.lines().flatten().enumerate() {
        let lo = b.min(g).min(r);
        out[i] = u8::from(lo > 211 && b.max(g).max(r) - lo < 41);
        visible |= out[i] != 0;
    }
    if !visible {
        return Some(0);
    }
    let halo = distances(out, width)?;
    for (i, &d) in halo.iter().enumerate() {
        out[i] = u8::from(mask[i] != 0 || d < 17.);
    }
    Some(1)
}

pub fn edition(width: usize, page: &[u8], mask: &[u8], config: &[u32]) -> Option<usize> {
    let &[stride] = config else {
        return None;
    };
    if mask.len() > 16 << 20 {
        return None;
    }
    let frame = Frame::view(page, stride as usize, width, mask.len())?;
    let mut histogram = [0u32; 4096];
    let (mut samples, mut dominant) = (0, 0);
    for (&on, &[b, g, r, _]) in mask.iter().zip(frame.lines().flatten()) {
        if on == 0 {
            continue;
        }
        samples += 1;
        if b.max(g).max(r) - b.min(g).min(r) <= 42 {
            continue;
        }
        let k = ((b >> 4) as usize) * 256 + ((g >> 4) as usize) * 16 + (r >> 4) as usize;
        histogram[k] += 1;
        dominant = dominant.max(histogram[k]);
    }
    Some(usize::from(
        dominant as f64 >= 180f64.max(0.027 * samples as f64),
    ))
}

pub fn envelope(width: usize, core: &[u8], radius: &[f64], out: &mut [u8]) -> Option<usize> {
    let &[reach] = radius else {
        return None;
    };
    if core.len() > 16 << 20 || core.len() != out.len() || !reach.is_finite() {
        return None;
    }
    let distance = distances(core, width)?;
    for (p, d) in out.iter_mut().zip(distance) {
        *p = u8::from(f64::from(d) < reach);
    }
    Some(1)
}

/// Shared buffer for the three distance passes in brush compositing.
/// The terminal rule has already been kept out of the input matte.
pub fn brush(width: usize, matte: &[u8], trim: &[f32], out: &mut [u8]) -> Option<usize> {
    if width == 0 || matte.len() > 8 << 20 || matte.len() != out.len() || matte.len() != trim.len()
    {
        return None;
    }
    let mut field = distances(matte, width)?;
    for (p, &v) in out.iter_mut().zip(&field) {
        *p = u8::from(v > 21.);
    }
    mask_distances(out, width, &mut field).then_some(())?;
    for i in 0..out.len() {
        out[i] = u8::from(field[i] > 18. || matte[i] != 0);
    }
    mask_distances(out, width, &mut field).then_some(())?;
    for i in 0..out.len() {
        out[i] = u8::from(field[i] <= 10. && trim[i] > 3.);
    }
    Some(1)
}

pub fn headline(width: usize, ink: &[u8], reach: &[f32], out: &mut [u8]) -> Option<usize> {
    if width == 0
        || ink.len() > 16 << 20
        || ink.len() != out.len()
        || reach.len() != ink.len() / width
    {
        return None;
    }
    let field = distances(ink, width)?;
    for ((row, values), &r) in out
        .chunks_exact_mut(width)
        .zip(field.chunks_exact(width))
        .zip(reach)
    {
        for (p, &d) in row.iter_mut().zip(values) {
            *p = u8::from(d <= r.max(4.));
        }
    }
    Some(1)
}
